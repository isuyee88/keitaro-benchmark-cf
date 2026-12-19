// offer-capacity-cache.test.ts —— #perf 第二杠杆：容量判定的版本化边缘缓存。
// 关键不变式：稳态命中缓存 → 零 D1；版本不可用/开关关闭 → 回源 D1；绝不因缓存故障误判 exhausted。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  capacityCacheEnabled,
  capacityCacheKey,
  capacityCacheTtlMs,
  resetCapacityMemo,
  resolveCapacityOfferCached,
} from "./offer-capacity-cache";
import { offerCapacityDay } from "./offer-capacity";
import { resetLiveConfigCacheMemos } from "./live-config-cache";
import { createTestD1 } from "./testing/sqlite-d1";

/** 热路径用真实当前时间判定"今天"，fixture 的 day_key 必须对齐，否则按 0 计（既有口径）。 */
const TODAY = offerCapacityDay("Asia/Shanghai", Date.now()).localDate;

/** 最小 Env 桩：KV + D1，版本通过 KV 读取。`noApiCache` 可隔离单层（不共享贴边缘层）。 */
function makeEnv(
  db: any,
  opts: { version?: string | null; kv?: Map<string, string>; ttlSeconds?: string; noApiCache?: boolean } = {},
) {
  const store = opts.kv ?? new Map<string, string>();
  if (opts.version !== null) store.set("livecfg:v1:version", opts.version ?? "v1");
  const kvPuts: Array<{ key: string; value: string; opts?: { expirationTtl?: number } }> = [];
  const kv = {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string, putOpts?: { expirationTtl?: number }) {
      kvPuts.push({ key, value, opts: putOpts });
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
      return true;
    },
  };
  if (opts.noApiCache) (globalThis as any).caches = undefined;
  return {
    // #719：容量缓存 TTL 不再有自己的 CLICK_CAP_CACHE_TTL_MS，改读共享的 CLICK_CONFIG_CACHE_TTL（秒）。
    env: { DB: db, DOMAIN_CONFIG_CACHE: kv, CLICK_CONFIG_CACHE_TTL: opts.ttlSeconds } as any,
    store,
    kvPuts,
  };
}

/** 统计 D1 往返次数（每次 prepare→first 记 1 次）。测试 shim 无 withSession 时直接包 prepare。 */
function countRoundTrips(db: any) {
  const calls: string[] = [];
  const original = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    const stmt = original(sql);
    return {
      bind: (...a: unknown[]) => ({
        first: async () => {
          calls.push(sql.slice(0, 30));
          return stmt.bind(...a).first();
        },
        all: async () => {
          calls.push(sql.slice(0, 30));
          return stmt.bind(...a).all();
        },
        run: async () => stmt.bind(...a).run(),
      }),
    };
  };
  return calls;
}

