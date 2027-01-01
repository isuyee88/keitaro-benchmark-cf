import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  invalidateLandingAliasEdgeCache,
  resolveAliasOfferContextCached,
  resolveLandingByAliasCached,
} from "./landing-alias-cache";

function makeMockDb(row: Record<string, unknown> | null) {
  const first = vi.fn().mockResolvedValue(row);
  const bind = vi.fn().mockReturnValue({ first });
  const prepare = vi.fn().mockReturnValue({ bind, first });
  return { db: { prepare } as unknown as D1Database, prepare, first };
}

describe("src/lib/landing-alias-cache (zero-KV / zero-DO L0 + Edge Cache)", () => {
  it("caches landing alias lookup in L0 memory so repeated hits make 0 D1 queries and clears on invalidation", async () => {
    const { db, prepare } = makeMockDb({
      id: 42,
      campaign_id: "59",
      name: "Demo LP",
      type: "local",
      html: "<h1>Hi</h1>",
      url: null,
      redirect_type: null,
      action_type: null,
      action_payload: null,
      domain_id: null,
      alias: "fast-demo",
      routing_rules: null,
      state: "active",
    });
    const env = { DB: db, CLICK_CONFIG_CACHE_TTL: "300" } as unknown as Env;

    const r1 = await resolveLandingByAliasCached(env, "fast-demo", "p.isuyee.com", { allowAnyDomainFallback: true });
    const r2 = await resolveLandingByAliasCached(env, "fast-demo", "p.isuyee.com", { allowAnyDomainFallback: true });
    expect(r1?.id).toBe(42);
    expect(r2?.id).toBe(42);
    expect(prepare).toHaveBeenCalledTimes(1);

    invalidateLandingAliasEdgeCache(env);
    await resolveLandingByAliasCached(env, "fast-demo", "p.isuyee.com", { allowAnyDomainFallback: true });
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("caches resolved alias offer context without touching KV and skips duplicate campaigns query", async () => {
    const first = vi.fn().mockResolvedValueOnce({
      default_offer_id: 77,
      offer_id: 77,
      offer_name: "NordVPN",
      offer_values: "[]",
    });
    first.mockResolvedValueOnce({
      id: 77,
      name: "NordVPN",
      url: "https://offer.example/go",
      state: "active",
      archived_at: null,
    });
    const bind = vi.fn().mockReturnValue({ first });
    const prepare = vi.fn().mockReturnValue({ bind, first });
    const kvGet = vi.fn();
    const env = {
      DB: { prepare } as unknown as D1Database,
      DOMAIN_CONFIG_CACHE: { get: kvGet } as unknown as KVNamespace,
      CLICK_CONFIG_CACHE_TTL: "300",
    } as unknown as Env;

    const c1 = await resolveAliasOfferContextCached(
      env,
      { id: 42, campaign_id: "59" },
      "<h1>No placeholders</h1>",
      null,
    );
    const c2 = await resolveAliasOfferContextCached(
      env,
      { id: 42, campaign_id: "59" },
      "<h1>No placeholders</h1>",
      null,
    );
    expect(c1.target?.campaignId).toBe("59");
    expect(c1.effectiveOffer?.offerId).toBe("77");
    expect(c2.effectiveOffer?.offerId).toBe("77");
    expect(kvGet).not.toHaveBeenCalled();
    // Cold miss: 1 query for campaigns LEFT JOIN offers + 1 query for offer row; warm hit: 0 queries
    expect(prepare).toHaveBeenCalledTimes(2);
  });
});
