import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Ct3TokenPayload, Env } from "../../types";
import type { LiveConfig } from "../../lib/live-config-cache/types";
import type { CapacitySource } from "../../lib/offer-capacity-cache";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { resolveTargetOfferAndLanding } from "../../routes/click/offer-landing-resolve";
import type { ClickDecisionContext } from "../../routes/click/types";
import { queryOne } from "../db";
import {
  bundleReadSource,
  campaignBundleCacheUrl,
  deleteCampaignBundleCache,
  readCampaignBundleCached,
  resetBundleCacheMemo,
  upsertCampaignBundle,
} from "./bundle-cache";

function makeMemoryCache(): {
  cache: Cache;
  entries: Map<string, { body: string; cacheControl: string | null }>;
  matchSpy: ReturnType<typeof vi.fn>;
  putSpy: ReturnType<typeof vi.fn>;
} {
  const entries = new Map<string, { body: string; cacheControl: string | null }>();
  const matchSpy = vi.fn(async (key: RequestInfo | URL) => {
    const k = typeof key === "string" ? key : key instanceof URL ? key.toString() : key.url;
    const hit = entries.get(k);
    return hit ? new Response(hit.body, { headers: { "content-type": "application/json" } }) : undefined;
  });
  const putSpy = vi.fn(async (key: RequestInfo | URL, res: Response) => {
    const k = typeof key === "string" ? key : key instanceof URL ? key.toString() : key.url;
    entries.set(k, { body: await res.clone().text(), cacheControl: res.headers.get("cache-control") });
  });
  const deleteSpy = vi.fn(async (key: RequestInfo | URL) => {
    const k = typeof key === "string" ? key : key instanceof URL ? key.toString() : key.url;
    return entries.delete(k);
  });
  return {
    cache: { match: matchSpy, put: putSpy, delete: deleteSpy } as unknown as Cache,
    entries,
    matchSpy,
    putSpy,
  };
}

const SAMPLE_CONFIG = {
  campaignId: "camp-59",
  state: "active",
  flows: [],
} as unknown as NonNullable<LiveConfig>;

