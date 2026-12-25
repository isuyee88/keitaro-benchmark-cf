// live-config-cache.test.ts —— #379 P1：版本化 live-config + landing HTML 边缘缓存单元测试。
// 覆盖：memo/CacheAPI/KV 命中不触 D1、miss 回源填缓存、损坏/抛错回源、版本缺失降级、
//     版本 bump 失效、landing 缓存、Cache API 不可用/解析失败、invalidate、TTL 可配。
// #630：Campaign 定向失效代次化键、旧热 Cache API、迟到 loader/put、无关 memo 保留、两次保存、失败回退。
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Env } from "../types";
import {
  readLiveClickConfigCached,
  readLandingHtmlCached,
  invalidateLiveClickConfig,
  bumpLiveConfigVersion,
  readLiveConfigVersion,
  readCampaignEpoch,
  resetLiveConfigCacheMemos,
  globalRulesApiUrl,
  globalRulesCacheKey,
  liveConfigCacheKey,
  liveConfigEpochKey,
  landingHtmlCacheKey,
  liveConfigLatestKey,
  liveConfigVersionKey,
  splitLiveConfigV3,
  type LiveConfig,
  type LiveConfigCacheSource,
  type LandingHtmlValue,
} from "./live-config-cache";

const cfg = (over: Partial<LiveConfig> = {}): LiveConfig =>
  ({
    campaign: { id: 1, default_offer_id: "offer-1", default_source_id: "src-1" },
    campaignConfig: { campaignId: "1", state: "active", flowRotation: "weighted" },
    flows: [],
    runtimeSettings: { main: {}, bots: {}, privacy: { allowCollectingData: false } },
    sourceAliases: {},
    ...over,
  }) as LiveConfig;

const landing = (over: Partial<LandingHtmlValue> = {}): LandingHtmlValue => ({
  available: true,
  html: "<html><body>LP</body></html>",
  ...over,
});

/** KV 双面：cache.* 可调用；getMock/putMock/delMock 用于断言。 */
function memKv() {
  const store = new Map<string, string>();
  const getMock = vi.fn(async (k: string, _o?: unknown) => store.get(k) ?? null);
  const putMock = vi.fn(async (k: string, v: string, _o?: unknown) => {
    store.set(k, v);
  });
  const delMock = vi.fn(async (k: string) => {
    store.delete(k);
  });
  const cache = {
    // 只在实际提供第二参数时转发：保持真实调用形状（未传 opts 的记录 1/2 个参数，
    // 传了 { cacheTtl } 的记录它）——不允许夹具吞掉 opts，也不允许多余的 undefined。
    get: (k: string, o?: unknown) => (o === undefined ? getMock(k) : getMock(k, o)),
    put: (k: string, v: string, o?: unknown) => (o === undefined ? putMock(k, v) : putMock(k, v, o)),
    delete: (k: string) => delMock(k),
  };
  return { store, cache, getMock, putMock, delMock };
}

type MemKv = ReturnType<typeof memKv>;

function makeEnv(over: Record<string, unknown> = {}): { kv: MemKv; env: Env } {
  const kv = memKv();
  const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache, ...over } as unknown as Env;
  return { kv, env };
}

async function seedVersion(kv: MemKv, token: string): Promise<void> {
  await kv.cache.put(liveConfigVersionKey, token);
}

async function seedKvConfigV3(kv: MemKv, version: string, campaignId: string, config: LiveConfig): Promise<void> {
  const split = splitLiveConfigV3(version, config!);
  await kv.cache.put(globalRulesCacheKey(version), JSON.stringify(split.globalBlock));
  await kv.cache.put(liveConfigCacheKey(version, campaignId), JSON.stringify(split.campaignBlock));
}

/** Cache API 注入/清理（globalThis.caches.open）。 */
function fakeCaches() {
  const store = new Map<string, Response>();
  const api = {
    match: vi.fn(async (url: string) => store.get(url) ?? undefined),
    put: vi.fn(async (url: string, res: Response) => {
      store.set(url, res);
    }),
    delete: vi.fn(async (url: string) => store.delete(url)),
  };
  (globalThis as { caches?: unknown }).caches = { open: vi.fn(async () => api) };
  return { api, store };
}
function clearCaches(): void {
  (globalThis as { caches?: unknown }).caches = undefined;
}

beforeEach(() => {
  clearCaches();
  resetLiveConfigCacheMemos();
});

const tracked = () => {
  const sources: LiveConfigCacheSource[] = [];
  const onSource = (s: LiveConfigCacheSource) => sources.push(s);
  return { sources, onSource };
};

describe("readLiveClickConfigCached（config 缓存）", () => {
  it("命中 KV 不调用 loader、回报 kv", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    await seedKvConfigV3(kv, "vA", "1", cfg());
    const t = tracked();
    const loader = vi.fn(async () => {
      throw new Error("不应触发 D1 loader");
    });
    const hit = await readLiveClickConfigCached(env, "1", "replica", loader, t.onSource);
    expect(hit).toEqual(cfg());
    expect(loader).not.toHaveBeenCalled();
    expect(t.sources).toContain("kv");
  });

  it("未命中回源 D1 并 fire-and-forget 填 KV（TTL 300）", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const value = cfg();
    const expectedSplit = splitLiveConfigV3("vA", value!);
    const result = await readLiveClickConfigCached(
      env,
      "2",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
    expect(kv.putMock).toHaveBeenCalledWith(
      globalRulesCacheKey("vA"),
      JSON.stringify(expectedSplit.globalBlock),
      expect.objectContaining({ expirationTtl: 3600 }),
    );
    expect(kv.putMock).toHaveBeenCalledWith(
      liveConfigCacheKey("vA", "2"),
      JSON.stringify(expectedSplit.campaignBlock),
      expect.objectContaining({ expirationTtl: 3600 }),
    );
  });

  it("KV JSON 损坏 → 回源 D1", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    await kv.cache.put(liveConfigCacheKey("vA", "3"), "not-json");
    const value = cfg();
    const t = tracked();
    const result = await readLiveClickConfigCached(
      env,
      "3",
      "replica",
      vi.fn(async () => value),
      t.onSource,
    );
    expect(result).toEqual(value);
    expect(t.sources).toContain("d1");
  });

  it("版本 KV 缺失 → 直接回源 D1，不写缓存", async () => {
    const { kv, env } = makeEnv();
    const value = cfg();
    const t = tracked();
    const result = await readLiveClickConfigCached(
      env,
      "4",
      "replica",
      vi.fn(async () => value),
      t.onSource,
    );
    expect(result).toEqual(value);
    expect(t.sources).toEqual(["d1"]);
    expect(kv.putMock).not.toHaveBeenCalled();
  });

  it("版本 KV 抛错 → 直接回源 D1，不写缓存", async () => {
    const kv = memKv();
    kv.getMock.mockRejectedValueOnce(new Error("kv down"));
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "5",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
    expect(kv.putMock).not.toHaveBeenCalled();
  });

  it("config KV get 抛错 → 回源 D1（版本读取正常）", async () => {
    const kv = memKv();
    kv.getMock.mockImplementation(async (k: string) => {
      if (k === liveConfigVersionKey) return "vA";
      throw new Error("config get down");
    });
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "6",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
  });

  it("KV put 抛错 → 仍返回回源结果", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    kv.putMock.mockRejectedValueOnce(new Error("kv down"));
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "7",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
  });

  it("KV binding 缺失 → 版本 null → 直接回源", async () => {
    const env = { DB: {} } as unknown as Env;
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "8",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
  });

  it("loader 返回 null（campaign 非 active）→ 不缓存", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const result = await readLiveClickConfigCached(
      env,
      "9",
      "replica",
      vi.fn(async () => null as LiveConfig),
    );
    expect(result).toBeNull();
    expect(kv.store.has(liveConfigCacheKey("vA", "9"))).toBe(false);
  });

  it("同 isolate memo：第二次读不触 loader/不读 config KV", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const value = cfg();
    const loader = vi.fn(async () => value);
    const t = tracked();
    await readLiveClickConfigCached(env, "10", "replica", loader);
    loader.mockClear();
    kv.getMock.mockClear();
    const again = await readLiveClickConfigCached(env, "10", "replica", loader, t.onSource);
    expect(again).toEqual(value);
    expect(loader).not.toHaveBeenCalled();
    expect(kv.getMock).not.toHaveBeenCalled();
    expect(t.sources).toContain("memo");
  });

  it("版本 bump 后旧 key 不再命中 → 新版本回源一次 → 再次命中", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "v1");
    await seedKvConfigV3(kv, "v1", "11", cfg());
    const loader = vi.fn(async () => cfg());
    expect(await readLiveClickConfigCached(env, "11", "replica", loader)).toEqual(cfg()); // v1 命中
    expect(loader).not.toHaveBeenCalled();

    await bumpLiveConfigVersion(env); // 版本变更
    loader.mockClear();
    await readLiveClickConfigCached(env, "11", "replica", loader); // v2：旧 memo/key 失效 → 回源
    expect(loader).toHaveBeenCalledTimes(1);

    loader.mockClear();
    await readLiveClickConfigCached(env, "11", "replica", loader); // v2 已填充 → 再命中
    expect(loader).not.toHaveBeenCalled();
  });

  it("写 KV 过期取 max(配置 TTL, 内容 KV 读取 cacheTtl)——配置更大时用配置值", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: "7200" });
    await seedVersion(kv, "vA");
    await readLiveClickConfigCached(
      env,
      "12",
      "replica",
      vi.fn(async () => cfg()),
    );
    expect(kv.putMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), { expirationTtl: 7200 });
  });

  it("CLICK_CONFIG_CACHE_TTL 非法 → base 回落 300 且写入不短于内容 KV 读取 cacheTtl（3600）", async () => {
    for (const ttl of ["0", "-1", "abc"]) {
      const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: ttl });
      await seedVersion(kv, `vI-${ttl}`);
      await readLiveClickConfigCached(
        env,
        `12b-${ttl}`,
        "replica",
        vi.fn(async () => cfg()),
      );
      expect(kv.putMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), { expirationTtl: 3600 });
    }
  });

  it("显式配置内容键 KV 边缘缓存 TTL 时，版本化键写入过期不短于读取 cacheTtl", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: "300", CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400" });
    await seedVersion(kv, "vA");
    await readLiveClickConfigCached(
      env,
      "12c",
      "replica",
      vi.fn(async () => cfg()),
    );
    const kvWrite = kv.putMock.mock.calls.find(([key]) => key === liveConfigCacheKey("vA", "12c"));
    expect(kvWrite).toBeDefined();
    expect(kvWrite?.[2]).toEqual({ expirationTtl: 86400 });
    // latest 快照同样按长 TTL 写入，避免 5 分钟即 404 导致冷机房多绕权威链。
    const latestWrite = kv.putMock.mock.calls.find(([key]) => key === liveConfigLatestKey("12c"));
    expect(latestWrite?.[2]).toEqual({ expirationTtl: 86400 });
  });
});

