import { describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../../types";
import type { LiveConfig } from "../../lib/live-config-cache/types";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { queryOne } from "../db";
import {
  bundleReadSource,
  campaignBundleCacheUrl,
  deleteCampaignBundleCache,
  readCampaignBundleCached,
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

describe("#1947 Phase 1: bundle-cache (D1 Global Read Replication + Cache API)", () => {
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

  it("reads from D1 replica via withSession('first-unconstrained') on L1 miss, then serves L1 Cache API hit with 0 D1 reads", async () => {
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

    const { cache, entries } = makeMemoryCache();
    const deferred: Promise<unknown>[] = [];
    const observations: Array<{ stage: string; outcome: string; detail?: string | null }> = [];
    const loader = vi.fn(async () => null);
    const env = { DB: replicaDb, CLICK_CONFIG_CACHE_TTL: "300", BUNDLE_READ_SOURCE: "d1_replica" } as unknown as Env;

    // 1st request: L1 miss -> D1 replica hit -> fills Cache API with CLICK_CONFIG_CACHE_TTL
    const r1 = await readCampaignBundleCached({
      env,
      campaignId: "camp-59",
      cacheBase: "https://p.isuyee.com",
      loader,
      defer: (p) => deferred.push(p),
      observe: (stage, outcome, detail) => observations.push({ stage, outcome, detail }),
      cache,
    });
    await Promise.all(deferred);
    expect(r1).toEqual(SAMPLE_CONFIG);
    expect(sessionCalls).toContain("first-unconstrained");
    expect(loader).not.toHaveBeenCalled();
    expect(d1QueryCount).toBe(1);
    expect(observations).toContainEqual({ stage: "d1", outcome: "hit", detail: "d1-replica:APAC" });
    const cacheKey = campaignBundleCacheUrl("camp-59", "https://p.isuyee.com");
    expect(entries.get(cacheKey)?.cacheControl).toBe("public, max-age=300");

    // 2nd request: L1 Cache API hit -> 0 D1 reads
    const r2 = await readCampaignBundleCached({
      env,
      campaignId: "camp-59",
      cacheBase: "https://p.isuyee.com",
      loader,
      observe: (stage, outcome, detail) => observations.push({ stage, outcome, detail }),
      cache,
    });
    expect(r2).toEqual(SAMPLE_CONFIG);
    expect(d1QueryCount).toBe(1);
    expect(observations).toContainEqual({ stage: "cache_api", outcome: "hit", detail: "cache-hit" });

    // Invalidation removes L1 cache entry
    expect(await deleteCampaignBundleCache("camp-59", "https://p.isuyee.com", cache)).toBe(true);
    expect(entries.has(cacheKey)).toBe(false);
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
});
