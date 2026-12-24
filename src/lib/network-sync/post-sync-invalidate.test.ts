import { describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";
import { createTestD1 } from "../testing/sqlite-d1";
import { compiledLandingKey } from "../landing-offer-inline";
import { offerConfigKey } from "../offer-config";
import { invalidateNetworkOfferSyncCaches } from "./post-sync-invalidate";

function createKvDouble(opts: { failPut?: boolean } = {}) {
  const puts: string[] = [];
  const deletes: string[] = [];
  const kv = {
    get: vi.fn(async () => null),
    put: vi.fn(async (key: string) => {
      if (opts.failPut) throw new Error("kv write transient failure");
      puts.push(key);
    }),
    delete: vi.fn(async (key: string) => {
      deletes.push(key);
    }),
  } as unknown as KVNamespace;
  return { kv, puts, deletes };
}

describe("invalidateNetworkOfferSyncCaches (#1871 SSOT)", () => {
  it("deduplicates offerIds and invalidates Offer KV, live config, and compiled landings in offers mode", async () => {
    const db = await createTestD1();
    try {
      await db.prepare("INSERT INTO networks (id, name, status) VALUES (7, 'Net 7', 'active')").run();
      await db
        .prepare(
          "INSERT INTO offers (id, name, url, status, payout, currency, network_id) VALUES (100, 'Offer 100', 'https://o.example/100', 'active', 5, 'USD', '7')",
        )
        .run();
      await db.prepare("INSERT INTO landings (id, name, url) VALUES (55, 'LP 55', 'https://lp.example/55')").run();
      await db.prepare("INSERT INTO landing_offer_refs (landing_id, offer_id) VALUES (55, 100)").run();

      const domain = createKvDouble();
      const landing = createKvDouble();
      const env = { DB: db, DOMAIN_CONFIG_CACHE: domain.kv, LANDING_PAGE_CACHE: landing.kv } as unknown as Env;

      await invalidateNetworkOfferSyncCaches(env, "7", ["100", "100", ""], { kvSyncMode: "offers" });
      expect(domain.puts).toContain(offerConfigKey("100"));
      expect(landing.deletes).toEqual([compiledLandingKey("55")]);
    } finally {
      db.close();
    }
  });

  it("isolates individual KV failures so compiled landing invalidation still succeeds", async () => {
    const db = await createTestD1();
    try {
      await db.prepare("INSERT INTO networks (id, name, status) VALUES (7, 'Net 7', 'active')").run();
      await db
        .prepare(
          "INSERT INTO offers (id, name, url, status, payout, currency, network_id) VALUES (100, 'Offer 100', 'https://o.example/100', 'active', 5, 'USD', '7')",
        )
        .run();
      await db.prepare("INSERT INTO landings (id, name, url) VALUES (88, 'LP 88', 'https://lp.example/88')").run();
      await db.prepare("INSERT INTO landing_offer_refs (landing_id, offer_id) VALUES (88, 100)").run();

      const domain = createKvDouble({ failPut: true });
      const landing = createKvDouble();
      const env = { DB: db, DOMAIN_CONFIG_CACHE: domain.kv, LANDING_PAGE_CACHE: landing.kv } as unknown as Env;

      await expect(
        invalidateNetworkOfferSyncCaches(env, "7", ["100"], { kvSyncMode: "network" }),
      ).resolves.toBeUndefined();
      expect(landing.deletes).toEqual([compiledLandingKey("88")]);
    } finally {
      db.close();
    }
  });
});