describe("readLandingHtmlCached（landing 缓存）", () => {
  it("命中 KV 零回源（loader 不调用）", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    await kv.cache.put(landingHtmlCacheKey("vA", "L1"), JSON.stringify(landing()));
    const loader = vi.fn(async () => {
      throw new Error("不应回源");
    });
    const hit = await readLandingHtmlCached(env, "L1", loader);
    expect(hit).toEqual(landing());
    expect(loader).not.toHaveBeenCalled();
  });

  it("miss 回源一次并写缓存", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const value = landing();
    const loader = vi.fn(async () => value);
    const result = await readLandingHtmlCached(env, "L2", loader);
    expect(result).toEqual(value);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(kv.putMock).toHaveBeenCalledWith(
      landingHtmlCacheKey("vA", "L2"),
      JSON.stringify(value),
      expect.objectContaining({ expirationTtl: 3600 }),
    );
  });

  it("landing 版本化键写入过期遵循内容 KV 读取 cacheTtl（显式 86400）", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: "300", CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400" });
    await seedVersion(kv, "vA");
    await readLandingHtmlCached(
      env,
      "L2e",
      vi.fn(async () => landing()),
    );
    expect(kv.putMock).toHaveBeenCalledWith(
      landingHtmlCacheKey("vA", "L2e"),
      JSON.stringify(landing()),
      expect.objectContaining({ expirationTtl: 86400 }),
    );
  });

  it("坏 JSON → 回源", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    await kv.cache.put(landingHtmlCacheKey("vA", "L3"), "broken");
    const value = landing();
    const result = await readLandingHtmlCached(
      env,
      "L3",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
  });

  it("版本 null → 直接回源不写缓存", async () => {
    const { kv, env } = makeEnv();
    const value = landing();
    const result = await readLandingHtmlCached(
      env,
      "L4",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
    expect(kv.putMock).not.toHaveBeenCalled();
  });

  it("loader 返回 null → 不缓存", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const result = await readLandingHtmlCached(
      env,
      "L5",
      vi.fn(async () => null),
    );
    expect(result).toBeNull();
    expect(kv.store.has(landingHtmlCacheKey("vA", "L5"))).toBe(false);
  });
});

describe("Cache API L1", () => {
  it("不可用时不报错（globalThis.caches 缺失）", async () => {
    clearCaches();
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "C1",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
  });

  it("命中 Cache API 返回解析结果，不触 config KV/loader", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const { api } = fakeCaches();
    const split = splitLiveConfigV3("vA", cfg()!);
    await api.put(
      globalRulesApiUrl("vA"),
      new Response(JSON.stringify(split.globalBlock), { headers: { "cache-control": "max-age=60" } }),
    );
    await api.put(
      `https://livecfg.internal/__livecfg/v3/vA/C2`,
      new Response(JSON.stringify(split.campaignBlock), { headers: { "cache-control": "max-age=60" } }),
    );
    const loader = vi.fn(async () => {
      throw new Error("不应回源");
    });
    const t = tracked();
    const result = await readLiveClickConfigCached(env, "C2", "replica", loader, t.onSource);
    expect(result).toEqual(cfg());
    expect(loader).not.toHaveBeenCalled();
    expect(t.sources).toContain("cache");
    // 版本 KV 1 次 + 代次 KV 1 次（#630 代次化；无代次时仍用旧键，未读 config KV）。
    expect(kv.getMock).toHaveBeenCalledTimes(2);
    expect(kv.getMock).toHaveBeenNthCalledWith(1, liveConfigVersionKey);
    expect(kv.getMock).toHaveBeenNthCalledWith(2, liveConfigEpochKey("C2"));
  });

  it("Cache API 解析失败 → 删除条目并回源", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const { api } = fakeCaches();
    await api.put(
      `https://livecfg.internal/__livecfg/v3/vA/C3`,
      new Response("not-json", { headers: { "cache-control": "max-age=60" } }),
    );
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "C3",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
    expect(api.delete).toHaveBeenCalledWith(`https://livecfg.internal/__livecfg/v3/vA/C3`);
  });

  it("Cache API match 抛错 → 静默回源", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const { api } = fakeCaches();
    api.match.mockImplementationOnce(async () => {
      throw new Error("caches down");
    });
    const value = cfg();
    const result = await readLiveClickConfigCached(
      env,
      "C4",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
  });
});

describe("版本管理", () => {
  it("readLiveConfigVersion 二次读走 memo，不重复读 KV", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    expect(await readLiveConfigVersion(env)).toBe("vA");
    kv.getMock.mockClear();
    expect(await readLiveConfigVersion(env)).toBe("vA");
    expect(kv.getMock).not.toHaveBeenCalled();
  });

  it("版本 KV 缺失 → 版本 null（不冒充常量）", async () => {
    const { env } = makeEnv();
    expect(await readLiveConfigVersion(env)).toBeNull();
  });

  it("bump 覆写新 token 并清 memo", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "v1");
    await readLiveClickConfigCached(
      env,
      "B1",
      "replica",
      vi.fn(async () => cfg()),
    ); // 填充 memo
    await bumpLiveConfigVersion(env);
    expect(kv.store.get(liveConfigVersionKey)).toBeTruthy();
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(await readLiveConfigVersion(env)).toBe(kv.store.get(liveConfigVersionKey));
  });
});

describe("invalidateLiveClickConfig", () => {
  it("删除当前版本 key", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    await readLiveClickConfigCached(
      env,
      "10",
      "replica",
      vi.fn(async () => cfg()),
    );
    expect(kv.store.has(liveConfigCacheKey("vA", "10"))).toBe(true);
    await invalidateLiveClickConfig(env, "10");
    expect(kv.store.has(liveConfigCacheKey("vA", "10"))).toBe(false);
  });

  it("campaignId 缺失 → no-op 不抛", async () => {
    const { kv, env } = makeEnv();
    await invalidateLiveClickConfig(env);
    await invalidateLiveClickConfig(env, "");
    expect(kv.delMock).not.toHaveBeenCalled();
  });

  it("KV delete 抛错 → 不阻断失效调用", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    (env.DOMAIN_CONFIG_CACHE as unknown as { delete: (k: string) => Promise<void> }).delete = async () => {
      throw new Error("kv down");
    };
    await expect(invalidateLiveClickConfig(env, "11")).resolves.toBeUndefined();
  });
});

