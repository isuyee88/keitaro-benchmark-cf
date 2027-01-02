import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import type { LiveConfig } from "./live-config-cache";
import { resetLiveConfigApiCache } from "./livecfg-cache-store";
import {
  applyBundleSizeGuard,
  BUNDLE_MAX_BYTES,
  computeLandingBundlePurgeKeys,
  publishLandingEntryBundle,
  readLandingEntryBundleCached,
  resetLandingEntryBundleCache,
  type LandingEntryBundleV1,
} from "./landing-entry-bundle";

function makeMinimalLiveConfig(campaignId: string): NonNullable<LiveConfig> {
  return {
    campaign: { id: Number(campaignId), name: "Demo", state: "active" },
    campaignConfig: {
      campaignId,
      state: "active",
      defaultSourceId: "",
      listMode: "blacklist",
      blacklist: [],
      whitelist: [],
      blockRedirect: "",
      parameters: [],
      useTitleAsKeyword: false,
    },
    flows: [],
    runtimeSettings: {
      version: 1,
      main: { attributionWindowMinutes: 43200, trackingCookies: true, ignorePrefetch: true, aliases: {} },
    },
  } as unknown as NonNullable<LiveConfig>;
}

describe("src/lib/landing-entry-bundle", () => {
  afterEach(() => {
    resetLandingEntryBundleCache();
    resetLiveConfigApiCache();
    vi.unstubAllGlobals();
  });

  it("publishes to 3-region R2 (7d TTL / 30d SWR), serves cold colos in 1 R2 GET with 0 KV, and evicts stale L1 on manifest change", async () => {
    const kvGet = vi.fn();
    const kvPut = vi.fn();
    const l1Store = new Map<string, Response>();
    const r2Store = new Map<string, string>();
    const putOpts: Array<Record<string, unknown> | undefined> = [];
    const manifestVersion = "v-10";
    let manifestEpoch = "ep-1";

    vi.stubGlobal("caches", {
      open: async () => ({
        match: async (url: string) => l1Store.get(url)?.clone(),
        put: async (url: string, res: Response) => {
          l1Store.set(url, res);
        },
        delete: async (url: string) => l1Store.delete(url),
      }),
    });

    const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
      const u = new URL(String(input));
      const key = u.pathname.replace(/^\//, "");
      if (key.includes("manifest-")) {
        return new Response(
          JSON.stringify({ version: manifestVersion, epochs: { "106": manifestEpoch }, updatedAt: 1 }),
          { status: 200 },
        );
      }
      const hit = r2Store.get(key);
      return hit ? new Response(hit, { status: 200 }) : new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeBucket = {
      put: async (k: string, body: string, opts?: Record<string, unknown>) => {
        r2Store.set(k, body);
        putOpts.push(opts);
        return {};
      },
    };
    const env = {
      CLICK_TOKEN_SECRET: "bundle-secret",
      LIVECFG_TIERED_ORIGIN_US: "https://cfg-us.isuyee.com",
      LIVECFG_R2_US: fakeBucket,
      DOMAIN_CONFIG_CACHE: { get: kvGet, put: kvPut },
    } as unknown as Env;

    const target = {
      alias: "rdt-ring-us",
      host: "reviews.example",
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      colo: "ATL",
    };

    // 1. Cold miss returns null and does not cache negative result
    expect(await readLandingEntryBundleCached(env, target)).toBeNull();
    expect(l1Store.size).toBe(0);
    expect(kvGet).not.toHaveBeenCalled();

    // 2. Publish bundle -> writes L0 + L1 + R2 with 7d TTL / 30d SWR
    const ok = await publishLandingEntryBundle(env, target, {
      campaignId: "106",
      liveConfig: makeMinimalLiveConfig("106"),
      captureEnabled: false,
      landings: {
        hash1: {
          v: 1,
          landingId: "50",
          contentHash: "hash1",
          html: "<html><a href='{offer}'>Go</a></html>",
          cta: { kind: "anchor_href", placeholder: "{offer}" },
        },
      },
    });
    expect(ok).toBe(true);
    expect(r2Store.size).toBe(1);
    expect(putOpts[0]).toEqual(
      expect.objectContaining({
        httpMetadata: expect.objectContaining({
          cacheControl: "public, max-age=604800, s-maxage=604800, stale-while-revalidate=2592000",
        }),
      }),
    );

    // 3. Brand-new cold colo (L0 + L1 cleared) fetches bundle in 1 R2 GET with 0 KV
    resetLandingEntryBundleCache();
    l1Store.clear();
    fetchMock.mockClear();
    const deferred: Promise<unknown>[] = [];
    const defer = (p: Promise<unknown>) => deferred.push(p);

    const coldHit = await readLandingEntryBundleCached(env, target, defer);
    await Promise.all(deferred.splice(0));
    expect(coldHit?.campaignId).toBe("106");
    expect(coldHit?.captureEnabled).toBe(false);
    expect(coldHit?.landings.hash1?.landingId).toBe("50");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(kvGet).not.toHaveBeenCalled();
    expect(kvPut).not.toHaveBeenCalled();
    expect(l1Store.size).toBe(1);

    // 4. Cold isolate on warm colo hits L1 and evicts via waitUntil when campaignEpoch bumps
    manifestEpoch = "ep-2";
    resetLandingEntryBundleCache();
    const warmHit = await readLandingEntryBundleCached(env, target, defer);
    expect(warmHit?.campaignId).toBe("106");
    expect(deferred.length).toBe(1);
    await Promise.all(deferred.splice(0));
    expect(l1Store.size).toBe(0);
  });

  it("drops landings HTML when serialized bundle exceeds 512KB size guard", () => {
    const oversized: LandingEntryBundleV1 = {
      v: 1,
      version: "v-1",
      campaignId: "106",
      campaignEpoch: "ep-1",
      liveConfig: makeMinimalLiveConfig("106"),
      flowVersions: {},
      independentMeta: {},
      landings: {
        big: {
          v: 1,
          landingId: "50",
          contentHash: "big",
          html: "x".repeat(BUNDLE_MAX_BYTES + 4096),
          cta: { kind: "anchor_href", placeholder: "{offer}" },
        },
      },
      captureEnabled: false,
      builtAt: Date.now(),
    };
    const guarded = applyBundleSizeGuard(oversized);
    expect(Object.keys(guarded.landings)).toHaveLength(0);
    expect(guarded.campaignId).toBe("106");
  });

  it("computes deterministic purge keys across host + wildcard combinations", async () => {
    const keys = await computeLandingBundlePurgeKeys("sec", ["rdt-ring-us"], ["reviews.example"]);
    expect(keys).toHaveLength(2);
    expect(keys.every((k) => k.startsWith("__livecfg/v1/lp-bundle/"))).toBe(true);
  });
});
