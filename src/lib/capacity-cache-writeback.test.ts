// capacity-cache-writeback.test.ts —— #932 方案 A 单测：
// 1) 转化触顶（false→true）先写新 epoch KV 再 bump offerEpoch，另一 isolate / 另一 colo 立即读到新值（零 D1 回源）；
// 2) 未发生跃迁（false→false / true→true 重复转化）不重复 bump epoch；
// 3) 跨日重置（daily cap 的 localDate 变化）在 TTL 内自动判 stale 并回源重建。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCapacityWritebackFromDb, writeCapacityCache } from "./capacity-cache-writeback";
import { resetCapacityMemo, resolveCapacityOfferCached } from "./offer-capacity-cache";
import { offerCapacityDay } from "./offer-capacity";
import { offerEpochKey, resetLiveConfigCacheMemos } from "./live-config-cache";
import { createTestD1 } from "./testing/sqlite-d1";

const TODAY = offerCapacityDay("Asia/Shanghai", Date.now()).localDate;

function installApiCacheDouble() {
  const entries = new Map<string, string>();
  (globalThis as any).caches = {
    async open() {
      return {
        async match(url: string) {
          const hit = entries.get(url);
          return hit === undefined ? undefined : new Response(hit);
        },
        async put(url: string, res: Response) {
          entries.set(url, await res.text());
        },
        async delete(url: string) {
          return entries.delete(url);
        },
      };
    },
  };
  return entries;
}

function makeKvEnv(db: any, opts: { ttlSeconds?: string } = {}) {
  const store = new Map<string, string>();
  store.set("livecfg:v1:version", "v1");
  const puts: Array<{ key: string; value: string }> = [];
  // #1187 D1 F3：捕获超发（触顶）AE 打点与非超发点，供断言。
  const aePoints: any[] = [];
  const CACHE_AE = { writeDataPoint: (p: any) => aePoints.push(p) };
  const kv = {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      puts.push({ key, value });
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
      return true;
    },
  };
  return {
    env: {
      DB: db,
      DOMAIN_CONFIG_CACHE: kv,
      CLICK_CONFIG_CACHE_TTL: opts.ttlSeconds ?? "3600",
      TRACKER_ORIGIN: "https://p.example",
      CACHE_AE,
    } as any,
    store,
    puts,
    aePoints,
  };
}

function countD1Reads(db: any) {
  let count = 0;
  const original = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    const stmt = original(sql);
    return {
      first: async () => {
        count += 1;
        return stmt.first();
      },
      all: async () => {
        count += 1;
        return stmt.all();
      },
      run: async () => stmt.run(),
      bind: (...args: unknown[]) => ({
        first: async () => {
          count += 1;
          return stmt.bind(...args).first();
        },
        all: async () => {
          count += 1;
          return stmt.bind(...args).all();
        },
        run: async () => stmt.bind(...args).run(),
      }),
    };
  };
  return () => count;
}