describe("#445 targeted invalidation", () => {
  const dbWithCampaigns = (ids: string[]) =>
    ({
      // 按 SQL 真实返回形状提供 fixture：offer→flow 引用 UNION 的行形是 {id}（本 fixture 取无 flow 引用），
      // 其余 collection（flowCampaignReferencesSql / default_offer_id）行形是 {campaign_id}。
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => {
            const results = sql.includes("flow_offer_pool") ? [] : ids.map((campaign_id) => ({ campaign_id }));
            return { results, success: true };
          },
        }),
      }),
    }) as unknown as Env["DB"];

  it("clears only the affected campaign and keeps other campaigns' snapshots", async () => {
    const { kv, env } = makeEnv({ DB: dbWithCampaigns(["A"]) });
    await seedVersion(kv, "v1");
    await kv.cache.put(liveConfigCacheKey("v1", "A"), "{}");
    await kv.cache.put(liveConfigCacheKey("v1", "B"), "{}");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    expect(kv.store.has(liveConfigCacheKey("v1", "A"))).toBe(false);
    expect(kv.store.has(liveConfigCacheKey("v1", "B"))).toBe(true);
    // 版本未被 bump：无关 Campaign 的键仍在同一版本下命中。
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
  });

  it("targeted `campaigns` entity clears only that campaign without a global version bump", async () => {
    const { kv, env } = makeEnv({ DB: dbWithCampaigns([]) });
    await seedVersion(kv, "v1");
    await kv.cache.put(liveConfigCacheKey("v1", "A"), "{}");
    await kv.cache.put(liveConfigCacheKey("v1", "B"), "{}");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "campaigns", "A");
    expect(kv.store.has(liveConfigCacheKey("v1", "A"))).toBe(false);
    expect(kv.store.has(liveConfigCacheKey("v1", "B"))).toBe(true);
    // 关键：bundle 发布等单 campaign 失效不得走保守全局 bump（否则全站缓存键集体换代）。
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
  });

  it("falls back to a global bump when the affected set cannot be determined", async () => {
    const { kv, env } = makeEnv({ DB: {} });
    await seedVersion(kv, "v1");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
  });

  it("honours CLICK_CACHE_INVALIDATION=global as a rollback switch", async () => {
    const { kv, env } = makeEnv({ DB: dbWithCampaigns(["A"]), CLICK_CACHE_INVALIDATION: "global" });
    await seedVersion(kv, "v1");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
  });
});

