import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  fetchTieredLiveConfigManifest,
  fetchTieredLiveConfigSnapshot,
  TIERED_FETCH_TIMEOUT_MS,
} from "./livecfg-serve-fetch";
import {
  buildLiveConfigManifestUrl,
  buildLiveConfigTieredUrl,
  liveConfigR2ObjectKey,
  liveConfigServeToken,
  pickLiveConfigTieredOrigin,
  publishLiveConfigManifest,
  publishLiveConfigTieredSnapshot,
  purgeLiveConfigTieredUrls,
  resolveLiveConfigTieredOrigin,
} from "./livecfg-serve-token";

describe("livecfg-serve-token & R2 tiered snapshot", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects empty, off, and same-hostname origins to prevent same-zone Worker 522 loops", () => {
    expect(resolveLiveConfigTieredOrigin({ TRACKER_ORIGIN: "https://p.isuyee.com" } as Env)).toBeNull();
    expect(
      resolveLiveConfigTieredOrigin({
        TRACKER_ORIGIN: "https://p.isuyee.com",
        LIVECFG_TIERED_ORIGIN: "off",
      } as Env),
    ).toBeNull();
    expect(
      resolveLiveConfigTieredOrigin({
        TRACKER_ORIGIN: "https://p.isuyee.com",
        LIVECFG_TIERED_ORIGIN: "https://p.isuyee.com",
      } as Env),
    ).toBeNull();
    expect(
      resolveLiveConfigTieredOrigin({
        TRACKER_ORIGIN: "https://p.isuyee.com",
        LIVECFG_TIERED_ORIGIN: "https://cfg.isuyee.com/",
      } as Env),
    ).toBe("https://cfg.isuyee.com");
  });

  it("publishes signed JSON snapshot to R2 with SWR cache-control and fetches via external tiered origin", async () => {
    const put = vi.fn(async () => null);
    const env = {
      CLICK_TOKEN_SECRET: "test-secret",
      TRACKER_ORIGIN: "https://p.isuyee.com",
      LIVECFG_TIERED_ORIGIN: "https://cfg.isuyee.com",
      LANDING_MEDIA: { put },
    } as unknown as Env;
    const token = await liveConfigServeToken("test-secret", "59");
    const snap = {
      version: "v1",
      token: "ep1",
      config: {
        v: 3,
        kind: "campaign",
        campaign: { id: "59", name: "Test", status: "active" },
        campaignConfig: { defaultOfferId: null },
        flows: [],
        sourceAliases: {},
      },
    };

    expect(await publishLiveConfigTieredSnapshot(env, "59", snap)).toBe(true);
    expect(put).toHaveBeenCalledWith(
      liveConfigR2ObjectKey("59", token),
      JSON.stringify(snap),
      expect.objectContaining({
        httpMetadata: expect.objectContaining({
          contentType: "application/json; charset=utf-8",
          cacheControl: "public, max-age=600, s-maxage=600, stale-while-revalidate=86400",
        }),
      }),
    );

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(snap), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const loaded = await fetchTieredLiveConfigSnapshot(env, "59");
    expect(loaded?.version).toBe("v1");
    expect(loaded?.token).toBe("ep1");
    expect(fetchMock).toHaveBeenCalledWith(
      buildLiveConfigTieredUrl("https://cfg.isuyee.com", "59", token),
      expect.objectContaining({
        method: "GET",
        cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 600, "400-599": 0 } },
      }),
    );
  });

  it("prefers executing colo over visitor continent to avoid cross-continent R2 fetches", async () => {
    const env = {
      CLICK_TOKEN_SECRET: "test-secret",
      TRACKER_ORIGIN: "https://p.isuyee.com",
      LIVECFG_TIERED_ORIGIN: "https://cfg.isuyee.com",
      LIVECFG_TIERED_ORIGIN_US: "https://cfg-us.isuyee.com",
      LIVECFG_TIERED_ORIGIN_EU: "https://cfg-eu.isuyee.com",
      LIVECFG_TIERED_ORIGIN_AP: "https://cfg-ap.isuyee.com",
    } as unknown as Env;

    // CN visitor (AS) routed via AMS (EU) -> must hit EU bucket, not AP
    expect(pickLiveConfigTieredOrigin(env, "AS", "AMS")).toBe("https://cfg-eu.isuyee.com");
    // US visitor (NA) routed via ARN/LHR/DUB (EU) -> must hit EU bucket, not US
    expect(pickLiveConfigTieredOrigin(env, "NA", "ARN")).toBe("https://cfg-eu.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "NA", "LHR")).toBe("https://cfg-eu.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "NA", "DUB")).toBe("https://cfg-eu.isuyee.com");
    // US visitor (NA) routed via HKG (AP) -> must hit AP bucket
    expect(pickLiveConfigTieredOrigin(env, "NA", "HKG")).toBe("https://cfg-ap.isuyee.com");
    // EU visitor routed via IAD (US) -> must hit US bucket
    expect(pickLiveConfigTieredOrigin(env, "EU", "IAD")).toBe("https://cfg-us.isuyee.com");
    // Unknown colo falls back to continent
    expect(pickLiveConfigTieredOrigin(env, "EU", "ZZZ")).toBe("https://cfg-eu.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "AS", "ZZZ")).toBe("https://cfg-ap.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "NA", "ZZZ")).toBe("https://cfg-us.isuyee.com");

    const snap = {
      version: "v3",
      token: "ep3",
      config: {
        v: 3,
        kind: "campaign",
        campaign: { id: "59", name: "Test", status: "active" },
        campaignConfig: { defaultOfferId: null },
        flows: [],
        sourceAliases: {},
      },
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(snap), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const token59 = await liveConfigServeToken("test-secret", "59");
    await fetchTieredLiveConfigSnapshot(env, "59", "AS", "AMS");
    expect(fetchMock).toHaveBeenCalledWith(
      buildLiveConfigTieredUrl("https://cfg-eu.isuyee.com", "59", token59),
      expect.anything(),
    );
  });

  it("routes by continent, writes all 3 regional R2 buckets concurrently, and purges all 3 origins", async () => {
    const putUs = vi.fn(async () => null);
    const putEu = vi.fn(async () => null);
    const putAp = vi.fn(async () => null);
    const env = {
      CLICK_TOKEN_SECRET: "test-secret",
      CF_API_TOKEN: "cf-tok",
      CF_ZONE_ID: "zone-123",
      TRACKER_ORIGIN: "https://p.isuyee.com",
      LIVECFG_TIERED_ORIGIN: "https://cfg.isuyee.com",
      LIVECFG_TIERED_ORIGIN_US: "https://cfg-us.isuyee.com",
      LIVECFG_TIERED_ORIGIN_EU: "https://cfg-eu.isuyee.com",
      LIVECFG_TIERED_ORIGIN_AP: "https://cfg-ap.isuyee.com",
      LIVECFG_R2_US: { put: putUs },
      LIVECFG_R2_EU: { put: putEu },
      LIVECFG_R2_AP: { put: putAp },
    } as unknown as Env;

    expect(pickLiveConfigTieredOrigin(env, "EU")).toBe("https://cfg-eu.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "AF")).toBe("https://cfg-eu.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "AS")).toBe("https://cfg-ap.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "OC")).toBe("https://cfg-ap.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "NA")).toBe("https://cfg-us.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env, "SA")).toBe("https://cfg-us.isuyee.com");
    expect(pickLiveConfigTieredOrigin(env)).toBe("https://cfg-us.isuyee.com");
    expect(TIERED_FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(1500);

    const snap = {
      version: "v2",
      token: "ep2",
      config: {
        v: 3,
        kind: "campaign",
        campaign: { id: "59", name: "Test", status: "active" },
        campaignConfig: { defaultOfferId: null },
        flows: [],
        sourceAliases: {},
      },
    };
    expect(await publishLiveConfigTieredSnapshot(env, "59", snap)).toBe(true);
    expect(putUs).toHaveBeenCalledTimes(1);
    expect(putEu).toHaveBeenCalledTimes(1);
    expect(putAp).toHaveBeenCalledTimes(1);

    expect(await publishLiveConfigManifest(env, "v2", { "59": "ep2" })).toBe(true);
    expect(putUs).toHaveBeenCalledTimes(2);
    expect(putEu).toHaveBeenCalledTimes(2);
    expect(putAp).toHaveBeenCalledTimes(2);

    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes("/purge_cache")) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes("manifest-")) {
        return new Response(JSON.stringify({ version: "v2", epochs: { "59": "ep2" }, updatedAt: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify(snap), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const token59 = await liveConfigServeToken("test-secret", "59");
    const tokenManifest = await liveConfigServeToken("test-secret", "__manifest__");

    await fetchTieredLiveConfigSnapshot(env, "59", "EU");
    expect(fetchMock).toHaveBeenCalledWith(
      buildLiveConfigTieredUrl("https://cfg-eu.isuyee.com", "59", token59),
      expect.objectContaining({
        cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 600, "400-599": 0 } },
      }),
    );

    const manifest = await fetchTieredLiveConfigManifest(env, "AS");
    expect(manifest?.version).toBe("v2");
    expect(fetchMock).toHaveBeenCalledWith(
      buildLiveConfigManifestUrl("https://cfg-ap.isuyee.com", tokenManifest),
      expect.objectContaining({
        cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 600, "400-599": 0 } },
      }),
    );

    expect(await purgeLiveConfigTieredUrls(env, ["59"])).toBe(true);
    const purgeCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("/purge_cache"));
    expect(purgeCall).toBeTruthy();
    const purgeBody = JSON.parse(String(purgeCall?.[1]?.body)) as { files: string[] };
    expect(purgeBody.files).toHaveLength(6);
    expect(purgeBody.files).toContain(buildLiveConfigManifestUrl("https://cfg-us.isuyee.com", tokenManifest));
    expect(purgeBody.files).toContain(buildLiveConfigManifestUrl("https://cfg-eu.isuyee.com", tokenManifest));
    expect(purgeBody.files).toContain(buildLiveConfigManifestUrl("https://cfg-ap.isuyee.com", tokenManifest));
    expect(purgeBody.files).toContain(buildLiveConfigTieredUrl("https://cfg-us.isuyee.com", "59", token59));
    expect(purgeBody.files).toContain(buildLiveConfigTieredUrl("https://cfg-eu.isuyee.com", "59", token59));
    expect(purgeBody.files).toContain(buildLiveConfigTieredUrl("https://cfg-ap.isuyee.com", "59", token59));
  });
});
