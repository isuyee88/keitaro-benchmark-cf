import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  loadIndependentCurrentFlowCached,
  loadIndependentEligibleIdsCached,
  resetIndependentRuntimeCaches,
} from "./independent-runtime-cache";
import {
  landingEpochKey,
  liveConfigEpochKey,
  liveConfigVersionKey,
  resetLiveConfigCacheMemos,
} from "./live-config-cache";
import type { FlowRuntimeVersion } from "./runtime-versions";

class MemoryKv {
  store = new Map<string, string>();
  gets = 0;
  puts = 0;
  async get(key: string) {
    this.gets += 1;
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.puts += 1;
    this.store.set(key, value);
  }
  async delete(key: string) {
    this.store.delete(key);
  }
}

const sampleVersion: FlowRuntimeVersion = {
  v: 1,
  campaignId: "95",
  flowId: "112",
  schemaRevision: "46d83343-6ee8-4b45-99ee-392ab55d4e64",
  flowVersionId: "a".repeat(64),
  offerSelection: "after_click",
  landingPool: [{ landingId: "49", landingVersionId: "b".repeat(64), weight: 100, position: 0 }],
  offerPool: [{ offerId: "169", weight: 100, position: 0 }],
};

describe("independent-runtime-cache", () => {
  afterEach(() => {
    resetIndependentRuntimeCaches();
    resetLiveConfigCacheMemos();
  });

  it("caches currentFlow in L0/KV and re-queries when campaign epoch bumps", async () => {
    const kv = new MemoryKv();
    await kv.put(liveConfigVersionKey, "v-1");
    await kv.put(liveConfigEpochKey("95"), "ep-1");
    const env = { DOMAIN_CONFIG_CACHE: kv } as unknown as Env;
    const loader = vi.fn().mockResolvedValue({ collect_clicks: 1, parameters: null, use_title_as_keyword: 0 });
    const deferred: Promise<unknown>[] = [];

    const first = await loadIndependentCurrentFlowCached(env, sampleVersion, loader, (p) => deferred.push(p));
    await Promise.all(deferred);
    const second = await loadIndependentCurrentFlowCached(env, sampleVersion, loader);
    expect(first).toEqual({ collect_clicks: 1, parameters: null, use_title_as_keyword: 0 });
    expect(second).toEqual(first);
    expect(loader).toHaveBeenCalledTimes(1);

    // Clearing L0 still serves from KV without hitting loader.
    resetIndependentRuntimeCaches();
    const third = await loadIndependentCurrentFlowCached(env, sampleVersion, loader);
    expect(third).toEqual(first);
    expect(loader).toHaveBeenCalledTimes(1);

    // Campaign epoch bump forces a fresh D1 load.
    await kv.put(liveConfigEpochKey("95"), "ep-2");
    resetLiveConfigCacheMemos();
    const fourth = await loadIndependentCurrentFlowCached(env, sampleVersion, loader);
    expect(fourth).toEqual(first);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("caches eligible landing IDs and invalidates on landing epoch bump", async () => {
    const kv = new MemoryKv();
    await kv.put(liveConfigVersionKey, "v-1");
    await kv.put(landingEpochKey("49"), "lep-1");
    const env = { DOMAIN_CONFIG_CACHE: kv } as unknown as Env;
    const loader = vi.fn().mockResolvedValue(new Set(["49"]));
    const deferred: Promise<unknown>[] = [];

    const first = await loadIndependentEligibleIdsCached(env, "landing", ["49"], loader, (p) => deferred.push(p));
    await Promise.all(deferred);
    const second = await loadIndependentEligibleIdsCached(env, "landing", ["49"], loader);
    expect([...first]).toEqual(["49"]);
    expect([...second]).toEqual(["49"]);
    expect(loader).toHaveBeenCalledTimes(1);

    await kv.put(landingEpochKey("49"), "lep-2");
    resetLiveConfigCacheMemos();
    loader.mockResolvedValueOnce(new Set());
    const third = await loadIndependentEligibleIdsCached(env, "landing", ["49"], loader);
    expect([...third]).toEqual([]);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
