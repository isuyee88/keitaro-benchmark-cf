import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { resetCampaignAliasCache, resolveCampaignIdByAlias, resolveCampaignIdByAliasCached } from "./campaign-alias";
import { liveConfigVersionKey, resetLiveConfigCacheMemos } from "./live-config-cache";
import { resetLiveConfigApiCache } from "./livecfg-cache-store";

function makeFakeDb(
  rows: Array<{ id: number; alias: string; state: string; domain_id?: string | null; hostname?: string | null }>,
) {
  let queries = 0;
  const db = {
    get queryCount() {
      return queries;
    },
    prepare(_sql: string) {
      let args: unknown[] = [];
      return {
        bind(...params: unknown[]) {
          args = params;
          return this;
        },
        async first() {
          queries += 1;
          const aliasArg = String(args[0] ?? "").toLowerCase();
          const hostArg = String(args[1] ?? "").toLowerCase();
          const allowAny = Number(args[3] ?? 0) === 1;
          const matching = rows.filter((r) => r.state === "active" && r.alias.trim().toLowerCase() === aliasArg);
          const hostHit = hostArg
            ? matching.find((r) => (r.hostname ?? "").trim().toLowerCase() === hostArg)
            : undefined;
          if (hostHit) return { id: hostHit.id };
          const unboundHit = matching.find((r) => !r.domain_id);
          if (unboundHit) return { id: unboundHit.id };
          if (allowAny && matching[0]) return { id: matching[0].id };
          return null;
        },
      };
    },
  };
  return db as unknown as D1Database & { queryCount: number };
}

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