describe("#622 dependency classification: complete-empty / complete non-empty / incomplete", () => {
  type Rule = {
    label: string;
    needle: string;
    rows?: Array<Record<string, unknown>> | ((params: unknown[], sql: string) => Array<Record<string, unknown>>);
    notArray?: boolean;
    success?: boolean; // 显式失败用 success:false；缺省 true（对齐真实 D1Result）
    throwz?: Error;
  };
  const rule = (label: string, needle: string, opts: Partial<Omit<Rule, "label" | "needle">> = {}): Rule => ({
    label,
    needle,
    ...opts,
  });
  /** 按真实 SQL 特征应答并模拟实际 LIMIT（读到 SQL 中的 LIMIT n，裁 fixture 到 n 行）；
   *  未匹配语句记录 UNMATCHED 并抛错——未知 SQL 不能被吞后当成正确 RED。
   *  返回 wrapper { db, calls }：calls 在 wrapper，不在 db。 */
  const scriptDb = (rules: Rule[]) => {
    const calls: Array<{ label: string; sql: string; bound: unknown[] }> = [];
    const db = {
      prepare(sql: string) {
        return {
          bind: (...params: unknown[]) => ({
            all: async () => {
              const found = rules.find((r) => sql.includes(r.needle));
              if (!found) {
                calls.push({ label: "UNMATCHED", sql: sql.slice(0, 60), bound: params });
                throw new Error(`unmatched sql: ${sql}`);
              }
              calls.push({ label: found.label, sql, bound: params });
              if (found.throwz) throw found.throwz;
              if (found.notArray) return { results: "not-an-array" as unknown, success: found.success ?? true };
              const rows = typeof found.rows === "function" ? found.rows(params, sql) : (found.rows ?? []);
              return { results: Array.isArray(rows) ? rows : [], success: found.success ?? true };
            },
            first: async () => null,
            run: async () => ({ meta: { changes: 1 } }),
          }),
        };
      },
    };
    return { db, calls };
  };
  const loaded = async () => await import("./live-config-cache");
  const flowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `f${i}` }));
  const campsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ campaign_id: `cp${i}` }));
  /** 真实参考 fixture：o1..oN 各自经不同 flow 映射到不同 Campaign（K-1..K-N），第 1 与第 N 必然不同。 */
  const offerPageFixture = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `o${i + 1}`, flowId: `f-${i + 1}`, campaignId: `K-${i + 1}` }));
  const networkRules = (
    offerCount: number,
    opts: { defaultRows?: Array<Record<string, unknown>>; defaultFail?: boolean } = {},
  ): Rule[] => [
    rule("network-offers", "WHERE network_id = ? LIMIT", {
      rows: (_params, sql) => {
        const m = /LIMIT (\d+)/i.exec(sql);
        return offerPageFixture(offerCount)
          .slice(0, m ? Number(m[1]) : Infinity)
          .map(({ id }) => ({ id }));
      },
    }),
    rule("offer-in", "SELECT id FROM flows WHERE offer_id IN (", {
      rows: (params) => params.map((p) => ({ id: `f-${p}` })),
    }),
    rule("flow-campaign", "cf.flow_id IN (", {
      rows: (params) => params.map((p) => ({ campaign_id: String(p).replace(/^f-/, "K-") })),
    }),
    rule("default-offer-in", "default_offer_id IN (", {
      rows: opts.defaultRows ?? [],
      ...(opts.defaultFail ? { success: false } : {}),
    }),
  ];
  const seedThree = (kv: ReturnType<typeof memKv>, extra: string[] = []) =>
    Promise.all(["A", "B", "C", ...extra].map((cid) => seedKvConfigV3(kv, "v1", cid, cfg())));
  /** seedVersion 也 put 版本键：物理版本写入一律用该计数差值与调用前快照核对，勿低估为零。 */
  const versionPutCount = (kv: ReturnType<typeof memKv>) =>
    kv.putMock.mock.calls.filter(([k]) => k === liveConfigVersionKey).length;

  it("complete empty query: zero version get/put, zero delete, zero memo clear (hot read hits memo)", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [] }),
      rule("default-offer", "default_offer_id=?", { rows: [] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const loader = vi.fn(async () => cfg());
    const t1 = tracked();
    await readLiveClickConfigCached(env, "A", "replica", loader, t1.onSource);
    expect(t1.sources).toEqual(["kv"]); // memo 已建立（后续必须被保留）
    loader.mockClear();
    kv.getMock.mockClear();
    const versionPutsBefore = versionPutCount(kv);
    const putsBefore = kv.putMock.mock.calls.length;
    const delsBefore = kv.delMock.mock.calls.length;

    const { invalidateConfigForEntity } = await loaded();
    await invalidateConfigForEntity(env, "offers", "7");

    expect(calls.map((c) => c.label).sort()).toEqual(["default-offer", "offer-refs-union"]); // 两条路径真实成功执行
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
    expect(kv.getMock).not.toHaveBeenCalled(); // 完整空：无版本/配置 KV 读
    expect(versionPutCount(kv)).toBe(versionPutsBefore); // 无版本写（seedVersion 的 put 用差值排除）
    expect(kv.putMock.mock.calls.length).toBe(putsBefore);
    expect(kv.delMock.mock.calls.length).toBe(delsBefore);

    // memo 边界以可观察热读命中验证：loader 0 且无任何 KV 读
    const t2 = tracked();
    const again = await readLiveClickConfigCached(env, "A", "replica", loader, t2.onSource);
    expect(again).toEqual(cfg());
    expect(t2.sources).toEqual(["memo"]);
    expect(loader).not.toHaveBeenCalled();
    expect(kv.getMock).not.toHaveBeenCalled();
  });

  it("complete multibranch: dedupes flow/default refs, unrelated D untouched, version unchanged, 2 flow ids bound twice (4)", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [{ id: "f1" }, { id: "f2" }] }),
      rule("flow-campaign", "cf.flow_id IN (", {
        rows: [{ campaign_id: "A" }, { campaign_id: "B" }, { campaign_id: "A" }],
      }),
      rule("default-offer", "default_offer_id=?", { rows: [{ campaign_id: "C" }] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv, ["D"]);

    const { invalidateConfigForEntity } = await loaded();
    await invalidateConfigForEntity(env, "offers", "7");

    expect(calls.map((c) => c.label).sort()).toEqual(["default-offer", "flow-campaign", "offer-refs-union"]);
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1"); // 未 bump
    const deleted = kv.delMock.mock.calls.map(([k]) => k as string).sort();
    expect(deleted).toEqual([
      liveConfigCacheKey("v1", "A"),
      liveConfigCacheKey("v1", "B"),
      liveConfigCacheKey("v1", "C"),
    ]);
    expect(kv.store.has(liveConfigCacheKey("v1", "D"))).toBe(true); // 无关键不误伤

    const fc = calls.filter((c) => c.label === "flow-campaign");
    expect(fc).toHaveLength(1); // 去重前 2 个 flow → 恰一条语句
    expect(fc[0].bound).toHaveLength(4); // real flowCampaignReferencesSql 每个 flow id 绑定两次
  });

  it("incomplete (offer→flow union throws): no targeted delete of known subset, one bump, stable warn w/o raw data", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { throwz: new Error("secret-raw-db-error") }),
      rule("default-offer", "default_offer_id=?", { rows: [{ campaign_id: "A" }] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);
    const versionPutsBefore = versionPutCount(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown); // 断言/记录必须在 mockRestore 前
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "offer-refs-union")).toBe(true); // 故障确实注入
    expect(kv.delMock).not.toHaveBeenCalled(); // A 是已知子集：不得当作精准成功定向
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1"); // 保守回退
    expect(versionPutCount(kv)).toBe(versionPutsBefore + 1); // 只 bump 一次
    expect(captured).toHaveLength(1);
    expect(captured[0]).toEqual({ event: "livecfg_invalidation_incomplete", stage: "offer-refs-union-failed" });
    expect(JSON.stringify(captured[0])).not.toMatch(/secret-raw-db-error|A|"7"/);
  });

  it("incomplete (second flow→campaign chunk throws): no partial targeted invalidation, one bump", async () => {
    let fcCalls = 0;
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: flowsOf(50) }), // 50 flows → 49+1 两分块
      rule("flow-campaign", "cf.flow_id IN (", {
        rows: () => {
          fcCalls += 1;
          if (fcCalls === 2) throw new Error("chunk-2-failure");
          return [{ campaign_id: "A" }];
        },
      }),
      rule("default-offer", "default_offer_id=?", { rows: [] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);
    const versionPutsBefore = versionPutCount(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(fcCalls).toBe(2); // 第二个分块真实执行并失败（注入实证）
    const fcBinds = calls.filter((c) => c.label === "flow-campaign").map((c) => c.bound.length);
    expect(fcBinds).toEqual([98, 2]); // 49/1 分块：98/2 binds（真实 SQL 每个 flow id 绑定两次）
    expect(kv.delMock).not.toHaveBeenCalled(); // chunk1 已知子集 A 不得被部分定向
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(versionPutCount(kv)).toBe(versionPutsBefore + 1);
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "flow-campaign-refs-failed" }]);
  });

  it("incomplete (results not an array): conservative fallback, never counted as accurate", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { notArray: true }),
      rule("default-offer", "default_offer_id=?", { rows: [{ campaign_id: "A" }] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "offer-refs-union")).toBe(true);
    expect(kv.delMock).not.toHaveBeenCalled();
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "offer-refs-union-failed" }]);
  });

  it("rejects explicit failure result (success:false) even with default A present → conservative global", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [], success: false }),
      rule("default-offer", "default_offer_id=?", { rows: [{ campaign_id: "A" }] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "offer-refs-union")).toBe(true); // 显式失败结果确实被注入
    expect(kv.delMock).not.toHaveBeenCalled(); // A 不得被当作已知子集定向
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "offer-refs-union-failed" }]);
  });

  it("rejects malformed rows (selected field missing: result [{}]) → conservative global, never treated as empty", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [{}] }),
      rule("default-offer", "default_offer_id=?", { rows: [{ campaign_id: "A" }] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "offer-refs-union")).toBe(true); // 畸形行确实被注入
    expect(kv.delMock).not.toHaveBeenCalled(); // 不得退化为「仅删除 A」
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "offer-refs-union-failed" }]);
  });

  it("rejects malformed default-offer rows ([{}]) after a successful flow reference → conservative global", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [{ id: "f1" }] }),
      rule("flow-campaign", "cf.flow_id IN (", { rows: [{ campaign_id: "B" }] }),
      rule("default-offer", "default_offer_id=?", { rows: [{}] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "default-offer")).toBe(true);
    expect(calls.some((c) => c.label === "flow-campaign")).toBe(true);
    expect(kv.delMock).not.toHaveBeenCalled(); // B 也不得被部分定向
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "default-offer-refs-failed" }]);
  });

  it("rejects explicit failure (success:false) on default-offer branch → conservative global", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [{ id: "f1" }] }),
      rule("flow-campaign", "cf.flow_id IN (", { rows: [{ campaign_id: "B" }] }),
      rule("default-offer", "default_offer_id=?", { rows: [], success: false }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "default-offer")).toBe(true);
    expect(kv.delMock).not.toHaveBeenCalled();
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "default-offer-refs-failed" }]);
  });

  it("network 50 via real LIMIT: still precise targeted (offer-in 99/51, flow-campaign 98/2), unrelated key untouched", async () => {
    const { db, calls } = scriptDb(networkRules(50));
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv, ["D"]);

    const { invalidateConfigForEntity } = await loaded();
    await invalidateConfigForEntity(env, "networks", "net-1");

    expect(calls.map((c) => c.label).sort()).toEqual(
      ["network-offers", "offer-in", "offer-in", "flow-campaign", "flow-campaign", "default-offer-in"].sort(),
    );
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
    expect(kv.delMock).toHaveBeenCalledTimes(50); // K-1..K-50 各一次
    const deleted: string[] = kv.delMock.mock.calls.map(([k]) => k as string);
    expect(new Set(deleted).size).toBe(50);
    expect(deleted.every((k) => k.startsWith(liveConfigCacheKey("v1", "K-")))).toBe(true);
    expect(kv.store.has(liveConfigCacheKey("v1", "D"))).toBe(true);

    const offerInBinds = calls.filter((c) => c.label === "offer-in").map((c) => c.bound.length);
    expect(offerInBinds).toEqual([99, 51]); // 33/17 分块，99 binds 未超 D1 上限
    const fcBinds = calls.filter((c) => c.label === "flow-campaign").map((c) => c.bound.length);
    expect(fcBinds).toEqual([98, 2]); // 49/1 分块：真实 flowCampaignReferencesSql 每 flow id 绑定两次
  });

  it("network 51 via real LIMIT: tail K-51 exists but sentinel → conservative global, offer-in never called, K-51 kept", async () => {
    const { db, calls } = scriptDb(networkRules(51));
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv, ["K-51"]);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "networks", "net-1");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.map((c) => c.label)).toEqual(["network-offers"]); // 截断即止，offer-in/flow-campaign 未执行
    expect(kv.delMock).not.toHaveBeenCalled();
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(kv.store.has(liveConfigCacheKey("v1", "K-51"))).toBe(true); // 尾部引用键未被误伤/漏清
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "network-offers-truncated" }]);
  });

  it("network offer referenced only via campaign default_offer_id → precise targeted, not a no-op", async () => {
    const { db, calls } = scriptDb([
      rule("network-offers", "WHERE network_id = ? LIMIT", { rows: () => [{ id: "o1" }] }),
      rule("offer-in", "SELECT id FROM flows WHERE offer_id IN (", { rows: () => [] }),
      rule("flow-campaign", "cf.flow_id IN (", { rows: () => [] }),
      rule("default-offer-in", "default_offer_id IN (", { rows: [{ campaign_id: "A" }] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv, ["K-1"]);

    const { invalidateConfigForEntity } = await loaded();
    await invalidateConfigForEntity(env, "networks", "net-1");

    expect(calls.map((c) => c.label).sort()).toEqual(["default-offer-in", "network-offers", "offer-in"]);
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1"); // 定向，不 bump
    expect(kv.delMock.mock.calls.map(([k]) => k as string)).toEqual([liveConfigCacheKey("v1", "A")]);
    expect(kv.store.has(liveConfigCacheKey("v1", "K-1"))).toBe(true);
  });

  it("network default_offer_id IN query failure → conservative global with stable event", async () => {
    const { db, calls } = scriptDb([
      rule("network-offers", "WHERE network_id = ? LIMIT", { rows: () => [{ id: "o1" }] }),
      rule("offer-in", "SELECT id FROM flows WHERE offer_id IN (", { rows: () => [] }),
      rule("flow-campaign", "cf.flow_id IN (", { rows: () => [] }),
      rule("default-offer-in", "default_offer_id IN (", { rows: [], success: false }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "networks", "net-1");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "default-offer-in")).toBe(true); // 显式失败结果确实注入
    expect(kv.delMock).not.toHaveBeenCalled();
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "default-offer-refs-failed" }]);
  });

  it("campaign boundary: 200 targeted, 201 conservative with one bump and stable event", async () => {
    for (const n of [200, 201]) {
      const { db, calls } = scriptDb([
        rule("offer-refs-union", "flow_offer_pool", { rows: [{ id: "f-1" }] }),
        rule("flow-campaign", "cf.flow_id IN (", { rows: campsOf(n) }),
        rule("default-offer", "default_offer_id=?", { rows: [] }),
      ]);
      const { kv, env } = makeEnv({ DB: db });
      await seedVersion(kv, "v1");
      await seedThree(kv);
      const versionPutsBefore = versionPutCount(kv);

      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let captured: unknown[] = [];
      try {
        const { invalidateConfigForEntity } = await loaded();
        await invalidateConfigForEntity(env, "offers", "7");
        captured = warn.mock.calls.map((c) => c[0] as unknown);
      } finally {
        warn.mockRestore();
      }

      if (n === 200) {
        expect(calls.some((c) => c.label === "flow-campaign")).toBe(true);
        expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
        expect(kv.delMock).toHaveBeenCalledTimes(200);
        expect(versionPutCount(kv)).toBe(versionPutsBefore);
        expect(captured).toHaveLength(0);
      } else {
        expect(calls.some((c) => c.label === "flow-campaign")).toBe(true);
        expect(kv.delMock).not.toHaveBeenCalled();
        expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
        expect(versionPutCount(kv)).toBe(versionPutsBefore + 1);
        expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "targeted-overflow" }]);
      }
      resetLiveConfigCacheMemos();
    }
  });

  it("single huge result (200 000 campaign rows) → bounded accumulation, no spread RangeError, targeted-overflow", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [{ id: "f-1" }] }),
      rule("flow-campaign", "cf.flow_id IN (", { rows: campsOf(200_000) }),
      rule("default-offer", "default_offer_id=?", { rows: [] }),
    ]);
    const { kv, env } = makeEnv({ DB: db });
    await seedVersion(kv, "v1");
    await seedThree(kv);
    const versionPutsBefore = versionPutCount(kv);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let captured: unknown[] = [];
    let threw: unknown = null;
    try {
      const { invalidateConfigForEntity } = await loaded();
      await invalidateConfigForEntity(env, "offers", "7");
      captured = warn.mock.calls.map((c) => c[0] as unknown);
    } catch (e) {
      threw = e;
    } finally {
      warn.mockRestore();
    }

    expect(calls.some((c) => c.label === "flow-campaign")).toBe(true);
    expect(threw).toBeNull(); // 有界去重累积：不得 spread 200000 行抛 RangeError
    expect(kv.delMock).not.toHaveBeenCalled();
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(versionPutCount(kv)).toBe(versionPutsBefore + 1);
    expect(captured).toEqual([{ event: "livecfg_invalidation_incomplete", stage: "targeted-overflow" }]);
  });

  it("explicit global switch never touches D1, bumps once, deletes nothing", async () => {
    const { db, calls } = scriptDb([
      rule("offer-refs-union", "flow_offer_pool", { rows: [{ id: "f-1" }] }),
      rule("flow-campaign", "cf.flow_id IN (", { rows: [{ campaign_id: "A" }] }),
      rule("default-offer", "default_offer_id=?", { rows: [] }),
    ]);
    const { kv, env } = makeEnv({ DB: db, CLICK_CACHE_INVALIDATION: "global" });
    await seedVersion(kv, "v1");
    await seedThree(kv);
    const versionPutsBefore = versionPutCount(kv);

    const { invalidateConfigForEntity } = await loaded();
    await invalidateConfigForEntity(env, "offers", "7");

    expect(calls).toHaveLength(0); // 全局开关完全不触发 D1
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
    expect(versionPutCount(kv)).toBe(versionPutsBefore + 1);
    expect(kv.delMock).not.toHaveBeenCalled();
  });
});