describe("#932 容量缓存跃迁主动失效 + 跨日守卫", () => {
  let DB: any;

  beforeEach(async () => {
    DB = await createTestD1();
    resetCapacityMemo();
    resetLiveConfigCacheMemos();
    installApiCacheDouble();
    await DB.prepare(
      "INSERT INTO offers (id,name,url,status,conversion_cap_enabled,total_cap,daily_cap,conversion_timezone,alternative_offer_id) VALUES (1,'Offer A','https://a.example/','active',1,1,NULL,'Asia/Shanghai','2')",
    ).run();
    await DB.prepare(
      "INSERT INTO offers (id,name,url,status,conversion_cap_enabled) VALUES (2,'Offer B','https://b.example/','active',0)",
    ).run();
    await DB.prepare(
      `INSERT INTO offer_capacity_counters (offer_id,total_used,day_key,day_used,updated_at) VALUES ('1',0,'${TODAY}',0,'2026-12-07T00:00:00Z')`,
    ).run();
  });

  afterEach(() => {
    DB.close();
  });

  it("触顶跃迁（false→true）先写新 epoch KV 再 bump，另一 colo 零 D1 读到替代 Offer B", async () => {
    const { env, store, puts } = makeKvEnv(DB);
    const d1Reads = countD1Reads(DB);

    // 1) 预热 Colo 1：Offer A 未满（0/1），缓存命中
    const initial = await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(initial?.offerId).toBe("1");
    expect(initial?.capacity.exhausted).toBe(false);
    expect(d1Reads()).toBe(1);

    // 2) 模拟转化入库：total_used 0 -> 1（触顶），执行写回
    await DB.prepare("UPDATE offer_capacity_counters SET total_used = 1, day_used = 1 WHERE offer_id = '1'").run();
    const snap = await buildCapacityWritebackFromDb(DB, "1", {});
    expect(snap).not.toBeNull();
    expect(snap!.exhausted).toBe(true);
    expect(snap!.resolved?.offerId).toBe("2");

    const wb = await writeCapacityCache(env, "1", snap!, "https://p.example");
    expect(wb.bumped).toBe(true);
    expect(wb.epoch).toBeTruthy();
    expect(store.get(offerEpochKey("1"))).toBe(wb.epoch);

    // 验证写入顺序：新 epoch 的快照 KV 键先于 offerEpoch 键写入（防 D1 惊群）
    const snapPutIdx = puts.findIndex((p) => p.key === `livecfg:v2:v1:cap:${wb.epoch}:1`);
    const epochPutIdx = puts.findIndex((p) => p.key === offerEpochKey("1"));
    expect(snapPutIdx).toBeGreaterThanOrEqual(0);
    expect(epochPutIdx).toBeGreaterThan(snapPutIdx);

    // 3) 模拟另一 colo / 另一 isolate：清空本地 memo 并换新的空白 Cache API
    resetCapacityMemo();
    resetLiveConfigCacheMemos();
    installApiCacheDouble();

    const readsBeforeOtherColo = d1Reads();
    const sources: string[] = [];
    const fromOtherColo = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    expect(fromOtherColo?.offerId).toBe("2");
    expect(fromOtherColo?.url).toBe("https://b.example/");
    // 直接命中 KV，零 D1 回源
    expect(sources).toEqual(["kv"]);
    expect(d1Reads()).toBe(readsBeforeOtherColo);
  });

  it("重复转化（已触顶 true→true）或未触顶（false→false）不重复 bump epoch", async () => {
    const { env, puts } = makeKvEnv(DB);

    // 调整 total_cap=5，0->1 属于未触顶（false→false）
    await DB.prepare("UPDATE offers SET total_cap = 5 WHERE id = 1").run();
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example");

    await DB.prepare("UPDATE offer_capacity_counters SET total_used = 1 WHERE offer_id = '1'").run();
    const snap1 = await buildCapacityWritebackFromDb(DB, "1", {});
    const wb1 = await writeCapacityCache(env, "1", snap1!, "https://p.example");
    expect(wb1.bumped).toBe(false);
    expect(puts.some((p) => p.key === offerEpochKey("1"))).toBe(false);

    // 打到 5/5 触顶（false→true）→ bump 一次
    await DB.prepare("UPDATE offer_capacity_counters SET total_used = 5 WHERE offer_id = '1'").run();
    const snap5 = await buildCapacityWritebackFromDb(DB, "1", {});
    const wb5 = await writeCapacityCache(env, "1", snap5!, "https://p.example");
    expect(wb5.bumped).toBe(true);
    const epochPutCountAfterCap = puts.filter((p) => p.key === offerEpochKey("1")).length;
    expect(epochPutCountAfterCap).toBe(1);

    // 再次转化 6/5（true→true）→ 不再 bump
    await DB.prepare("UPDATE offer_capacity_counters SET total_used = 6 WHERE offer_id = '1'").run();
    const snap6 = await buildCapacityWritebackFromDb(DB, "1", {});
    const wb6 = await writeCapacityCache(env, "1", snap6!, "https://p.example");
    expect(wb6.bumped).toBe(false);
    expect(puts.filter((p) => p.key === offerEpochKey("1")).length).toBe(1);
  });

  it("跨日重置：daily cap 缓存条目进入新民事日后立即判 stale 并回源恢复放行", async () => {
    const { env } = makeKvEnv(DB, { ttlSeconds: "3600" });
    // 设置 daily_cap = 1, total_cap = NULL
    await DB.prepare(
      "UPDATE offers SET total_cap = NULL, daily_cap = 1, alternative_offer_id = NULL WHERE id = 1",
    ).run();
    // 设定业务时钟在 2026-12-07 23:59:30 Asia/Shanghai
    const beforeMidnight = Date.parse("2026-12-07T15:59:30.000Z");
    const dayBefore = offerCapacityDay("Asia/Shanghai", beforeMidnight).localDate;
    await DB.prepare(
      "UPDATE offer_capacity_counters SET total_used = 0, day_key = ?, day_used = 0 WHERE offer_id = '1'",
    )
      .bind(dayBefore)
      .run();

    // 1) 当天未满 → 缓存命中
    const s1: string[] = [];
    const r1 = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => s1.push(s), beforeMidnight);
    expect(r1?.offerId).toBe("1");
    expect(r1?.capacity.day.localDate).toBe(dayBefore);
    expect(s1).toEqual(["d1"]);

    // 同一天再次读取 → 命中 memo
    const s2: string[] = [];
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => s2.push(s), beforeMidnight + 5_000);
    expect(s2).toEqual(["memo"]);

    // 2) 60 秒后跨过零点进入 2026-12-08 00:00:30 Asia/Shanghai（仍在 3600s TTL 内）
    const afterMidnight = beforeMidnight + 60_000;
    const dayAfter = offerCapacityDay("Asia/Shanghai", afterMidnight).localDate;
    expect(dayAfter).not.toBe(dayBefore);

    const s3: string[] = [];
    const r3 = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => s3.push(s), afterMidnight);
    // 跨日判定 stale → 自动回源 D1，新的一天 localDate 更新
    expect(s3).toEqual(["d1"]);
    expect(r3?.capacity.day.localDate).toBe(dayAfter);
    expect(r3?.capacity.exhausted).toBe(false);
  });

  it("#1187 D1 F3：触顶（超发到达）非阻塞写容量超发 AE 点，含命中窗口（不加该打点则失败）", async () => {
    const { env, aePoints } = makeKvEnv(DB);
    // Offer A total_cap=1，0 -> 1 触顶（无替代则 resolved=null，但我们只关心超发点）。
    await DB.prepare("UPDATE offer_capacity_counters SET total_used = 1, day_used = 1 WHERE offer_id = '1'").run();
    const snap = await buildCapacityWritebackFromDb(DB, "1", {});
    expect(snap).not.toBeNull();
    expect(snap!.exhausted).toBe(true);

    await writeCapacityCache(env, "1", snap!, "https://p.example");

    // 超发点落在独立 __capacity 命名空间，不影响既有 __cache 命中率聚合。
    const overflow = aePoints.filter((p) => p.indexes?.[0] === "__capacity");
    expect(overflow.length).toBe(1);
    expect(overflow[0].indexes[1]).toBe("offer-capacity-overflow");
    expect(overflow[0].blobs[0]).toBe("1"); // offer 维度
    expect(overflow[0].blobs[1]).toBe(snap!.local_date); // 时间桶
    // 命中窗口：day_used=1, day_cap=NULL->"" , total_used=1, total_cap=1
    expect(overflow[0].blobs[2]).toBe("1");
    expect(overflow[0].blobs[3]).toBe("");
    expect(overflow[0].blobs[4]).toBe("1");
    expect(overflow[0].blobs[5]).toBe("1");
  });

  it("#1187 D1 F3：未触顶（false→false）转化不写超发 AE 点", async () => {
    await DB.prepare("UPDATE offers SET total_cap = 5 WHERE id = 1").run();
    const { env, aePoints } = makeKvEnv(DB);
    await DB.prepare("UPDATE offer_capacity_counters SET total_used = 1 WHERE offer_id = '1'").run();
    const snap = await buildCapacityWritebackFromDb(DB, "1", {});
    expect(snap!.exhausted).toBe(false);
    await writeCapacityCache(env, "1", snap!, "https://p.example");
    expect(aePoints.filter((p) => p.indexes?.[0] === "__capacity").length).toBe(0);
  });
});
