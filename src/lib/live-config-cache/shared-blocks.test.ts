import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";
import type { FlowConfig } from "../flow-config";
import {
  bumpLiveConfigVersion,
  globalRulesCacheKey,
  hydrateLiveConfigV3,
  isCampaignDecisionBlockV3,
  isGlobalRulesBlockV3,
  isSharedFlowBlockV3,
  liveConfigCacheKey,
  liveConfigVersionKey,
  readLiveClickConfigCached,
  resetLiveConfigCacheMemos,
  sharedFlowCacheKey,
  splitLiveConfigV3,
  type LiveConfig,
} from "../live-config-cache";
import { publishSharedBlocksV3 } from "./shared-blocks-store";

function makeFlow(over: Partial<FlowConfig> = {}): FlowConfig {
  return {
    flowId: "101",
    campaignId: "1",
    offerId: "501",
    landingId: null,
    isDefault: 0,
    state: "active",
    filters: JSON.stringify({ country: ["US", "GB"] }),
    weight: 100,
    position: 1,
    collectClicks: true,
    directUrl: null,
    actionType: null,
    actionPayload: null,
    offerSelection: "before_click",
    landingOfferMode: "paired",
    schemaRevision: "rev-1",
    runtimeRevision: "rt-1",
    rows: [],
    landingPool: [],
    offerPool: [],
    flowVersionId: null,
    ...over,
  };
}

function makeBotGuardFavouriteFlow(campaignId: string, over: Partial<FlowConfig> = {}): FlowConfig {
  return makeFlow({
    flowId: "75",
    campaignId,
    offerId: null,
    landingId: null,
    isDefault: 0,
    state: "active",
    filters: JSON.stringify({ is_bot: true, ip_proxy: true }),
    weight: 100,
    position: 0,
    collectClicks: false,
    actionType: "show_404",
    actionPayload: null,
    customBotUaPatterns: JSON.stringify([{ pattern: "BadCrawler", enabled: true, comment: "bot" }]),
    isFavourite: true,
    ...over,
  });
}

function makeLargeRuntimeSettings(): NonNullable<LiveConfig>["runtimeSettings"] {
  const uaRules = Array.from({ length: 600 }, (_, i) => ({
    pattern: `BotScannerSignature_${String(i).padStart(4, "0")}_Mozilla_Compat`,
    enabled: true,
    mode: "substring",
  }));
  return {
    main: { timezone: "UTC" },
    bots: { enabled: true, uaRules },
    privacy: { allowCollectingData: true },
    privacySnapshotConfirmed: true,
  } as unknown as NonNullable<LiveConfig>["runtimeSettings"];
}

function makeConfig(
  campaignId: string,
  flows: FlowConfig[],
  runtimeSettings = makeLargeRuntimeSettings(),
): NonNullable<LiveConfig> {
  return {
    campaign: { id: Number(campaignId), name: `Campaign ${campaignId}`, state: "active", archived_at: null },
    campaignConfig: { campaignId, state: "active", flowRotation: "weighted" },
    flows,
    runtimeSettings,
    sourceAliases: { keyword: ["kw", "q"] },
    pairedEligibility: {
      activeLandingIds: [],
      activeOfferIds: ["501"],
      checkedLandingIds: [],
      checkedOfferIds: ["501"],
    },
    uncappedOffers: {
      "501": {
        offerId: "501",
        url: `https://offer.example/c/${campaignId}?sub={subid}`,
        status: "active",
        redirectType: "302",
        networkOfferParameters: [],
      },
    },
  } as unknown as NonNullable<LiveConfig>;
}

