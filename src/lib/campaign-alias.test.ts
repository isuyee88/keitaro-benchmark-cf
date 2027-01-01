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

  it("serves cold isolates from stable-URL L1 snapshot with 0 KV/D1 and evicts via background revalidation", async () => {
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

    // Cold isolate (both L0 and live-config memos cleared) hits stable-URL L1 snapshot directly: 0 D1, 0 blocking KV
    resetCampaignAliasCache();
    resetLiveConfigCacheMemos();
    const kvGetsBeforeCold = kv.gets;
    const second = await resolveCampaignIdByAliasCached(env, "tri-vpn-us", "reviews.example", {
      allowAnyDomainFallback: true,
      cacheBase: "https://reviews.example",
      defer,
    });
    expect(second).toBe("100");
    expect(db.queryCount).toBe(1);
    // Synchronous path did not touch KV; background revalidation runs inside deferred waitUntil.
    expect(kv.gets).toBe(kvGetsBeforeCold);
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
});
