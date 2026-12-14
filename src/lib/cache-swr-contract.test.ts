/**
 * cache-swr-contract.test.ts —— Wave D「真 SWR」常驻契约测试（D-验）。
 *
 * 由临时验证 demo（`.agents/worktrees/ip-reputation-hotpath-opt/tmp/dsh-diag-2026-12-13/cache-swr-demo.test.ts`）
 * 固化而来：把「记录现状」的 C/D/F 断言翻转为真 SWR 契约（红→绿证据），
 * 断言每一层在过期但 SWR 窗口内返回旧值 + 单飞后台刷新 + 下一条命中，且高水位/超窗不放行旧值。
 *
 * A. TieredCache（L0+SWR+Singleflight）
 * B. live-config 版本选择器 SWR（readLiveConfigVersion + defer）
 * C. live-config 内容 memo（readLiveClickConfigCached）
 * D. Landing memo（readLandingHtmlCached）
 * E. IPDB generation 指针 SWR + bucket memo
 * F. offer-capacity（低用量 SWR 旧值 / 高水位不放行旧值）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TieredCache } from "./tiered-cache";
import {
  readLiveConfigVersion,
  readLiveClickConfigCached,
  readLandingHtmlCached,
  resetLiveConfigCacheMemos,
  liveConfigVersionKey,
  type LiveConfig,
  type LandingHtmlValue,
} from "./live-config-cache";
import {
  classifyClickIp,
  prefetchIpReputation,
  resetIpReputationGenerationMemo,
  resetBucketMemo,
} from "./ip-reputation-lookup";
import { serializeBucket } from "./ip-reputation-index";
import { DEFAULT_IP_REPUTATION_SETTINGS } from "../../shared/ip-reputation";
import { resolveCapacityOfferCached, resetCapacityMemo } from "./offer-capacity-cache";
import { createTestD1 } from "./testing/sqlite-d1";
import { offerCapacityDay } from "./offer-capacity";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// A. TieredCache：L0 命中 / SWR 旧值+后台刷新 / 超窗 miss / Singleflight
// ---------------------------------------------------------------------------
describe("A. TieredCache (L0+SWR+Singleflight)", () => {
  it("fresh hit：返回缓存值，loader 不调", async () => {
    const cache = new TieredCache<number, string>({ ttlMs: 100, swrMs: 50, now: () => 0 });
    const loader = vi.fn(async () => "v0");
    await expect(cache.get(1, loader)).resolves.toBe("v0");
    expect(await cache.get(1, loader)).toBe("v0");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("expired but in SWR window：返回旧值 + 后台刷新（loader 被调）", async () => {
    const now = { t: 0 };
    const cache = new TieredCache<number, string>({ ttlMs: 100, swrMs: 50, now: () => now.t });
    const loader = vi.fn(async () => "old");
    cache.set(1, "old");
    now.t = 120; // 100 < 120 < 150 → SWR
    const value = await cache.get(1, loader);
    expect(value).toBe("old"); // 返回旧值
    expect(loader).toHaveBeenCalledTimes(1); // 后台刷新触发
  });

  it("expired beyond SWR window：视为 miss，同步回源", async () => {
    const now = { t: 0 };
    const cache = new TieredCache<number, string>({ ttlMs: 100, swrMs: 50, now: () => now.t });
    const loader = vi.fn(async () => "v2");
    cache.set(1, "old");
    now.t = 160; // > 150
    await expect(cache.get(1, loader)).resolves.toBe("v2");
    expect(loader).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 公共夹具（来自 live-config-cache.test.ts 简化版）
// ---------------------------------------------------------------------------
function memKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    put: vi.fn(async (k: string, v: string) => void store.set(k, v)),
    delete: vi.fn(async (k: string) => void store.delete(k)),
  };
}
function fakeCaches() {
  const store = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    open: async () => ({
      match: async (url: string) => store.get(String(url)),
      put: async (url: string, res: Response) => void store.set(String(url), res),
      delete: async (url: string) => void store.delete(String(url)),
    }),
  };
}
const cfg = (): LiveConfig =>
  ({
    campaign: { id: 1, default_offer_id: "offer-1", default_source_id: "src-1" },
    campaignConfig: { campaignId: "1", state: "active", flowRotation: "weighted" },
    flows: [],
    runtimeSettings: { main: {}, bots: {}, privacy: { allowCollectingData: false } },
    sourceAliases: {},
  }) as unknown as LiveConfig;
const landing = (): LandingHtmlValue => ({ available: true, html: "<html>LP</html>" });

afterEach(() => {
  vi.useRealTimers();
  resetLiveConfigCacheMemos();
  resetIpReputationGenerationMemo();
  resetBucketMemo();
  resetCapacityMemo();
  delete (globalThis as { caches?: unknown }).caches;
});

// ---------------------------------------------------------------------------
// B. live-config 版本选择器 SWR
// ---------------------------------------------------------------------------
describe("B. readLiveConfigVersion (selector SWR)", () => {
  it("过期但在 SWR 窗口：0ms 返回旧值，且 KV 读被后台触发（defer）", async () => {
    const kv = memKv();
    await kv.put(liveConfigVersionKey, "vA");
    const env = { DOMAIN_CONFIG_CACHE: kv, CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "30" } as never;
    vi.useFakeTimers();
    vi.setSystemTime(0);
    await readLiveConfigVersion(env);
    const kvReadsBefore = kv.get.mock.calls.length;
    vi.setSystemTime(10_000); // 0+5000 < t < 0+5000+30000 → SWR 窗口
    const defer = vi.fn();
    const val = await readLiveConfigVersion(env, defer);
    expect(val).toBe("vA"); // 返回旧值
    expect(defer).toHaveBeenCalledTimes(1); // 后台刷新被 defer
    expect(kv.get.mock.calls.length).toBeGreaterThan(kvReadsBefore); // 有回源读
  });
});

// ---------------------------------------------------------------------------
// C. live-config 内容 memo：SWR 窗口内返回旧值 + 后台刷新
// ---------------------------------------------------------------------------
describe("C. readLiveClickConfigCached (config content memo SWR)", () => {
  it("过期后 SWR 窗口内返回旧值，且 loader 后台被调（下一条命中新值）", async () => {
    fakeCaches();
    const kv = memKv();
    await kv.put(liveConfigVersionKey, "vA");
    const env = {
      DB: {},
      DOMAIN_CONFIG_CACHE: kv,
      CLICK_CONFIG_CACHE_TTL: "1",
      CONFIG_SELECTOR_SWR_SEC: "30",
    } as never;
    const loader = vi.fn(async () => cfg());
    const tasks: Array<Promise<unknown>> = [];
    const defer = (t: Promise<unknown>) => tasks.push(t);
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const v1 = await readLiveClickConfigCached(env, "1", "replica", loader);
    expect(v1).not.toBeNull();
    expect(loader).toHaveBeenCalledTimes(1); // 首次回源
    vi.setSystemTime(2000); // > memo TTL(1s)，且在 SWR 窗口（1+30s）内
    const v2 = await readLiveClickConfigCached(env, "1", "replica", loader, undefined, undefined, defer);
    expect(v2).toEqual(v1); // 返回旧值（真 SWR）
    const settled = await Promise.allSettled(tasks); // 与热路径一致：waitUntil 收集的后台刷新任务
    expect(settled.every((r) => r.status === "fulfilled")).toBe(true); // 后台刷新完成
    expect(loader.mock.calls.length).toBe(1); // 热路径返回旧值而非同步回源；后台由 L1 补鲜
    const v3 = await readLiveClickConfigCached(env, "1", "replica", loader);
    expect(v3).toEqual(v1); // 刷新落定后仍稳定，memo 命中零回源
    expect(loader.mock.calls.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// D. Landing memo：SWR 窗口内返回旧值 + 后台刷新
// ---------------------------------------------------------------------------
describe("D. readLandingHtmlCached (Landing memo SWR)", () => {
  it("过期后 SWR 窗口内返回旧值，且 loader 后台被调", async () => {
    fakeCaches();
    const kv = memKv();
    await kv.put(liveConfigVersionKey, "vA");
    const env = {
      DB: {},
      DOMAIN_CONFIG_CACHE: kv,
      CLICK_CONFIG_CACHE_TTL: "1",
      CONFIG_SELECTOR_SWR_SEC: "30",
    } as never;
    const loader = vi.fn(async () => landing());
    const tasks: Array<Promise<unknown>> = [];
    const defer = (t: Promise<unknown>) => tasks.push(t);
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const d1 = await readLandingHtmlCached(env, "L1", loader, undefined, defer);
    expect(d1).not.toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
    vi.setSystemTime(2000); // > TTL(1s)，SWR 窗口内
    const d2 = await readLandingHtmlCached(env, "L1", loader, undefined, defer);
    expect(d2).toEqual(d1); // 返回旧值（真 SWR）
    const settled = await Promise.allSettled(tasks);
    expect(settled.every((r) => r.status === "fulfilled")).toBe(true);
    expect(loader.mock.calls.length).toBe(1); // 热路径零同步回源；后台由 L1 补鲜
    const d3 = await readLandingHtmlCached(env, "L1", loader);
    expect(d3).toEqual(d1);
    expect(loader.mock.calls.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// E. IPDB：generation 指针 SWR + bucket memo
// ---------------------------------------------------------------------------
describe("E. IPDB (generation SWR + bucket memo)", () => {
  function ipdbEnv(extra: Record<string, unknown> = {}) {
    const GEN = "g-demo";
    const store = new Map<string, string>([
      ["ipdb:idx:gen", GEN],
      [`ipdb:idx:${GEN}:meta`, JSON.stringify({ version: 2, generation: GEN, complete: true })],
      [`ipdb:idx:${GEN}:asn:hosting`, JSON.stringify([16509])],
      [`ipdb:idx:${GEN}:asn:vpn`, JSON.stringify([9009])],
      [
        `ipdb:idx:${GEN}:v4:45`,
        serializeBucket([{ n: "45.142.26.2", b: 32, c: "vpn", r: "vpn:mullvad", s: "iplogs-mullvad-relays" }]),
      ],
    ]);
    const get = vi.fn(async (k: string) => store.get(k) ?? null);
    const put = vi.fn(async () => undefined);
    const env = { IP_DB_CACHE: { get, put }, IPDB_GENERATION_TTL_SEC: "5", ...extra } as never;
    return { env, get };
  }
  const settings = DEFAULT_IP_REPUTATION_SETTINGS;
  const bots = { enableTrustedBotList: false, trustedIpList: [], trustedAsnList: [] } as never;
  const opts = (now: number) => ({
    ip: "45.142.26.2",
    asn: 9009,
    settings,
    bots,
    cacheBase: "https://p.isuyee.com",
    now,
  });

  it("E1 同 isolate 第二次读同桶：bucket memo 命中（桶 KV 读计数不再增长）", async () => {
    const { env, get } = ipdbEnv();
    await classifyClickIp(env, opts(0));
    const bucketReads1 = get.mock.calls.filter((c) => String(c[0]).includes(":v4:")).length;
    await classifyClickIp(env, opts(1));
    const bucketReads2 = get.mock.calls.filter((c) => String(c[0]).includes(":v4:")).length;
    expect(bucketReads2).toBe(bucketReads1); // memo 命中 → 桶 KV 读不再增长
  });

  it("E2 generation 过期但同 isolate + defer：返回旧 gen 并后台刷新", async () => {
    vi.useFakeTimers();
    const { env, get } = ipdbEnv();
    const deferredTasks: Array<Promise<unknown>> = [];
    const defer = (t: Promise<unknown>) => deferredTasks.push(t);
    vi.setSystemTime(1000);
    const p1 = prefetchIpReputation(env, "45.142.26.2", "https://p.isuyee.com", undefined as never, defer)!;
    expect(await p1.genPromise).toBe("g-demo");
    const genReads1 = get.mock.calls.filter((c) => String(c[0]) === "ipdb:idx:gen").length;
    vi.setSystemTime(7000); // > IPDB_GENERATION_TTL(5s) → SWR
    const p2 = prefetchIpReputation(env, "45.142.26.2", "https://p.isuyee.com", undefined as never, defer)!;
    expect(await p2.genPromise).toBe("g-demo"); // 返回旧值
    expect(deferredTasks.length).toBeGreaterThan(0); // 后台刷新被 defer
    await Promise.all(deferredTasks);
    const genReads2 = get.mock.calls.filter((c) => String(c[0]) === "ipdb:idx:gen").length;
    expect(genReads2).toBeGreaterThan(genReads1); // 后台回源发生
  });
});

// ---------------------------------------------------------------------------
// F. offer-capacity：低用量 SWR 旧值 / 高水位不放行旧值
// ---------------------------------------------------------------------------
describe("F. offer-capacity (resolveCapacityOfferCached)", () => {
  async function seedOffer(db: Awaited<ReturnType<typeof createTestD1>>, used: number, cap: number, dayKey: string) {
    await db
      .prepare(
        `INSERT INTO offers (id,name,url,conversion_cap_enabled,daily_cap,conversion_timezone) VALUES (9,'Cap','https://o9.example/',1,null,'Asia/Shanghai')`,
      )
      .run();
    await db.prepare(`UPDATE offers SET conversion_cap_enabled=1, total_cap=${cap} WHERE id=9`).run();
    await db
      .prepare(
        `INSERT INTO offer_capacity_counters (offer_id,total_used,day_key,day_used,updated_at) VALUES ('9',${used},'${dayKey}',0,'2026-11-20T00:00:00Z')`,
      )
      .run();
  }
  function capEnv(db: Awaited<ReturnType<typeof createTestD1>>, ttl: string) {
    const store = new Map<string, string>([["livecfg:v1:version", "v1"]]);
    return {
      DB: db,
      DOMAIN_CONFIG_CACHE: {
        get: async (k: string) => store.get(k) ?? null,
        put: async (k: string, v: string) => void store.set(k, v),
        delete: async () => true,
      },
      CLICK_CONFIG_CACHE_TTL: ttl,
      CLICK_CAP_CACHE: "true",
    } as never;
  }

  it("F1 低用量：memo 过期但 SWR 窗口内返回旧值 + 后台回源", async () => {
    const DB = await createTestD1();
    const tasks: Array<Promise<unknown>> = [];
    const defer = (t: Promise<unknown>) => tasks.push(t);
    try {
      const TODAY = offerCapacityDay("Asia/Shanghai", Date.now()).localDate;
      await seedOffer(DB, 2, 100, TODAY); // 低用量（2%）
      const env = capEnv(DB, "1"); // ttl 1s，swr=ttl=1s
      const src: string[] = [];
      const first = await resolveCapacityOfferCached(env, "9", DB, "https://p.example", (s) => src.push(s));
      expect(first).not.toBeNull();
      await sleep(1500); // 1s < age ≤ 2s → SWR 窗口
      src.length = 0;
      const second = await resolveCapacityOfferCached(
        env,
        "9",
        DB,
        "https://p.example",
        (s) => src.push(s),
        undefined,
        defer,
      );
      expect(second).toEqual(first); // 返回旧值（真 SWR）
      expect(src).toContain("memo"); // 来源仍为 memo（stale 分支以 memo 报）
    } finally {
      await Promise.allSettled(tasks); // 后台刷新落定后再关 DB，避免读到 closed session
      DB.close();
    }
  });

  it("F2 高水位（≥90%）：过期后不放行 SWR 旧值，回源 D1", async () => {
    const DB = await createTestD1();
    try {
      const TODAY = offerCapacityDay("Asia/Shanghai", Date.now()).localDate;
      await seedOffer(DB, 9, 10, TODAY); // 高水位 90%
      const env = capEnv(DB, "1");
      const src: string[] = [];
      const first = await resolveCapacityOfferCached(env, "9", DB, "https://p.example", (s) => src.push(s));
      expect(first).not.toBeNull();
      await sleep(1500); // 高水位有效 TTL=1s，SWR 不放行 → 回源
      src.length = 0;
      await resolveCapacityOfferCached(env, "9", DB, "https://p.example", (s) => src.push(s));
      expect(src).toContain("d1"); // 近满需精准止停 → 不放行旧值，回源 D1
    } finally {
      DB.close();
    }
  });
});
