// live-config-cache.test.ts —— #379 P1：版本化 live-config + landing HTML 边缘缓存单元测试。
// 覆盖：memo/CacheAPI/KV 命中不触 D1、miss 回源填缓存、损坏/抛错回源、版本缺失降级、
//     版本 bump 失效、landing 缓存、Cache API 不可用/解析失败、invalidate、TTL 可配。
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Env } from "../types";
import {
  readLiveClickConfigCached,
  readLandingHtmlCached,
  invalidateLiveClickConfig,
  bumpLiveConfigVersion,
  readLiveConfigVersion,
  resetLiveConfigCacheMemos,
  liveConfigCacheKey,
  landingHtmlCacheKey,
  liveConfigVersionKey,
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
  const getMock = vi.fn(async (k: string) => store.get(k) ?? null);
  const putMock = vi.fn(async (k: string, v: string, _o?: unknown) => {
    store.set(k, v);
  });
  const delMock = vi.fn(async (k: string) => {
    store.delete(k);
  });
  const cache = {
    get: (k: string) => getMock(k),
    put: (k: string, v: string, o?: unknown) => putMock(k, v, o),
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

/** Cache API 注入/清理（globalThis.caches）。 */
function fakeCaches() {
  const store = new Map<string, Response>();
  const api = {
    match: vi.fn(async (url: string) => store.get(url) ?? undefined),
    put: vi.fn(async (url: string, res: Response) => {
      store.set(url, res);
    }),
    delete: vi.fn(async (url: string) => store.delete(url)),
  };
  (globalThis as { caches?: unknown }).caches = { default: api };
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
    await kv.cache.put(liveConfigCacheKey("vA", "1"), JSON.stringify(cfg()));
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
    const result = await readLiveClickConfigCached(
      env,
      "2",
      "replica",
      vi.fn(async () => value),
    );
    expect(result).toEqual(value);
    expect(kv.putMock).toHaveBeenCalledWith(
      liveConfigCacheKey("vA", "2"),
      JSON.stringify(value),
      expect.objectContaining({ expirationTtl: 300 }),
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
    await kv.cache.put(liveConfigCacheKey("v1", "11"), JSON.stringify(cfg()));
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

  it("CLICK_CONFIG_CACHE_TTL 生效（写 KV 用配置值）", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: "120" });
    await seedVersion(kv, "vA");
    await readLiveClickConfigCached(
      env,
      "12",
      "replica",
      vi.fn(async () => cfg()),
    );
    expect(kv.putMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), { expirationTtl: 120 });
  });

  it("CLICK_CONFIG_CACHE_TTL 非法 → 回落默认 300", async () => {
    for (const ttl of ["0", "-1", "abc"]) {
      const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: ttl });
      await seedVersion(kv, `vI-${ttl}`);
      await readLiveClickConfigCached(
        env,
        `12b-${ttl}`,
        "replica",
        vi.fn(async () => cfg()),
      );
      expect(kv.putMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), { expirationTtl: 300 });
    }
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
      expect.objectContaining({ expirationTtl: 300 }),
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
    await api.put(
      `https://livecfg.internal/__livecfg/v2/vA/C2`,
      new Response(JSON.stringify(cfg()), { headers: { "cache-control": "max-age=60" } }),
    );
    const loader = vi.fn(async () => {
      throw new Error("不应回源");
    });
    const t = tracked();
    const result = await readLiveClickConfigCached(env, "C2", "replica", loader, t.onSource);
    expect(result).toEqual(cfg());
    expect(loader).not.toHaveBeenCalled();
    expect(t.sources).toContain("cache");
    // 仅版本 KV 读（1 次）；未读 config KV → Cache API 短路。
    expect(kv.getMock).toHaveBeenCalledTimes(1);
    expect(kv.getMock).toHaveBeenCalledWith(liveConfigVersionKey);
  });

  it("Cache API 解析失败 → 删除条目并回源", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    const { api } = fakeCaches();
    await api.put(
      `https://livecfg.internal/__livecfg/v2/vA/C3`,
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
    expect(api.delete).toHaveBeenCalledWith(`https://livecfg.internal/__livecfg/v2/vA/C3`);
  });

  it("Cache API match 抛错 → 静默回源", async () => {
    const { kv, env } = makeEnv();
    await seedVersion(kv, "vA");
    fakeCaches();
    (globalThis as unknown as { caches: { default: { match: () => Promise<never> } } }).caches.default.match =
      async () => {
        throw new Error("caches down");
      };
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
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: ids.map((campaign_id) => ({ campaign_id })) }),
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