// #630：Campaign 路由定向失效的传播契约。
// 机制：每个 Campaign 一个 KV 失效代次；读取把代次并入 memo/KV/Cache 键。定向失效只换受影响代次，
// 旧代条目与迟到旧填因此不可见；无关键层级不动。跨 colo/isolate 的 KV/Cache 传播不作为本地证据。
describe("#630 定向失效代次化键（本地契约）", () => {
  const snap = (id: string, defaultOffer: string) =>
    ({
      campaign: { id: Number(id), default_offer_id: defaultOffer, default_source_id: "src-1" },
      campaignConfig: { campaignId: id, state: "active", flowRotation: "weighted" },
      flows: [],
      runtimeSettings: { main: {}, bots: {}, privacy: { allowCollectingData: false } },
      sourceAliases: {},
    }) as unknown as LiveConfig;
  const refs = (...campaignIds: string[]) =>
    ({
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => ({
            results: sql.includes("flow_offer_pool") ? [] : campaignIds.map((campaign_id) => ({ campaign_id })),
            success: true,
          }),
        }),
      }),
    }) as unknown as Env["DB"];
  const readAs = async (
    env: Env,
    campaignId: string,
    loader: (db: unknown, id: string) => Promise<LiveConfig>,
    cacheBase?: string,
  ) => {
    const t = tracked();
    const value = await readLiveClickConfigCached(env, campaignId, "replica", loader as never, t.onSource, cacheBase);
    const campaign = (value as { campaign?: { default_offer_id?: string | null } } | null)?.campaign;
    return { source: t.sources.at(-1), defaultOfferId: campaign?.default_offer_id ?? null };
  };
  const epochOf = (kv: MemKv, campaignId: string) => (kv.store.get(liveConfigEpochKey(campaignId)) ?? "").trim();
  const currentKvKey = (kv: MemKv, campaignId: string) => `livecfg:v3:v1:${epochOf(kv, campaignId)}:${campaignId}`;

  it("定向失效后受影响 Campaign 立即新值（旧热 Cache API 不再命中）；无关键保留 memo，版本不 bump", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    const { api } = fakeCaches();
    await seedVersion(kv, "v1");
    const targets = new Map([
      ["A", "11"],
      ["C", "33"],
    ]);
    const loader = (id: string) => async () => snap(id, targets.get(id)!);
    expect(await readAs(env, "A", loader("A"))).toEqual({ source: "d1", defaultOfferId: "11" });
    expect(await readAs(env, "C", loader("C"))).toEqual({ source: "d1", defaultOfferId: "33" });
    targets.set("A", "22");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    const apiMatchBefore = api.match.mock.calls.length;
    await invalidateConfigForEntity(env, "offers", "7");
    expect(epochOf(kv, "A")).toMatch(/^[0-9a-f-]{20,}$/);
    const affected = await readAs(env, "A", loader("A"));
    const unrelated = await readAs(env, "C", loader("C"));
    expect(affected).toEqual({ source: "d1", defaultOfferId: "22" });
    expect(unrelated).toEqual({ source: "memo", defaultOfferId: "33" });
    // C 的旧键仍在；版本未 bump；新读只使用代次化 URL（旧 URL 不再被 match）。
    expect(kv.store.has(liveConfigCacheKey("v1", "C"))).toBe(true);
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
    const newMatches = api.match.mock.calls.slice(apiMatchBefore).map(([u]) => String(u));
    expect(newMatches.some((u) => u.includes(`/v3/v1/${epochOf(kv, "A")}/A`))).toBe(true);
    expect(newMatches.some((u) => u.endsWith("/v3/v1/A"))).toBe(false);
  });

  it("迟到旧 loader 回填后新请求不回退；当前代 KV 保持新值", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    fakeCaches();
    await seedVersion(kv, "v1");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const blocked = new Promise<void>((r) => (started = r));
    let calls = 0;
    const loader = (id: string) => async () => {
      calls += 1;
      if (calls === 1) {
        started();
        await gate;
        return snap(id, "11");
      }
      return snap(id, "22");
    };
    const old = readAs(env, "A", loader("A"));
    await blocked;
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    const fresh = await readAs(env, "A", loader("A"));
    expect(fresh).toEqual({ source: "d1", defaultOfferId: "22" });
    expect(JSON.parse(kv.store.get(currentKvKey(kv, "A")) ?? "null").campaign.default_offer_id).toBe("22");
    release();
    await old; // 旧请求自身可返回旧值；其回填必须只落旧代键
    const after = await readAs(env, "A", loader("A"));
    expect(after).toEqual({ source: "memo", defaultOfferId: "22" });
    expect(JSON.parse(kv.store.get(currentKvKey(kv, "A")) ?? "null").campaign.default_offer_id).toBe("22");
  });

  it("定向失效不清无关 memo：C 仍 memo 命中且无 KV 读", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    await seedVersion(kv, "v1");
    const loader = (id: string) => async () => snap(id, "33");
    await readAs(env, "A", loader("A"));
    await readAs(env, "C", loader("C"));
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    kv.getMock.mockClear();
    const c = await readAs(env, "C", loader("C"));
    expect(c).toEqual({ source: "memo", defaultOfferId: "33" });
    expect(kv.getMock).not.toHaveBeenCalled();
  });

  it("两次连续保存：中间迟到旧读不复活，终值为第二次保存值", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    fakeCaches();
    await seedVersion(kv, "v1");
    const targets = new Map([["A", "11"]]);
    const loader = (id: string) => async () => snap(id, targets.get(id)!);
    await readAs(env, "A", loader("A"));
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    targets.set("A", "22");
    await invalidateConfigForEntity(env, "offers", "7");
    expect(await readAs(env, "A", loader("A"))).toEqual({ source: "d1", defaultOfferId: "22" });
    targets.set("A", "33");
    await invalidateConfigForEntity(env, "offers", "7");
    expect(await readAs(env, "A", loader("A"))).toEqual({ source: "d1", defaultOfferId: "33" });
  });

  it("代次写失败 → 保守全局 bump（不回退静默旧值）", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    fakeCaches();
    await seedVersion(kv, "v1");
    await readAs(env, "A", async (_db, id) => snap(id, "11"));
    const originalPut = kv.cache.put!;
    kv.cache.put = async (k: string, v: string, o?: unknown) => {
      if (k === liveConfigEpochKey("A")) throw new Error("epoch kv down");
      return originalPut(k, v, o);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { invalidateConfigForEntity } = await import("./live-config-cache");
      await invalidateConfigForEntity(env, "offers", "7");
    } finally {
      warn.mockRestore();
      kv.cache.put = originalPut;
    }
    expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1"); // 全局回退
    expect(await readAs(env, "A", async (_db, id) => snap(id, "22"))).toEqual({ source: "d1", defaultOfferId: "22" });
  });

  it("代次读失败 → 回源 D1 且不写缓存（不用空代次冒充）", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "v1");
    kv.putMock.mockClear();
    const originalGet = kv.cache.get!;
    kv.cache.get = async (k: string) => {
      if (k === liveConfigEpochKey("A")) throw new Error("epoch kv down");
      return originalGet(k);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await readAs(env, "A", async (_db, id) => snap(id, "22"))).toEqual({ source: "d1", defaultOfferId: "22" });
    } finally {
      warn.mockRestore();
      kv.cache.get = originalGet;
    }
    expect(kv.putMock).not.toHaveBeenCalled();
  });

  it("允许 origin 与无 origin：代次轮换后旧 URL 不命中", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    await seedVersion(kv, "v1");
    const { api, store } = fakeCaches();
    const targets = new Map([["A", "11"]]);
    const loader = async (_db: unknown, id: string) => snap(id, targets.get(id)!);
    await readAs(env, "A", loader as never);
    const urls = api.put.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.startsWith("https://livecfg.internal/__livecfg/v3/v1/"))).toBe(true);
    // 真实轮换：保存 → 新代次；独立 isolate（清 memo/Cache）用另一个允许 origin 读取，必须命中新键而非旧热值。
    targets.set("A", "22");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    expect(epochOf(kv, "A")).not.toBe("");
    store.clear();
    resetLiveConfigCacheMemos();
    kv.store.delete(liveConfigCacheKey("v1", "A"));
    const afterOrigin = await readAs(env, "A", loader as never, "https://allowed.invalid");
    expect(afterOrigin).toEqual({ source: "d1", defaultOfferId: "22" });
    const withOrigin = api.put.mock.calls.map(([u]) => String(u));
    expect(withOrigin.some((u) => u.startsWith(`https://allowed.invalid/__livecfg/v3/v1/${epochOf(kv, "A")}/`))).toBe(
      true,
    );
  });

  it("#630-B1 旧代次读取暂停后保存：回包不得回写旧代次/旧 memo，后续读保持新值", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    fakeCaches();
    await seedVersion(kv, "v1");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const blocked = new Promise<void>((r) => (started = r));
    const originalGet = kv.cache.get!;
    let paused = false;
    kv.cache.get = async (k: string, o?: unknown) => {
      if (k === liveConfigEpochKey("A") && !paused) {
        paused = true;
        const oldValue = kv.store.get(k) ?? null; // 保存前快照：旧负查
        started();
        await gate;
        return oldValue; // 迟到的旧回包
      }
      return originalGet(k, o);
    };
    const targets = new Map([["A", "11"]]);
    const loader = (id: string) => async () => snap(id, targets.get(id)!);
    const oldRead = readAs(env, "A", loader("A"));
    await blocked;
    targets.set("A", "22");
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "offers", "7");
    const fresh = await readAs(env, "A", loader("A"));
    expect(fresh).toEqual({ source: "d1", defaultOfferId: "22" });
    release();
    await oldRead; // 旧请求本身可以旧；其回包不得成为后续可见状态
    kv.cache.get = originalGet;
    const after = await readAs(env, "A", loader("A"));
    expect(after.defaultOfferId).toBe("22");
    expect(JSON.parse(kv.store.get(currentKvKey(kv, "A")) ?? "null").campaign.default_offer_id).toBe("22");
  });

  it("#630-B2 epoch 权威读 + ≤2s 选择器刷新：保存后新 isolate 立即读新代次，同 isolate ≤2s 内刷新", async () => {
    const { kv, env } = makeEnv({ DB: refs("A") });
    fakeCaches();
    await seedVersion(kv, "v1");
    let nowMs = 100_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    const loader = async () => snap("A", "11");
    try {
      expect(await readAs(env, "A", loader as never)).toEqual({ source: "d1", defaultOfferId: "11" });
      // 验证读 epoch 未传 cacheTtl: 30（避免 KV 边缘锁定 30s 旧值）
      const epochCall = kv.getMock.mock.calls.find(([k]) => String(k) === liveConfigEpochKey("A"));
      expect(epochCall).toHaveLength(1);
      // 模拟另一 isolate 保存：直接写入新 epoch token 到 KV（不更新本 isolate 内存）
      await kv.cache.put(liveConfigEpochKey("A"), "ep-remote-2");
      // 5s selector 过期后应立即切换新代次并回源读新值（≤10s 生效窗口）
      nowMs = 100_000 + 5_100;
      const fresh = await readAs(env, "A", async () => snap("A", "22"));
      expect(fresh).toEqual({ source: "d1", defaultOfferId: "22" });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("#630-B3 最大允许 config TTL + 迟到填充 + 持久标记：标记不因到期回退旧键", async () => {
    const { kv, env } = makeEnv({ DB: refs("A"), CLICK_CONFIG_CACHE_TTL: 86400 });
    fakeCaches();
    await seedVersion(kv, "v1");
    let nowMs = 200_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    try {
      const loader = async (_db: unknown, id: string) => snap(id, "11");
      await readAs(env, "A", loader as never);
      const { invalidateConfigForEntity } = await import("./live-config-cache");
      await invalidateConfigForEntity(env, "offers", "7");
      // 旧 isolate 迟到填充：保存后仍向旧(无 token)键写 11，config TTL 用合法最大值 86400s。
      await kv.cache.put(liveConfigCacheKey("v1", "A"), JSON.stringify(snap("A", "11")), { expirationTtl: 86400 });
      nowMs = 200_000 + 86_400_001; // 超过历史上任何固定标记 TTL / config TTL
      resetLiveConfigCacheMemos();
      const read = await readAs(env, "A", async () => snap("A", "22"));
      expect(read).toEqual({ source: "d1", defaultOfferId: "22" });
      // 标记是持久写入（无 expirationTtl），因此不会到期回退到尚存的旧键。
      const epochPut = kv.putMock.mock.calls.find(([k]) => String(k) === liveConfigEpochKey("A"));
      expect(epochPut).toHaveLength(2);
      expect(kv.store.has(liveConfigEpochKey("A"))).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("并发冷击 singleflight：同 isolate 并发读同 campaign 只回源一次 loader", async () => {
    const { kv, env } = makeEnv();
    fakeCaches();
    await seedVersion(kv, "v1");
    let calls = 0;
    const loader = vi.fn(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return cfg();
    });
    const [r1, r2, r3] = await Promise.all([
      readLiveClickConfigCached(env, "SF1", "replica", loader as never),
      readLiveClickConfigCached(env, "SF1", "replica", loader as never),
      readLiveClickConfigCached(env, "SF1", "replica", loader as never),
    ]);
    expect(calls).toBe(1);
    expect(r1).toEqual(cfg());
    expect(r2).toEqual(cfg());
    expect(r3).toEqual(cfg());
  });

  it("#1187 F6：singleflight loader 失败时等待者收到错误，且不产生 unhandled rejection", async () => {
    const { kv, env } = makeEnv();
    fakeCaches();
    await seedVersion(kv, "v1");
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const loader = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 10));
        throw new Error("d1 read failed");
      });
      const [r1, r2] = await Promise.allSettled([
        readLiveClickConfigCached(env, "SF-REJ", "replica", loader as never),
        readLiveClickConfigCached(env, "SF-REJ", "replica", loader as never),
      ]);
      expect(r1.status).toBe("rejected");
      expect(r2.status).toBe("rejected");
      // 给 Node 一个 event-loop turn 触发 unhandledRejection（若派生 Promise 未捕获）。
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toHaveLength(0);
      // inFlight 已清理：下一次调用会重新回源。
      await expect(readLiveClickConfigCached(env, "SF-REJ", "replica", loader as never)).rejects.toThrow(
        "d1 read failed",
      );
      expect(loader).toHaveBeenCalledTimes(2);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("Landing 编辑触发 landingEpoch 轮换：不 bump 全局 version，≤2s 内读到新 HTML", async () => {
    const { kv, env } = makeEnv({
      DB: {
        prepare: (sql: string) => ({
          bind: () => ({
            all: async () => ({
              success: true,
              results: sql.includes("campaign_id") ? [{ campaign_id: "A" }] : [{ id: "f1" }],
            }),
          }),
        }),
      },
    });
    fakeCaches();
    await seedVersion(kv, "v1");
    let html = "<html>v1</html>";
    const loader = vi.fn(async () => ({ available: true, html }));
    expect(await readLandingHtmlCached(env, "L7", loader)).toEqual({ available: true, html: "<html>v1</html>" });

    html = "<html>v2</html>";
    const { invalidateConfigForEntity } = await import("./live-config-cache");
    await invalidateConfigForEntity(env, "landings", "L7");
    expect(kv.store.get(liveConfigVersionKey)).toBe("v1");
    expect(await readLandingHtmlCached(env, "L7", loader)).toEqual({ available: true, html: "<html>v2</html>" });
  });

  it("批量编辑 20 个共享同一 Campaign 的 Offer 时仅写一次 campaign epoch、0 次全局 version bump (#665 P3)", async () => {
    const { kv, env } = makeEnv({
      DB: {
        prepare: (sql: string) => ({
          bind: () => ({
            all: async () => ({
              success: true,
              results: sql.includes("campaign_id") ? [{ campaign_id: "C1" }] : [{ id: "f1" }],
            }),
          }),
        }),
      },
    });
    await seedVersion(kv, "v1");
    const putBefore = kv.putMock.mock.calls.length;
    const { invalidateConfigForEntities } = await import("./live-config-cache");
    const offerIds = Array.from({ length: 20 }, (_, i) => String(i + 1));
    await invalidateConfigForEntities(env, "offers", offerIds);

    const newPuts = kv.putMock.mock.calls.slice(putBefore).map(([k]) => String(k));
    expect(newPuts.filter((k) => k === liveConfigVersionKey)).toHaveLength(0);
    expect(newPuts.filter((k) => k === "livecfg:v1:epoch:C1")).toHaveLength(1);
    expect(newPuts.filter((k) => k.startsWith("livecfg:v1:offer-epoch:"))).toHaveLength(20);
  });
});

// #1187（2026-12-10）：实体 epoch（offer/landing）与 campaign epoch / 版本键必须同源遵守
// CONFIG_SELECTOR_EDGE_TTL_SEC。此前实体 epoch 是裸 `cache.get()`，只能吃 KV 默认 60s 边缘缓存，
// 低流量 colo（点击间隔常 >60s）每一击都回中心，实测 US colo 比 AMS 多付 ~300ms。
describe("#1187 实体 epoch 边缘缓存一致性", () => {
  it("配置了 CONFIG_SELECTOR_EDGE_TTL_SEC 时，offer epoch 读携带 cacheTtl", async () => {
    const { kv, env } = makeEnv({ CONFIG_SELECTOR_EDGE_TTL_SEC: "30" });
    fakeCaches();
    resetLiveConfigCacheMemos();
    const { readOfferEpoch, offerEpochKey } = await import("./live-config-cache");
    kv.store.set(offerEpochKey("offer-9"), "ep-9");
    expect(await readOfferEpoch(env, "offer-9")).toBe("ep-9");
    const call = kv.getMock.mock.calls.find(([k]) => String(k) === offerEpochKey("offer-9"));
    expect(call?.[1]).toEqual({ cacheTtl: 30 });
  });

  it("未配置时保持裸读，不引入额外陈旧窗口", async () => {
    const { kv, env } = makeEnv();
    fakeCaches();
    resetLiveConfigCacheMemos();
    const { readOfferEpoch, offerEpochKey } = await import("./live-config-cache");
    kv.store.set(offerEpochKey("offer-8"), "ep-8");
    expect(await readOfferEpoch(env, "offer-8")).toBe("ep-8");
    const call = kv.getMock.mock.calls.find(([k]) => String(k) === offerEpochKey("offer-8"));
    expect(call).toHaveLength(1);
  });

  it("offers/landings epoch 写失败时回退 conservativeInvalidationFallback（全局 version bump）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { kv, env } = makeEnv({
        DB: {
          prepare: (sql: string) => ({
            bind: () => ({
              all: async () => ({
                success: true,
                results: sql.includes("campaign_id") ? [{ campaign_id: "C1" }] : [{ id: "f1" }],
              }),
            }),
          }),
        },
      });
      await seedVersion(kv, "v1");
      kv.putMock.mockImplementation(async (key: string, value: string) => {
        if (String(key).startsWith("livecfg:v1:offer-epoch:")) throw new Error("kv write failed");
        kv.store.set(key, value);
      });
      const { invalidateConfigForEntities } = await import("./live-config-cache");
      await invalidateConfigForEntities(env, "offers", ["offer-1"]);
      expect(kv.store.get(liveConfigVersionKey)).not.toBe("v1");
      expect(warn).toHaveBeenCalledWith({
        event: "livecfg_invalidation_incomplete",
        stage: "entity-epoch-bump-failed",
      });
    } finally {
      warn.mockRestore();
    }
  });
});