describe("#1947 Phase 1: bundle-cache (L0 Memo + L1 Cache API SWR + L2 D1 Replica)", () => {
  beforeEach(() => {
    resetBundleCacheMemo();
  });

  it("defaults BUNDLE_READ_SOURCE to kv and enables d1_replica only when explicitly set", () => {
    expect(bundleReadSource(undefined)).toBe("kv");
    expect(bundleReadSource({ BUNDLE_READ_SOURCE: "" })).toBe("kv");
    expect(bundleReadSource({ BUNDLE_READ_SOURCE: "kv" })).toBe("kv");
    expect(bundleReadSource({ BUNDLE_READ_SOURCE: "d1_replica" })).toBe("d1_replica");
    expect(bundleReadSource({ BUNDLE_READ_SOURCE: "  D1_REPLICA " })).toBe("d1_replica");
  });

  it("applies 0103_campaign_bundles migration and increments version on upsert", async () => {
    const db = (await createTestD1()) as unknown as D1Database;
    expect(await upsertCampaignBundle(db, "camp-59", SAMPLE_CONFIG, "2027-01-02T00:00:00Z")).toBe(true);
    const first = await queryOne<{ version: number; bundle_json: string; updated_at: string }>(
      db,
      "SELECT version, bundle_json, updated_at FROM campaign_bundles WHERE campaign_id = ?",
      ["camp-59"],
    );
    expect(first?.version).toBe(1);
    expect(JSON.parse(first?.bundle_json ?? "{}")).toEqual(SAMPLE_CONFIG);

    const updated = { ...SAMPLE_CONFIG, state: "paused" } as unknown as NonNullable<LiveConfig>;
    expect(await upsertCampaignBundle(db, "camp-59", updated, "2027-01-02T00:05:00Z")).toBe(true);
    const second = await queryOne<{ version: number; bundle_json: string }>(
      db,
      "SELECT version, bundle_json FROM campaign_bundles WHERE campaign_id = ?",
      ["camp-59"],
    );
    expect(second?.version).toBe(2);
    expect((JSON.parse(second?.bundle_json ?? "{}") as { state: string }).state).toBe("paused");
  });

  it("serves L2 D1 replica -> L0 memo -> L1 Cache API on cold isolate with 0 D1 reads", async () => {
    const rawDb = (await createTestD1()) as unknown as D1Database;
    await upsertCampaignBundle(rawDb, "camp-59", SAMPLE_CONFIG);

    const sessionCalls: string[] = [];
    let d1QueryCount = 0;
    const replicaDb = {
      prepare: (sql: string) => {
        d1QueryCount += 1;
        const stmt = rawDb.prepare(sql);
        return {
          bind: (...params: unknown[]) => {
            const bound = stmt.bind(...params);
            return {
              ...bound,
              all: async <T>() => {
                const res = await bound.all<T>();
                return { ...res, meta: { ...(res.meta ?? {}), served_by_region: "APAC", rows_read: 1 } };
              },
            };
          },
        };
      },
      withSession: (constraint: string) => {
        sessionCalls.push(constraint);
        return replicaDb;
      },
    } as unknown as D1Database;

    const { cache, entries, matchSpy } = makeMemoryCache();
    const deferred: Promise<unknown>[] = [];
    const observations: Array<{ stage: string; outcome: string; detail?: string | null }> = [];
    const loader = vi.fn(async () => null);
    const env = {
      DB: replicaDb,
      CLICK_CONFIG_CACHE_TTL: "300",
      CLICK_CONFIG_L1_TTL_SEC: "86400",
      BUNDLE_READ_SOURCE: "d1_replica",
    } as unknown as Env;
    const t0 = 1_800_000_000_000;

    // 1st request: L0/L1 miss -> L2 D1 replica hit -> seeds L0 memo + L1 Cache API (long max-age)
    const r1 = await readCampaignBundleCached({
      env,
      campaignId: "camp-59",
      cacheBase: "https://p.isuyee.com",
      loader,
      defer: (p) => deferred.push(p),
      observe: (stage, outcome, detail) => observations.push({ stage, outcome, detail }),
      cache,
      nowMs: t0,
    });
    await Promise.all(deferred);
    expect(r1).toEqual(SAMPLE_CONFIG);
    expect(sessionCalls).toContain("first-unconstrained");
    expect(loader).not.toHaveBeenCalled();
    expect(d1QueryCount).toBe(1);
    expect(observations).toContainEqual({ stage: "d1", outcome: "hit", detail: "d1-replica:APAC" });
    const cacheKey = campaignBundleCacheUrl("camp-59", "https://p.isuyee.com");
    expect(entries.get(cacheKey)?.cacheControl).toBe("public, max-age=86400");

    // 2nd request (warm isolate): L0 memo hit -> 0 Cache API reads & 0 D1 reads
    const matchCallsBeforeMemo = matchSpy.mock.calls.length;
    const r2 = await readCampaignBundleCached({
      env,
      campaignId: "camp-59",
      cacheBase: "https://p.isuyee.com",
      loader,
      observe: (stage, outcome, detail) => observations.push({ stage, outcome, detail }),
      cache,
      nowMs: t0 + 10_000,
    });
    expect(r2).toEqual(SAMPLE_CONFIG);
    expect(matchSpy.mock.calls.length).toBe(matchCallsBeforeMemo);
    expect(d1QueryCount).toBe(1);
    expect(observations).toContainEqual({ stage: "memo", outcome: "hit", detail: "memo-hit" });

    // 3rd request (cold isolate in same colo): L1 Cache API hit -> 0 D1 reads
    resetBundleCacheMemo();
    const r3 = await readCampaignBundleCached({
      env,
      campaignId: "camp-59",
      cacheBase: "https://p.isuyee.com",
      loader,
      observe: (stage, outcome, detail) => observations.push({ stage, outcome, detail }),
      cache,
      nowMs: t0 + 20_000,
    });
    expect(r3).toEqual(SAMPLE_CONFIG);
    expect(d1QueryCount).toBe(1);
    expect(observations).toContainEqual({ stage: "cache_api", outcome: "hit", detail: "cache-hit" });

    // Invalidation removes both L0 memo and L1 cache entry
    expect(await deleteCampaignBundleCache("camp-59", "https://p.isuyee.com", cache)).toBe(true);
    expect(entries.has(cacheKey)).toBe(false);
  });

  it("serves stale Cache API entry via SWR without blocking and refreshes from D1 replica in background", async () => {
    const db = (await createTestD1()) as unknown as D1Database;
    const v1 = { ...SAMPLE_CONFIG, state: "v1" } as unknown as NonNullable<LiveConfig>;
    const v2 = { ...SAMPLE_CONFIG, state: "v2" } as unknown as NonNullable<LiveConfig>;
    await upsertCampaignBundle(db, "camp-swr", v1);

    const { cache } = makeMemoryCache();
    const deferred: Promise<unknown>[] = [];
    const observations: Array<{ stage: string; outcome: string; detail?: string | null }> = [];
    const loader = vi.fn(async () => null);
    const env = { DB: db, CLICK_CONFIG_CACHE_TTL: "300", BUNDLE_READ_SOURCE: "d1_replica" } as unknown as Env;
    const t0 = 1_800_000_000_000;

    await readCampaignBundleCached({
      env,
      campaignId: "camp-swr",
      loader,
      defer: (p) => deferred.push(p),
      cache,
      nowMs: t0,
    });
    await Promise.all(deferred);
    deferred.length = 0;

    // Update D1 to v2 and simulate cold isolate after TTL (300s) expired
    await upsertCampaignBundle(db, "camp-swr", v2);
    resetBundleCacheMemo();

    const staleHit = await readCampaignBundleCached({
      env,
      campaignId: "camp-swr",
      loader,
      defer: (p) => deferred.push(p),
      observe: (stage, outcome, detail) => observations.push({ stage, outcome, detail }),
      cache,
      nowMs: t0 + 400_000,
    });
    expect(staleHit).toEqual(v1);
    expect(observations).toContainEqual({ stage: "cache_api", outcome: "stale", detail: "cache-swr" });

    // Background SWR refresh finishes -> subsequent request gets v2 from L0 memo
    await Promise.all(deferred);
    const refreshed = await readCampaignBundleCached({
      env,
      campaignId: "camp-swr",
      loader,
      cache,
      nowMs: Date.now(),
    });
    expect(refreshed).toEqual(v2);
  });

  it("falls back to loader on cold campaign_bundles table and lazily backfills D1 + Cache API", async () => {
    const db = (await createTestD1()) as unknown as D1Database;
    const { cache, entries } = makeMemoryCache();
    const deferred: Promise<unknown>[] = [];
    const loader = vi.fn(async () => SAMPLE_CONFIG);
    const env = { DB: db, CLICK_CONFIG_CACHE_TTL: "300", BUNDLE_READ_SOURCE: "d1_replica" } as unknown as Env;

    const result = await readCampaignBundleCached({
      env,
      campaignId: "camp-cold",
      loader,
      defer: (p) => deferred.push(p),
      cache,
    });
    await Promise.all(deferred);

    expect(result).toEqual(SAMPLE_CONFIG);
    expect(loader).toHaveBeenCalledTimes(1);
    const backfilled = await queryOne<{ version: number }>(
      db,
      "SELECT version FROM campaign_bundles WHERE campaign_id = ?",
      ["camp-cold"],
    );
    expect(backfilled?.version).toBe(1);
    expect(entries.has(campaignBundleCacheUrl("camp-cold"))).toBe(true);
  });

  it("uses inline uncappedOffers fast path on d1_replica even when cfgSrc is d1 (0 KV/D1 capacity reads)", async () => {
    const dbPrepareSpy = vi.fn();
    const kvGetSpy = vi.fn();
    const uncappedOffer = {
      offerId: "143",
      url: "https://example.com/offer",
      status: "active",
      redirectType: "302" as const,
    };
    const liveConfigsByCampaign = new Map<string, LiveConfig>([
      ["61", { uncappedOffers: { "143": uncappedOffer } } as unknown as LiveConfig],
    ]);
    const state = {
      env: {
        DB: { prepare: dbPrepareSpy },
        DOMAIN_CONFIG_CACHE: { get: kvGetSpy },
        BUNDLE_READ_SOURCE: "d1_replica",
      },
      c: { json: vi.fn() },
      cacheBase: "https://p.isuyee.com",
      defer: vi.fn(),
      timingOn: false,
      observeConfig: () => undefined,
      capacityReads: {},
      landingReads: {},
      liveConfigsByCampaign,
      cfgSrc: "d1",
      mark: vi.fn(),
      offerCapacitySource: undefined,
      landingSource: undefined,
    };
    const ctx = { state, recordClickSystemLog: vi.fn() } as unknown as ClickDecisionContext;
    const payload = { campaignId: "61", offerId: "143" } as Ct3TokenPayload;
    const capState: { src: CapacitySource } = { src: "none" };

    const res = await resolveTargetOfferAndLanding(ctx, payload, null, "143", "86", "", capState);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.offerId).toBe("143");
      expect(res.offer.url).toBe("https://example.com/offer");
    }
    expect(capState.src).toBe("memo");
    expect(state.offerCapacitySource).toBe("inline");
    expect(dbPrepareSpy).not.toHaveBeenCalled();
    expect(kvGetSpy).not.toHaveBeenCalled();
  });
});