describe("#perf 容量判定边缘缓存", () => {
  let DB: any;
  beforeEach(async () => {
    DB = await createTestD1();
    resetCapacityMemo();
    resetLiveConfigCacheMemos();
    await DB.prepare(
      "INSERT INTO offers (id,name,url,conversion_cap_enabled,daily_cap,conversion_timezone) VALUES (1,'Cap','https://o1.example/',1,10,'Asia/Shanghai')",
    ).run();
    await DB.prepare(
      `INSERT INTO offer_capacity_counters (offer_id,total_used,day_key,day_used,updated_at) VALUES ('1',2,'${TODAY}',2,'2026-11-20T00:00:00Z')`,
    ).run();
  });
  afterEach(() => DB.close());

  it("首次回源 D1，第二次命中缓存（零 D1 往返）", async () => {
    const calls = countRoundTrips(DB);
    const { env } = makeEnv(DB);
    const sources: string[] = [];

    const first = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    expect(first).toMatchObject({ offerId: "1", url: "https://o1.example/" });
    expect(calls.length).toBe(1); // 单次往返（LEFT JOIN 已合并 offer+counter）
    expect(sources).toEqual(["d1"]);

    const before = calls.length;
    const second = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    expect(second).toMatchObject({ offerId: "1" });
    expect(calls.length).toBe(before); // 稳态零 D1
    expect(sources[1]).toBe("memo");
    // 判定口径不变：用量来自计数器，未耗尽。
    expect(second?.capacity).toMatchObject({ enabled: true, exhausted: false });
    expect(second?.capacity.day.used).toBe(2);
  });

  it("开关 CLICK_CAP_CACHE=off 立即回退逐击 D1", async () => {
    const calls = countRoundTrips(DB);
    const { env } = makeEnv(DB);
    env.CLICK_CAP_CACHE = "off";
    const sources: string[] = [];
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    expect(calls.length).toBe(2); // 每击都回源
    expect(sources).toEqual(["d1", "d1"]);
    expect(capacityCacheEnabled(env)).toBe(false);
  });

  it("版本不可用（无 KV 版本）→ 回源且不写缓存（绝不用常量版本冒充）", async () => {
    const calls = countRoundTrips(DB);
    const { env, kvPuts } = makeEnv(DB, { version: null });
    const sources: string[] = [];
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => sources.push(s));
    expect(calls.length).toBe(2);
    expect(sources).toEqual(["d1", "d1"]);
    expect(kvPuts.some((p) => p.key.includes(":cap:"))).toBe(false);
  });

  it("版本 bump 后旧容量缓存不再命中（管理端改 cap 即失效）", async () => {
    const calls = countRoundTrips(DB);
    const { env, store } = makeEnv(DB);
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    const before = calls.length;
    // 模拟管理端保存 → bump 全局版本
    store.set("livecfg:v1:version", "v2");
    resetLiveConfigCacheMemos();
    resetCapacityMemo();
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(calls.length).toBe(before + 1); // 新版本 → 必须回源重建
  });

  it("不可服务的 Offer（null）也被缓存，避免每击回源", async () => {
    const calls = countRoundTrips(DB);
    const { env } = makeEnv(DB);
    const first = await resolveCapacityOfferCached(env, "does-not-exist", DB, "https://p.example");
    expect(first).toBeNull();
    const before = calls.length;
    const second = await resolveCapacityOfferCached(env, "does-not-exist", DB, "https://p.example");
    expect(second).toBeNull();
    expect(calls.length).toBe(before);
  });

  it("计数打满后判定为无 Offer 可服务（不因缓存误判放行）", async () => {
    // 计数器 day_key 已对齐今天（见 beforeEach）。打满且无 alternative → 热路径返回 null（不跳转）。
    await DB.prepare("UPDATE offer_capacity_counters SET total_used=10, day_used=10 WHERE offer_id='1'").run();
    const { env } = makeEnv(DB);
    resetCapacityMemo();
    const r = await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(r).toBeNull();
    // 该判定同样被缓存：下一击不再回源，但仍判 null（缓存不得把打满状态"洗白"）。
    const again = await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(again).toBeNull();
  });

  it("TTL 边界与键名：#719 共用 CLICK_CONFIG_CACHE_TTL（秒），默认 300s=300000ms，封顶 86400s", () => {
    expect(capacityCacheTtlMs({} as any)).toBe(300_000);
    expect(capacityCacheTtlMs({ CLICK_CONFIG_CACHE_TTL: "500" } as any)).toBe(500_000);
    // 60 分钟（用户 2026-12-03 决策，接受容量判定打满后最长该窗口才察觉的风险）。
    expect(capacityCacheTtlMs({ CLICK_CONFIG_CACHE_TTL: "3600" } as any)).toBe(3_600_000);
    expect(capacityCacheTtlMs({ CLICK_CONFIG_CACHE_TTL: "999999999" } as any)).toBe(86_400_000);
    expect(capacityCacheTtlMs({ CLICK_CONFIG_CACHE_TTL: "-1" } as any)).toBe(300_000);
    // #1746 PR 2.2b: 独立 OFFER_CAPACITY_CACHE_TTL_SEC（5..300s）可覆盖长 CLICK_CONFIG_CACHE_TTL
    expect(
      capacityCacheTtlMs({ CLICK_CONFIG_CACHE_TTL: "3600", OFFER_CAPACITY_CACHE_TTL_SEC: "30" } as any),
    ).toBe(30_000);
    expect(
      capacityCacheTtlMs({ CLICK_CONFIG_CACHE_TTL: "3600", OFFER_CAPACITY_CACHE_TTL_SEC: "999" } as any),
    ).toBe(30_000);
    expect(capacityCacheKey("v1", "7")).toBe("livecfg:v2:v1:cap:7");
    expect(capacityCacheEnabled({ CLICK_CAP_CACHE: "true" } as any)).toBe(true);
    expect(capacityCacheEnabled({ CLICK_CAP_CACHE: "0" } as any)).toBe(false);
  });

  it("KV 写入的 expirationTtl 不得低于平台下限 60s", async () => {
    // Cloudflare 官方：expirationTtl 最小 60；小于它会写入失败 → L2 层永久为空。
    const { env, kvPuts } = makeEnv(DB);
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    const capPut = kvPuts.find((p) => p.key.includes(":cap:"));
    expect(capPut).toBeDefined();
    expect(capPut!.opts?.expirationTtl).toBeGreaterThanOrEqual(60);
  });

  it("KV 条目过期后必须回源（新鲜度按内嵌 at 判，不靠存储层）", async () => {
    // 关键回归：曾把「读到条目的时刻」当新鲜度起点，于是 KV（下限 60s）/Cache（max-age）
    // 的真实陈旧上限会被放大成 60s，而不是 TTL。这里用一条 10s 前回源的条目验证它已失效
    // （显式把共享 TTL 收到 5s，使 10s 偏移必然超限——默认值 2026-12-03 起已放大到 300s）。
    const { env, store } = makeEnv(DB, { noApiCache: true, ttlSeconds: "5" });
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    const key = [...store.keys()].find((k) => k.includes(":cap:"))!;
    const entry = JSON.parse(store.get(key)!);
    store.set(key, JSON.stringify({ ...entry, at: entry.at - 10_000 })); // 回源时刻挪到 10s 前
    resetCapacityMemo();
    const calls = countRoundTrips(DB);
    const src: string[] = [];
    const observe = vi.fn();
    await resolveCapacityOfferCached(
      env,
      "1",
      DB,
      "https://p.example",
      (s) => src.push(s),
      undefined,
      undefined,
      observe,
    );
    expect(observe).toHaveBeenCalledWith("kv", "stale", undefined, expect.any(Number));
    expect(src).toEqual(["d1"]);
    expect(calls.length).toBe(1);
  });

  it("无 DB 绑定报 none，不谎报 d1（否则 d1From 归因把无存储算成冷击）", async () => {
    // 无 DB 的 env（不是传 undefined —— 那是「用默认 env.DB」）。
    const env = { DOMAIN_CONFIG_CACHE: makeEnv(DB).env.DOMAIN_CONFIG_CACHE } as any;
    const src: string[] = [];
    const r = await resolveCapacityOfferCached(env, "1", undefined, "https://p.example", (s) => src.push(s));
    expect(r).toBeNull();
    expect(src).toEqual(["none"]);
  });

  it("业务时钟 nowMs 透传到容量判定（调用方固定时钟不能被丢弃）", async () => {
    // 计数器 day_key 只对「今天」生效；把 nowMs 拨到明天，同一行必须按 day_used=0 计。
    const { env } = makeEnv(DB, { noApiCache: true });
    const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
    const r = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", undefined, tomorrow);
    expect(r?.capacity.day.used).toBe(0);
    expect(r?.capacity.exhausted).toBe(false);
  });

  it("回源调用保持实参个数：未传 nowMs 时不得补 undefined 当第三参", async () => {
    // 回归护栏。resolveCapacityOffer 的 nowMs 虽可选，但显式传 undefined 仍改变可观察的调用契约，
    // 会让按 2 参断言回源的既有测试失败（且 vitest 格式化差异时深拷贝 DatabaseSync 会抛
    // "database is not open"，把真实原因盖掉）。此处直接钉住实参个数。
    const capacity = await import("./offer-capacity");
    const { env } = makeEnv(DB, { noApiCache: true });
    const spy = vi.spyOn(capacity, "resolveCapacityOffer");
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toHaveLength(2);
    expect(spy.mock.calls[0][1]).toBe("1");
    spy.mockRestore();
  });

  it("显式传入 nowMs 时必须原样透传为第三参", async () => {
    const capacity = await import("./offer-capacity");
    const { env } = makeEnv(DB, { noApiCache: true });
    const spy = vi.spyOn(capacity, "resolveCapacityOffer");
    const fixed = Date.now() - 60_000;
    await resolveCapacityOfferCached(env, "1", DB, "https://p.example", undefined, fixed);
    expect(spy.mock.calls[0]).toEqual([DB, "1", fixed]);
    spy.mockRestore();
  });

  it("命中 Cache API 层报 cache，且不回源（三层里唯一未被覆盖的一层）", async () => {
    // Cache API 是 L1，生产上最先吃到命中；此前所有用例都把它设为 undefined，等于该分支零覆盖。
    const store = new Map<string, string>();
    const cache = {
      async match(key: string) {
        const body = store.get(key);
        return body === undefined ? undefined : new Response(body);
      },
      async put(key: string, res: Response) {
        store.set(key, await res.text());
      },
      async delete(key: string) {
        return store.delete(key);
      },
    };
    (globalThis as any).caches = { open: async () => cache };
    try {
      const { env } = makeEnv(DB, { kv: new Map([["livecfg:v1:version", "v1"]]) });
      // 预热：首次回源后 fill 会写 Cache API（fire-and-forget，须让微任务落地再断言）。
      await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(store.size).toBe(1);
      resetCapacityMemo();
      const calls = countRoundTrips(DB);
      const src: string[] = [];
      const hit = await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => src.push(s));
      expect(src).toEqual(["cache"]);
      expect(calls.length).toBe(0); // L1 命中不触 D1
      expect(hit?.offerId).toBe("1");
    } finally {
      (globalThis as any).caches = undefined;
      resetLiveConfigCacheMemos();
    }
  });

  it("Cache API 条目过期后不得命中（与 KV 同一 freshness 口径）", async () => {
    const store = new Map<string, string>();
    const cache = {
      async match(key: string) {
        const body = store.get(key);
        return body === undefined ? undefined : new Response(body);
      },
      async put(key: string, res: Response) {
        store.set(key, await res.text());
      },
      async delete(key: string) {
        return store.delete(key);
      },
    };
    (globalThis as any).caches = { open: async () => cache };
    try {
      // 显式收 TTL 到 5s，使 10s 偏移必然超限（见上一条用例同样的默认值变化说明）。
      const { env } = makeEnv(DB, {
        noApiCache: false,
        kv: new Map([["livecfg:v1:version", "v1"]]),
        ttlSeconds: "5",
      });
      await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
      await new Promise((resolve) => setTimeout(resolve, 0));
      const [key] = [...store.keys()];
      const entry = JSON.parse(store.get(key)!);
      store.set(key, JSON.stringify({ ...entry, at: entry.at - 10_000 }));
      resetCapacityMemo();
      const src: string[] = [];
      await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => src.push(s));
      // L1 陈旧 → 删条目；L2（KV，独立副本、仍新鲜）接住。逐层降级而非直接回源。
      expect(src).toEqual(["kv"]);
    } finally {
      (globalThis as any).caches = undefined;
      resetLiveConfigCacheMemos();
    }
  });

  it("#720 韧性：配置版本读取故障→退化回源 D1，不抛出（不外溢成 503）", async () => {
    // 继 #968 事故：热路径任何一层读故障都不得把整次点击打成 503。
    resetLiveConfigCacheMemos();
    const env = {
      DB,
      DOMAIN_CONFIG_CACHE: {
        async get() {
          throw new Error("kv down");
        },
        async put() {},
        async delete() {
          return true;
        },
      },
      CLICK_CONFIG_CACHE_TTL: undefined,
    } as any;
    const src: string[] = [];
    await expect(
      resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => src.push(s)),
    ).resolves.toMatchObject({ offerId: "1", url: "https://o1.example/" });
    expect(src).toEqual(["d1"]); // 退化来源记为 d1（本击实付回源）
  });

  it("高水位动态缩窗：容量用量 ≥90% 时自动把 3600s 缓存收窄到 15s，低水位仍保持长缓存", async () => {
    await DB.prepare(
      "UPDATE offers SET conversion_cap_enabled = 1, total_cap = 10, daily_cap = NULL WHERE id = 1",
    ).run();
    await DB.prepare(
      "INSERT OR REPLACE INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at) VALUES ('1', 9, '2026-12-07', 0, '2026-12-07T00:00:00.000Z')",
    ).run();
    let nowMs = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    try {
      const { env } = makeEnv(DB, {
        kv: new Map([["livecfg:v1:version", "v1"]]),
        ttlSeconds: "3600",
      });
      const src: string[] = [];
      await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => src.push(s));
      // 10s 内仍命中 memo（≤ 15s 高水位窗）
      nowMs += 10_000;
      await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => src.push(s));
      // 超过 15s（即使远小于 3600s）自动触发回源 D1 核对最新余额
      nowMs += 10_000;
      await resolveCapacityOfferCached(env, "1", DB, "https://p.example", (s) => src.push(s));
      expect(src).toEqual(["d1", "memo", "d1"]);
    } finally {
      nowSpy.mockRestore();
      resetLiveConfigCacheMemos();
    }
  });

  it("容量快照包含 status 字段且兼容旧缓存条目缺失 status（按 active 处理）", async () => {
    const { env, store } = makeEnv(DB, { noApiCache: true });
    const first = await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(first?.status).toBe("active");

    // 模拟旧缓存条目缺失 status 字段，仍可被正常解析命中
    const legacyKey = capacityCacheKey("v1", "1");
    const legacyRaw = JSON.parse(store.get(legacyKey)!);
    delete legacyRaw.value.status;
    resetCapacityMemo();
    store.set(legacyKey, JSON.stringify(legacyRaw));
    const fromLegacy = await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(fromLegacy).toMatchObject({ offerId: "1", status: "active" });

    // 若缓存条目显式携带非 active status（例如 paused），resolveCapacityOfferCached 也能保留该字段供路由拦截
    legacyRaw.value.status = "paused";
    resetCapacityMemo();
    store.set(legacyKey, JSON.stringify(legacyRaw));
    const paused = await resolveCapacityOfferCached(env, "1", DB, "https://p.example");
    expect(paused?.status).toBe("paused");
  });
});