describe("src/lib/campaign-alias", () => {
  afterEach(() => {
    resetCampaignAliasCache();
    resetLiveConfigCacheMemos();
    resetLiveConfigApiCache();
    vi.unstubAllGlobals();
  });

  it("resolves host-bound campaign alias first, then unbound, then any active when fallback enabled in 1 SQL", async () => {
    const db = makeFakeDb([
      { id: 10, alias: "Roborock-US", state: "active", domain_id: "1", hostname: "go.brand.example" },
      { id: 20, alias: "roborock-us", state: "active", domain_id: null },
      { id: 30, alias: "only-bound", state: "active", domain_id: "2", hostname: "other.example" },
    ]);

    expect(await resolveCampaignIdByAlias(db, "roborock-us", "go.brand.example")).toBe("10");
    expect(await resolveCampaignIdByAlias(db, "ROBOROCK-US", "tracker.example")).toBe("20");
    expect(await resolveCampaignIdByAlias(db, "only-bound", "tracker.example")).toBeNull();
    expect(await resolveCampaignIdByAlias(db, "only-bound", "tracker.example", { allowAnyDomainFallback: true })).toBe(
      "30",
    );
    expect(db.queryCount).toBe(4);
  });

  it("ignores ct3 signed tokens and invalid aliases", async () => {
    const db = makeFakeDb([{ id: 1, alias: "ct3.fake", state: "active" }]);
    expect(await resolveCampaignIdByAlias(db, "ct3.fake", "tracker.example")).toBeNull();
    expect(await resolveCampaignIdByAlias(db, "bad/alias", "tracker.example")).toBeNull();
  });

  it("serves cold isolates from stable-URL L1 snapshot without blocking on KV and evicts via background revalidation", async () => {
    const db = makeFakeDb([
      { id: 100, alias: "tri-vpn-us", state: "active", domain_id: "9", hostname: "bound.example" },
    ]);
    const kv = new MemoryKv();
    await kv.put(liveConfigVersionKey, "v-1");
    const l1Store = new Map<string, Response>();
    vi.stubGlobal("caches", {
      open: async () => ({
        match: async (url: string) => l1Store.get(url)?.clone(),
        put: async (url: string, res: Response) => {
          l1Store.set(url, res);
        },
        delete: async (url: string) => l1Store.delete(url),
      }),
    });
    const env = { DB: db, DOMAIN_CONFIG_CACHE: kv } as unknown as Env;
    const deferred: Promise<unknown>[] = [];
    const defer = (p: Promise<unknown>) => deferred.push(p);

    const first = await resolveCampaignIdByAliasCached(env, "tri-vpn-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
    });
    await Promise.all(deferred.splice(0));
    expect(first).toBe("100");
    expect(db.queryCount).toBe(1);
    expect(l1Store.size).toBe(1);

    // Cold isolate (both L0 and live-config memos cleared) hits stable-URL L1 snapshot directly (0 D1)
    // and schedules background revalidation via waitUntil.
    resetCampaignAliasCache();
    resetLiveConfigCacheMemos();
    const second = await resolveCampaignIdByAliasCached(env, "tri-vpn-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
    });
    expect(second).toBe("100");
    expect(db.queryCount).toBe(1);
    expect(deferred.length).toBe(1);
    await Promise.all(deferred.splice(0));

    // Version bump causes background revalidation to evict stale L1 snapshot so the next hit refreshes from D1.
    await kv.put(liveConfigVersionKey, "v-2");
    resetCampaignAliasCache();
    resetLiveConfigCacheMemos();
    await resolveCampaignIdByAliasCached(env, "tri-vpn-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
    });
    await Promise.all(deferred.splice(0));
    expect(l1Store.size).toBe(0);

    const refreshed = await resolveCampaignIdByAliasCached(env, "tri-vpn-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
    });
    await Promise.all(deferred.splice(0));
    expect(refreshed).toBe("100");
    expect(db.queryCount).toBe(2);
    expect(l1Store.size).toBe(1);
  });

  it("uses 3-region R2 Smart Tiered Cache (7d TTL / 30d SWR) with zero KV reads/writes", async () => {
    const db = makeFakeDb([
      { id: 106, alias: "rdt-ring-us", state: "active", domain_id: "3", hostname: "reviews.example" },
    ]);
    const kv = new MemoryKv();
    const l1Store = new Map<string, Response>();
    const r2Store = new Map<string, string>();
    const putOpts: Array<Record<string, unknown> | undefined> = [];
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
        return new Response(JSON.stringify({ version: "v-r2-1", epochs: {}, updatedAt: 1 }), { status: 200 });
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
      DB: db,
      DOMAIN_CONFIG_CACHE: kv,
      CLICK_TOKEN_SECRET: "test-secret-r2",
      LIVECFG_TIERED_ORIGIN_US: "https://cfg-us.isuyee.com",
      LIVECFG_R2_US: fakeBucket,
    } as unknown as Env;
    const deferred: Promise<unknown>[] = [];
    const defer = (p: Promise<unknown>) => deferred.push(p);

    // 1. Cold miss fills L1 + R2 (7d TTL / 30d SWR) with 0 KV calls
    const first = await resolveCampaignIdByAliasCached(env, "rdt-ring-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
      colo: "IAD",
    });
    await Promise.all(deferred.splice(0));
    expect(first).toBe("106");
    expect(db.queryCount).toBe(1);
    expect(kv.gets).toBe(0);
    expect(kv.puts).toBe(0);
    expect(r2Store.size).toBe(1);
    expect(putOpts[0]).toEqual(
      expect.objectContaining({
        httpMetadata: expect.objectContaining({
          cacheControl: "public, max-age=604800, s-maxage=604800, stale-while-revalidate=2592000",
        }),
      }),
    );

    // 2. Brand-new cold colo (L0 + L1 empty) hits R2 Smart Tiered Cache with 7d edge TTL, 0 D1 & 0 KV
    resetCampaignAliasCache();
    l1Store.clear();
    const second = await resolveCampaignIdByAliasCached(env, "rdt-ring-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
      colo: "IAD",
    });
    await Promise.all(deferred.splice(0));
    expect(second).toBe("106");
    expect(db.queryCount).toBe(1);
    expect(kv.gets).toBe(0);
    expect(kv.puts).toBe(0);
    expect(l1Store.size).toBe(1);
    const aliasFetchCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("/alias/"));
    expect(aliasFetchCall?.[1]).toEqual(
      expect.objectContaining({
        cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 604800, "400-599": 0 } },
      }),
    );
  });
});