describe("选择器 SWR（CONFIG_SELECTOR_SWR_SEC）", () => {
  it("readLiveConfigVersion 在 SWR 宽限期内且有 defer 时 0ms 返回旧值，后台异步刷新生效且去重防惊群", async () => {
    const { kv, env } = makeEnv({ CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "30" });
    await seedVersion(kv, "v1");
    let nowMs = 100_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    try {
      expect(await readLiveConfigVersion(env)).toBe("v1");
      kv.getMock.mockClear();

      // 远端 KV 已更新为 v2，且模拟 KV 读延迟
      await kv.cache.put(liveConfigVersionKey, "v2");
      let resolveKv!: (val: string | null) => void;
      kv.getMock.mockImplementationOnce(
        () =>
          new Promise<string | null>((r) => {
            resolveKv = r;
          }),
      );

      // 超过 memo(5s)，仍在 SWR 宽限期(5s + 30s = 35s)内
      nowMs = 100_000 + 10_000;
      const bgTasks: Promise<unknown>[] = [];
      const defer = vi.fn((p: Promise<unknown>) => {
        bgTasks.push(p);
      });

      const results = await Promise.all([
        readLiveConfigVersion(env, defer),
        readLiveConfigVersion(env, defer),
        readLiveConfigVersion(env, defer),
        readLiveConfigVersion(env, defer),
        readLiveConfigVersion(env, defer),
      ]);
      expect(results).toEqual(["v1", "v1", "v1", "v1", "v1"]);
      expect(kv.getMock).toHaveBeenCalledTimes(1); // in-flight 去重防惊群
      expect(defer).toHaveBeenCalledTimes(1);

      resolveKv("v2");
      await Promise.all(bgTasks);

      // 后台刷新生效后，后续读取命中新版本 memo
      kv.getMock.mockClear();
      expect(await readLiveConfigVersion(env)).toBe("v2");
      expect(kv.getMock).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("readLiveConfigVersion 超出 SWR 宽限期、无 defer 或 SWR=0 时同步 await KV", async () => {
    let nowMs = 200_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    try {
      // 1) 超出 SWR 宽限期 (> 5s + 30s)
      {
        resetLiveConfigCacheMemos();
        const { kv, env } = makeEnv({ CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "30" });
        await seedVersion(kv, "v1");
        expect(await readLiveConfigVersion(env)).toBe("v1");
        await kv.cache.put(liveConfigVersionKey, "v2");
        nowMs = 200_000 + 35_001;
        const defer = vi.fn();
        expect(await readLiveConfigVersion(env, defer)).toBe("v2");
        expect(defer).not.toHaveBeenCalled();
      }
      // 2) 宽限期内但无 defer
      {
        resetLiveConfigCacheMemos();
        const { kv, env } = makeEnv({ CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "30" });
        nowMs = 200_000;
        await seedVersion(kv, "v1");
        expect(await readLiveConfigVersion(env)).toBe("v1");
        await kv.cache.put(liveConfigVersionKey, "v2");
        nowMs = 200_000 + 10_000;
        expect(await readLiveConfigVersion(env)).toBe("v2");
      }
      // 3) CONFIG_SELECTOR_SWR_SEC=0 一键回滚严格同步回源
      {
        resetLiveConfigCacheMemos();
        const { kv, env } = makeEnv({ CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "0" });
        nowMs = 200_000;
        await seedVersion(kv, "v1");
        expect(await readLiveConfigVersion(env)).toBe("v1");
        await kv.cache.put(liveConfigVersionKey, "v2");
        nowMs = 200_000 + 10_000;
        const defer = vi.fn();
        expect(await readLiveConfigVersion(env, defer)).toBe("v2");
        expect(defer).not.toHaveBeenCalled();
      }
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("readCampaignEpoch 在 SWR 宽限期命中、in-flight 去重，超窗或 SWR=0 同步回源", async () => {
    const { kv, env } = makeEnv({ CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "30" });
    await kv.cache.put(liveConfigEpochKey("C-SWR"), "ep-1");
    let nowMs = 300_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    try {
      expect(await readCampaignEpoch(env, "C-SWR")).toEqual({ status: "known", token: "ep-1" });
      kv.getMock.mockClear();

      let resolveKv!: (val: string | null) => void;
      kv.getMock.mockImplementationOnce(
        () =>
          new Promise<string | null>((r) => {
            resolveKv = r;
          }),
      );

      nowMs = 300_000 + 10_000; // SWR 宽限期内
      const bgTasks: Promise<unknown>[] = [];
      const defer = vi.fn((p: Promise<unknown>) => {
        bgTasks.push(p);
      });

      const res = await Promise.all([
        readCampaignEpoch(env, "C-SWR", defer),
        readCampaignEpoch(env, "C-SWR", defer),
        readCampaignEpoch(env, "C-SWR", defer),
      ]);
      expect(res).toEqual([
        { status: "known", token: "ep-1" },
        { status: "known", token: "ep-1" },
        { status: "known", token: "ep-1" },
      ]);
      expect(kv.getMock).toHaveBeenCalledTimes(1);
      expect(defer).toHaveBeenCalledTimes(1);

      resolveKv("ep-2");
      await Promise.all(bgTasks);
      expect(await readCampaignEpoch(env, "C-SWR")).toEqual({ status: "known", token: "ep-2" });

      // 超出 SWR 宽限期 → 同步回源
      await kv.cache.put(liveConfigEpochKey("C-SWR"), "ep-3");
      nowMs = Date.now() + 35_001;
      const defer2 = vi.fn();
      expect(await readCampaignEpoch(env, "C-SWR", defer2)).toEqual({ status: "known", token: "ep-3" });
      expect(defer2).not.toHaveBeenCalled();

      // SWR=0 → 严格同步回源
      const envOff = { ...env, CONFIG_SELECTOR_SWR_SEC: "0" } as Env;
      await kv.cache.put(liveConfigEpochKey("C-SWR"), "ep-4");
      nowMs = Date.now() + 6_000;
      const defer3 = vi.fn();
      expect(await readCampaignEpoch(envOff, "C-SWR", defer3)).toEqual({ status: "known", token: "ep-4" });
      expect(defer3).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// #1187（2026-12-11）D1 F1：失效/重验路径的「权威直读」（readVersionForInvalidation /
// readCampaignEpochAuthoritative）必须**保持裸读**，有意不携带 CONFIG_SELECTOR_EDGE_TTL_SEC：
// 它们必须立即看到最新代次来构造/校验旧键，若像 readLiveConfigVersion 那样加 KV 边缘缓存，
// 会把换代延迟到边缘 TTL，失效/重验形同虚设。同时它们是后台 waitUntil / 管理端路径（非 302
// 每击热路径），无 F1 每击成本。反例：若未来给权威直读加 cacheTtl，本用例即红。
describe("#1187 D1 F1 权威直读不携带选择器边缘缓存（有意裸读）", () => {
  it("失效路径直读本地 version 不带 cacheTtl（即使配置了 CONFIG_SELECTOR_EDGE_TTL_SEC）", async () => {
    const { kv, env } = makeEnv({ CONFIG_SELECTOR_EDGE_TTL_SEC: "30", DB: undefined });
    fakeCaches();
    resetLiveConfigCacheMemos();
    await seedVersion(kv, "vA");
    await invalidateLiveClickConfig(env, "1");
    const versionCall = kv.getMock.mock.calls.find(([k]) => String(k) === liveConfigVersionKey);
    expect(versionCall).toBeTruthy(); // 失效路径确实直读了权威版本
    expect(versionCall).toHaveLength(1); // 未携带 { cacheTtl } → 有意裸读
  });

  it("正例对照：readLiveConfigVersion 在配置边缘 TTL 时读版本携带 cacheTtl", async () => {
    const { kv, env } = makeEnv({ CONFIG_SELECTOR_EDGE_TTL_SEC: "30" });
    resetLiveConfigCacheMemos();
    kv.store.set(liveConfigVersionKey, "vA");
    expect(await readLiveConfigVersion(env)).toBe("vA");
    const call = kv.getMock.mock.calls.find(([k]) => String(k) === liveConfigVersionKey);
    expect(call?.[1]).toEqual({ cacheTtl: 30 });
  });
});

// #1511 评论追加：bumpLiveConfigVersion 结构化日志（caller/reason 仅白名单稳定枚举，不带 raw 错误/token/参数），
// 用于核实生产是否存在 Cron/offer-sync 等隐性全局 bump；invocation 调用点需把 caller 透传到回退 bump。
describe("bumpLiveConfigVersion 结构化日志（caller/reason）", () => {
  it("成功 bump 记录 caller/reason，且不泄露 token/KV 键", async () => {
    const { kv, env } = makeEnv();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await bumpLiveConfigVersion(env, { caller: "archive", reason: "retention_purge" });
      expect(log).toHaveBeenCalledTimes(1);
      const entry = log.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(entry).toEqual({ event: "livecfg_cache_version_bump", caller: "archive", reason: "retention_purge" });
      const raw = JSON.stringify(entry);
      expect(raw).not.toContain(kv.store.get(liveConfigVersionKey) ?? "__no_version__");
      expect(raw).not.toContain(liveConfigVersionKey);
    } finally {
      log.mockRestore();
    }
  });

  it("KV 绑定缺失 → failed 日志带 caller/reason", async () => {
    const env = { DB: {} } as unknown as Env;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await bumpLiveConfigVersion(env, { caller: "settings", reason: "settings_bots" });
      expect(log).not.toHaveBeenCalled();
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        { event: "livecfg_cache_version_bump_failed", caller: "settings", reason: "settings_bots" },
      ]);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it("KV put 抛错 → failed 日志带 caller/reason，不含原始错误/token", async () => {
    const { kv, env } = makeEnv();
    kv.putMock.mockRejectedValueOnce(new Error("secret-raw-db-error token-123"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await bumpLiveConfigVersion(env, { caller: "offer_sync", reason: "targeted-overflow" });
      const entries = warn.mock.calls.map((c) => c[0]);
      expect(entries).toEqual([
        { event: "livecfg_cache_version_bump_failed", caller: "offer_sync", reason: "targeted-overflow" },
      ]);
      expect(JSON.stringify(entries)).not.toMatch(/secret-raw-db-error|token-123/);
    } finally {
      warn.mockRestore();
    }
  });

  it("未登记/原始值一律归一为 unknown（caller/reason 只允许稳定枚举）", async () => {
    const { env } = makeEnv();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await bumpLiveConfigVersion(env, {
        caller: "raw-id-7?secret=1",
        reason: "raw error: secret-raw-db-error",
      });
      const entry = log.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(entry).toEqual({ event: "livecfg_cache_version_bump", caller: "unknown", reason: "unknown" });
      expect(JSON.stringify(entry)).not.toMatch(/raw-id|secret|raw error/);
    } finally {
      log.mockRestore();
    }
  });

  it("invalidation 调用点透传 caller：global 开关与 conservative fallback", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { invalidateConfigForEntity } = await import("./live-config-cache");
      // 1) CLICK_CACHE_INVALIDATION=global：caller 透传 + reason=global_switch
      const g = makeEnv({ DB: {}, CLICK_CACHE_INVALIDATION: "global" });
      await invalidateConfigForEntity(g.env, "offers", "7", "offer_sync");
      expect(log.mock.calls[0]?.[0]).toEqual({
        event: "livecfg_cache_version_bump",
        caller: "offer_sync",
        reason: "global_switch",
      });

      // 2) 分类失败保守回退：caller 透传 + reason=稳定 stage（与 livecfg_invalidation_incomplete 同源）
      log.mockClear();
      warn.mockClear();
      const f = makeEnv({ DB: {} });
      await invalidateConfigForEntity(f.env, "offers", "7", "admin");
      const fallbackStage = (warn.mock.calls[0]?.[0] as { stage?: string } | undefined)?.stage;
      expect(fallbackStage).toBeTruthy();
      expect(log.mock.calls[0]?.[0]).toEqual({
        event: "livecfg_cache_version_bump",
        caller: "admin",
        reason: fallbackStage,
      });
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        { event: "livecfg_invalidation_incomplete", stage: fallbackStage },
      ]);
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
  });
});