function memKv() {
  const store = new Map<string, string>();
  const getMock = vi.fn(async (k: string, _o?: unknown) => store.get(k) ?? null);
  const putMock = vi.fn(async (k: string, v: string, _o?: unknown) => {
    store.set(k, v);
  });
  const delMock = vi.fn(async (k: string) => {
    store.delete(k);
  });
  return {
    store,
    getMock,
    putMock,
    delMock,
    cache: {
      get: (k: string, o?: unknown) => (o === undefined ? getMock(k) : getMock(k, o)),
      put: (k: string, v: string, o?: unknown) => (o === undefined ? putMock(k, v) : putMock(k, v, o)),
      delete: (k: string) => delMock(k),
    },
  };
}

beforeEach(() => {
  (globalThis as { caches?: unknown }).caches = undefined;
  resetLiveConfigCacheMemos();
});

describe("livecfg:v3 shared-blocks pure split & hydrate codecs", () => {
  it("losslessly round-trips standard campaign without favourite flows and cuts payload size by >=80%", () => {
    const original = makeConfig("10", [makeFlow({ flowId: "1001", campaignId: "10" })]);
    const split = splitLiveConfigV3("v1", original);

    expect(isCampaignDecisionBlockV3(split.campaignBlock)).toBe(true);
    expect(isGlobalRulesBlockV3(split.globalBlock)).toBe(true);
    expect(split.campaignBlock.sharedFlowRefs).toBeUndefined();
    expect(split.campaignBlock.flowOrder).toBeUndefined();
    expect(split.sharedFlows).toHaveLength(0);

    const monolithicBytes = JSON.stringify(original).length;
    const slimBytes = JSON.stringify(split.campaignBlock).length;
    expect(slimBytes).toBeLessThan(monolithicBytes * 0.2);

    const hydrated = hydrateLiveConfigV3(
      JSON.parse(JSON.stringify(split.campaignBlock)),
      JSON.parse(JSON.stringify(split.globalBlock)),
      new Map(),
      "v1",
    );
    expect(hydrated).toEqual(original);
  });

  it("extracts Favourite Bot-Guard Flow once while preserving per-campaign overrides and exact flow order", () => {
    const sharedRuntime = makeLargeRuntimeSettings();
    const cfgA = makeConfig(
      "1",
      [
        makeFlow({ flowId: "201", campaignId: "1", position: 0, offerId: "501" }),
        makeBotGuardFavouriteFlow("1", {
          position: 1,
          weight: 100,
          isDefault: 0,
          state: "active",
          collectClicks: false,
        }),
        makeFlow({ flowId: "202", campaignId: "1", position: 2, isDefault: 1, offerId: "502" }),
      ],
      sharedRuntime,
    );
    const cfgB = makeConfig(
      "2",
      [
        makeBotGuardFavouriteFlow("2", {
          position: 0,
          weight: 50,
          isDefault: 2,
          state: "inactive",
          collectClicks: true,
          flowVersionId: "fv-b",
          flowDeliveryVersion: 2,
        }),
        makeFlow({ flowId: "301", campaignId: "2", position: 1, offerId: "601" }),
      ],
      sharedRuntime,
    );

    const splitA = splitLiveConfigV3("v2", cfgA);
    const splitB = splitLiveConfigV3("v2", cfgB);

    expect(splitA.sharedFlows).toHaveLength(1);
    expect(splitB.sharedFlows).toHaveLength(1);
    expect(isSharedFlowBlockV3(splitA.sharedFlows[0].block)).toBe(true);
    // Shared Flow body is 100% identical across both campaigns despite different overrides
    expect(splitA.sharedFlows[0].block).toEqual(splitB.sharedFlows[0].block);
    expect(splitA.sharedFlows[0].flowEpoch).toMatch(/^[0-9a-f]{32}$/);
    expect(splitA.sharedFlows[0].flowEpoch).toBe(splitB.sharedFlows[0].flowEpoch);
    expect(splitA.campaignBlock.flows.map((f) => f.flowId)).toEqual(["201", "202"]);
    expect(splitA.campaignBlock.sharedFlowRefs?.[0]).toMatchObject({
      flowId: "75",
      flowEpoch: splitA.sharedFlows[0].flowEpoch,
      campaignId: "1",
      position: 1,
      collectClicks: false,
    });
    expect(splitB.campaignBlock.sharedFlowRefs?.[0]).toMatchObject({
      flowId: "75",
      flowEpoch: splitA.sharedFlows[0].flowEpoch,
      campaignId: "2",
      isDefault: 2,
      state: "inactive",
      weight: 50,
      flowVersionId: "fv-b",
      flowDeliveryVersion: 2,
    });

    const sharedMap = new Map([
      [splitA.sharedFlows[0].flowId, JSON.parse(JSON.stringify(splitA.sharedFlows[0].block))],
    ]);
    expect(
      hydrateLiveConfigV3(JSON.parse(JSON.stringify(splitA.campaignBlock)), splitA.globalBlock, sharedMap, "v2"),
    ).toEqual(cfgA);
    expect(
      hydrateLiveConfigV3(JSON.parse(JSON.stringify(splitB.campaignBlock)), splitB.globalBlock, sharedMap, "v2"),
    ).toEqual(cfgB);
  });

  it("fails closed when GlobalRulesBlockV3 or a referenced SharedFlowBlockV3 is missing or version-mismatched", () => {
    const original = makeConfig("1", [makeBotGuardFavouriteFlow("1")]);
    const split = splitLiveConfigV3("v1", original);

    expect(hydrateLiveConfigV3(split.campaignBlock, null, new Map(), "v1")).toBeNull();
    expect(hydrateLiveConfigV3(split.campaignBlock, split.globalBlock, new Map(), "v2")).toBeNull();
    expect(hydrateLiveConfigV3(split.campaignBlock, split.globalBlock, new Map(), "v1")).toBeNull();

    const corruptOrder = { ...split.campaignBlock, flowOrder: [] };
    const sharedMap = new Map([[split.sharedFlows[0].flowId, split.sharedFlows[0].block]]);
    expect(hydrateLiveConfigV3(corruptOrder, split.globalBlock, sharedMap, "v1")).toBeNull();
  });

  it("rejects malformed or legacy v2 objects in v3 type guards", () => {
    const legacy = makeConfig("1", []);
    expect(isCampaignDecisionBlockV3(legacy)).toBe(false);
    expect(isGlobalRulesBlockV3(legacy)).toBe(false);
    expect(isSharedFlowBlockV3(legacy)).toBe(false);
  });
});

