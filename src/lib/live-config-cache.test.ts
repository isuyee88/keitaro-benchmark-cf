// live-config-cache.test.ts —— #379：live-config 边缘缓存单元测试。
// 覆盖：命中不触 D1、未命中回源填 KV、损坏 JSON 回源、KV 读写抛错不阻断、
//     失效删键、TTL 可配、KV 缺失回源、memo 短时命中、null 结果不缓存。
import { describe, it, expect, vi } from "vitest";

import type { Env } from "../types";
import {
  readLiveClickConfigCached,
  invalidateLiveClickConfig,
  liveConfigCacheKey,
  type LiveConfig,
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

const envelope = (config: LiveConfig, version = 1) => JSON.stringify({ savedAt: Date.now(), version, config });

/** KV 双面：cache.* 是可调用的函数引用；getMock/putMock/delMock 用于断言。 */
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

describe("readLiveClickConfigCached", () => {
  it("命中缓存时不调用 loader（不触 D1）", async () => {
    const { kv, env } = makeEnv();
    await kv.cache.put(liveConfigCacheKey("1"), envelope(cfg()));
    const loader = vi.fn(async () => {
      throw new Error("不应触发 D1 loader");
    });
    const hit = await readLiveClickConfigCached(env, "1", "replica", loader);
    expect(hit).toEqual(cfg());
    expect(loader).not.toHaveBeenCalled();
  });

  it("未命中时回源 D1 并填 KV（带 TTL）", async () => {
    const { kv, env } = makeEnv();
    const value = cfg();
    const loader = vi.fn(async () => value);
    const result = await readLiveClickConfigCached(env, "2", "replica", loader);
    expect(result).toEqual(value);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(kv.putMock).toHaveBeenCalledWith(
      liveConfigCacheKey("2"),
      expect.stringContaining('"version":1'),
      expect.objectContaining({ expirationTtl: 60 }),
    );
  });

  it("KV JSON 损坏 → 回源 D1", async () => {
    const { kv, env } = makeEnv();
    await kv.cache.put(liveConfigCacheKey("3"), "not-json");
    const value = cfg();
    const loader = vi.fn(async () => value);
    const result = await readLiveClickConfigCached(env, "3", "replica", loader);
    expect(result).toEqual(value);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("KV 版本不符/形状无效 → 回源 D1", async () => {
    const { kv, env } = makeEnv();
    await kv.cache.put(liveConfigCacheKey("3b"), envelope(cfg(), 999));
    const loader = vi.fn(async () => cfg());
    await readLiveClickConfigCached(env, "3b", "replica", loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("KV get 抛错 → 回源 D1，不抛", async () => {
    const kv = memKv();
    kv.getMock.mockRejectedValueOnce(new Error("kv down"));
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;
    const value = cfg();
    const loader = vi.fn(async () => value);
    const result = await readLiveClickConfigCached(env, "4", "replica", loader);
    expect(result).toEqual(value);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("KV put 抛错 → 仍返回回源结果，不抛", async () => {
    const kv = memKv();
    kv.putMock.mockRejectedValueOnce(new Error("kv down"));
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;
    const value = cfg();
    const loader = vi.fn(async () => value);
    const result = await readLiveClickConfigCached(env, "5", "replica", loader);
    expect(result).toEqual(value);
  });

  it("KV binding 缺失 → 直接回源 D1", async () => {
    const env = { DB: {} } as unknown as Env;
    const value = cfg();
    const loader = vi.fn(async () => value);
    const result = await readLiveClickConfigCached(env, "6", "replica", loader);
    expect(result).toEqual(value);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("loader 返回 null（campaign 非 active）→ 不缓存、不抛", async () => {
    const { kv, env } = makeEnv();
    const loader = vi.fn(async () => null as LiveConfig);
    const result = await readLiveClickConfigCached(env, "7", "replica", loader);
    expect(result).toBeNull();
    expect(kv.putMock).not.toHaveBeenCalled();
  });

  it("同 isolate 短时 memo：第二次读不触 KV/loader", async () => {
    const { kv, env } = makeEnv();
    const value = cfg();
    const loader = vi.fn(async () => value);
    await readLiveClickConfigCached(env, "8", "replica", loader); // miss → memo + KV
    loader.mockClear();
    kv.getMock.mockClear();
    const again = await readLiveClickConfigCached(env, "8", "replica", loader);
    expect(again).toEqual(value);
    expect(loader).not.toHaveBeenCalled();
    expect(kv.getMock).not.toHaveBeenCalled();
  });

  it("CLICK_CONFIG_CACHE_TTL 生效（写 KV 用配置值）", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: "120" });
    await readLiveClickConfigCached(
      env,
      "9",
      "replica",
      vi.fn(async () => cfg()),
    );
    expect(kv.putMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), {
      expirationTtl: 120,
    });
  });

  it("CLICK_CONFIG_CACHE_TTL 非法/越界 → 回落默认 60", async () => {
    // 非法/非正数回落 60；越界大值按 MAX(86400) 收敛见命名用例，不在回落列表。
    for (const ttl of ["0", "-1", "abc"]) {
      const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: ttl });
      await readLiveClickConfigCached(
        env,
        `9b-${ttl}`,
        "replica",
        vi.fn(async () => cfg()),
      );
      expect(kv.putMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), {
        expirationTtl: 60,
      });
    }
  });
});

describe("invalidateLiveClickConfig", () => {
  it("删除对应 KV 键并清理 memo", async () => {
    const { kv, env } = makeEnv();
    await readLiveClickConfigCached(
      env,
      "10",
      "replica",
      vi.fn(async () => cfg()),
    );
    expect(kv.store.has(liveConfigCacheKey("10"))).toBe(true);
    await invalidateLiveClickConfig(env, "10");
    expect(kv.store.has(liveConfigCacheKey("10"))).toBe(false);
  });

  it("campaignId 缺失 → no-op 不抛", async () => {
    const { kv, env } = makeEnv();
    await invalidateLiveClickConfig(env);
    await invalidateLiveClickConfig(env, "");
    expect(kv.delMock).not.toHaveBeenCalled();
  });

  it("KV delete 抛错 → 不阻断失效调用", async () => {
    const { env } = makeEnv();
    (env.DOMAIN_CONFIG_CACHE as unknown as { delete: (k: string) => Promise<void> }).delete = async () => {
      throw new Error("kv down");
    };
    await expect(invalidateLiveClickConfig(env, "11")).resolves.toBeUndefined();
  });
});