describe("livecfg:v3 multi-campaign deduplication, hydration, and invalidation", () => {
  it("writes GlobalRulesBlockV3 and SharedFlowBlockV3 ONCE across 10 campaigns and hydrates via L0 memo", async () => {
    const kv = memKv();
    await kv.cache.put(liveConfigVersionKey, "v10");
    const runtime = makeLargeRuntimeSettings();
    const configs = new Map<string, NonNullable<LiveConfig>>();
    for (let i = 1; i <= 10; i++) {
      const cid = String(i);
      configs.set(
        cid,
        makeConfig(
          cid,
          [
            makeBotGuardFavouriteFlow(cid, { position: 0 }),
            makeFlow({ flowId: String(100 + i), campaignId: cid, position: 1 }),
          ],
          runtime,
        ),
      );
    }

    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;
    kv.putMock.mockClear();

    for (let i = 1; i <= 10; i++) {
      const cid = String(i);
      const loader = vi.fn(async () => configs.get(cid) ?? null);
      const loaded = await readLiveClickConfigCached(env, cid, "replica", loader);
      expect(loaded).toEqual(configs.get(cid));
      await new Promise((r) => setTimeout(r, 0));
    }

    const putKeys = kv.putMock.mock.calls.map(([key]) => String(key));
    expect(putKeys.filter((k) => k === globalRulesCacheKey("v10"))).toHaveLength(1);
    expect(putKeys.filter((k) => k.startsWith("livecfg:v3:shared-flow:v10:"))).toHaveLength(1);
    for (let i = 1; i <= 10; i++) {
      const rawCampaign = kv.store.get(liveConfigCacheKey("v10", String(i)));
      expect(rawCampaign).toBeDefined();
      expect(rawCampaign!.length).toBeLessThan(JSON.stringify(configs.get(String(i))).length * 0.25);
    }

    // Cold isolate simulation: reset memos and read Campaigns 1, 2, 3 from KV.
    // GlobalRulesBlockV3 & SharedFlowBlockV3 must be fetched from KV ONLY ONCE across all 3 campaigns!
    resetLiveConfigCacheMemos();
    kv.getMock.mockClear();
    const failLoader = vi.fn(async () => {
      throw new Error("should not hit D1");
    });

    for (const cid of ["1", "2", "3"]) {
      const res = await readLiveClickConfigCached(env, cid, "replica", failLoader);
      expect(res).toEqual(configs.get(cid));
    }
    expect(failLoader).not.toHaveBeenCalled();

    const getKeys = kv.getMock.mock.calls.map(([key]) => String(key));
    expect(getKeys.filter((k) => k === globalRulesCacheKey("v10"))).toHaveLength(1);
    expect(getKeys.filter((k) => k.startsWith("livecfg:v3:shared-flow:v10:"))).toHaveLength(1);
  });

  it("content-addresses Favourite Flow: edit yields new flowEpoch (no stale block), global bump clears memos", async () => {
    const a = splitLiveConfigV3("v1", makeConfig("1", [makeBotGuardFavouriteFlow("1")]));
    const b = splitLiveConfigV3(
      "v1",
      makeConfig("1", [makeBotGuardFavouriteFlow("1", { filters: JSON.stringify({ is_bot: false }) })]),
    );
    expect(a.sharedFlows[0].flowEpoch).not.toBe(b.sharedFlows[0].flowEpoch);
    expect(sharedFlowCacheKey("v1", a.sharedFlows[0].flowEpoch, "75")).not.toBe(
      sharedFlowCacheKey("v1", b.sharedFlows[0].flowEpoch, "75"),
    );

    const kv = memKv();
    await kv.cache.put(liveConfigVersionKey, "v1");
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;
    await bumpLiveConfigVersion(env, { caller: "settings", reason: "settings_bots" });
    const nextVersion = kv.store.get(liveConfigVersionKey);
    expect(nextVersion).toBeTruthy();
    expect(nextVersion).not.toBe("v1");
  });

  it("caches immutable v3 shared blocks in Cache API for contentWriteTtlSeconds (24h) instead of 300s", async () => {
    const kv = memKv();
    const putHeaders: Array<{ url: string; cacheControl: string | null }> = [];
    const fakeCache = {
      match: async () => undefined,
      put: async (req: RequestInfo | URL, res: Response) => {
        const url = typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url;
        putHeaders.push({ url, cacheControl: res.headers.get("cache-control") });
      },
      delete: async () => false,
    };
    const origCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = { open: async () => fakeCache };
    try {
      const env = {
        DB: {},
        DOMAIN_CONFIG_CACHE: kv.cache,
        CLICK_CONFIG_CACHE_TTL: "300",
        CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400",
      } as unknown as Env;
      const cfg = makeConfig("61", [makeBotGuardFavouriteFlow("61")]);
      const { globalBlock, sharedFlows } = splitLiveConfigV3("v-ttl-check", cfg);
      await publishSharedBlocksV3(env, "v-ttl-check", globalBlock, sharedFlows, "https://p.isuyee.com");
      const sharedPuts = putHeaders.filter((p) => p.url.includes("/__livecfg/v3/"));
      expect(sharedPuts.length).toBeGreaterThanOrEqual(2);
      for (const entry of sharedPuts) {
        expect(entry.cacheControl).toContain("max-age=86400");
      }
    } finally {
      (globalThis as { caches?: unknown }).caches = origCaches;
    }
  });
});
