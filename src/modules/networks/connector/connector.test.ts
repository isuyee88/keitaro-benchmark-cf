import { describe, expect, it } from "vitest";

import { app } from "../../../app";
import { signJwt } from "../../../lib/jwt";
import { num, parseCsv, pick, toObjects } from "./csv";
import { createGenericCsvConnector } from "./adapters/generic-csv";
import { createGenericJsonConnector } from "./adapters/generic-json";
import { dedupeConversions, planOfferSync, reconcileConversions } from "./plan";
import { runNetworkOfferSync } from "./offer-sync";
import { writeConnectorConfig } from "./registry";
import { createTestD1 } from "../../../lib/testing/sqlite-d1";
import type { FetchContext } from "./types";

const ctx = (body: string, maxRows = 100): FetchContext => ({
  fetch: async () => ({ ok: true, status: 200, text: async () => body }),
  maxRows,
});

describe("connector/csv", () => {
  it("parses quoted fields, escaped quotes and CRLF", () => {
    const rows = parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n');
    expect(rows).toEqual([
      ["a", "b"],
      ["x,1", 'he said "hi"'],
    ]);
  });

  it("ignores blank lines and trailing newline", () => {
    expect(parseCsv("a,b\n\n1,2\n\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("maps header row to lowercased keys and trims", () => {
    const objs = toObjects([
      ["Name ", "URL"],
      ["Offer A", "https://a.example"],
    ]);
    expect(objs).toEqual([{ name: "Offer A", url: "https://a.example" }]);
  });

  it("falls back to positional keys when headerRow=false", () => {
    expect(toObjects([["x", "y"]], false)).toEqual([{ c0: "x", c1: "y" }]);
  });

  it("pick returns first non-empty alias; num parses money-ish input", () => {
    const row = { offer_name: "A", url: "" } as Record<string, string>;
    expect(pick(row, "name", "offer_name")).toBe("A");
    expect(num("1,234.5")).toBe(1234.5);
    expect(num("$1.20")).toBe(1.2);
    expect(num("1.20 USD")).toBe(1.2);
    expect(num("€ 2,500.75")).toBe(2500.75);
    expect(num("")).toBeUndefined();
  });
});

describe("connector/adapters/generic-csv", () => {
  it("maps offers with alias tolerance and drops rows missing name/url", async () => {
    const csv = [
      "offer_name,offer_url,state,payout,currency,offer_id",
      "Alpha,https://a.example/,paused,1.5,eur,o-1",
      "NoUrl,,,,,",
      "Beta,https://b.example/,weird,,,",
    ].join("\n");
    const offers = await createGenericCsvConnector().listOffers(
      { kind: "generic_csv", offersUrl: "https://net.example/offers.csv" },
      ctx(csv),
    );
    expect(offers).toHaveLength(2);
    expect(offers[0]).toEqual({
      name: "Alpha",
      url: "https://a.example/",
      status: "paused",
      payout: 1.5,
      currency: "EUR",
      networkOfferId: "o-1",
    });
    // 未知状态回落 active，且缺列不伪造 payout/currency
    expect(offers[1]).toEqual({ name: "Beta", url: "https://b.example/", status: "active" });
  });

  it("returns empty when url not configured (no throw)", async () => {
    await expect(createGenericCsvConnector().listOffers({ kind: "generic_csv" }, ctx(""))).resolves.toEqual([]);
  });

  it("maps conversions, drops rows without conversionId/clickId, and fills {from}/{to}", async () => {
    const csv = [
      "conversion_id,click_id,status,revenue,payout,currency",
      "c-1,clk-1,SALE,10,2,usd",
      ",clk-2,lead,1,0.1,usd",
      "c-3,,lead,1,0.1,usd",
    ].join("\n");
    let requested = "";
    const fetchCtx: FetchContext = {
      fetch: async (url) => {
        requested = url;
        return { ok: true, status: 200, text: async () => csv };
      },
      maxRows: 100,
    };
    const rows = await createGenericCsvConnector().listConversions(
      { kind: "generic_csv", conversionsUrl: "https://net.example/c.csv?from={from}&to={to}" },
      fetchCtx,
      { from: "2026-12-01", to: "2026-12-02" },
    );
    expect(requested).toBe("https://net.example/c.csv?from=2026-12-01&to=2026-12-02");
    expect(rows).toEqual([
      {
        conversionId: "c-1",
        clickId: "clk-1",
        status: "sale",
        revenue: 10,
        payout: 2,
        currency: "USD",
      },
    ]);
  });

  it("throws on non-ok HTTP so the route reports 502 instead of silently syncing nothing", async () => {
    const bad: FetchContext = {
      fetch: async () => ({ ok: false, status: 503, text: async () => "" }),
      maxRows: 10,
    };
    await expect(createGenericCsvConnector().listOffers({ kind: "generic_csv", offersUrl: "u" }, bad)).rejects.toThrow(
      /HTTP 503/,
    );
  });
});

describe("connector/plan", () => {
  const existing = [
    { name: "Same", url: "https://s/", status: "active", payout: 1, currency: "USD" },
    { name: "Changed", url: "https://old/", status: "active", payout: 1, currency: "USD" },
    { name: "LocalOnly", url: "https://l/", status: "active", payout: 1, currency: "USD" },
  ];

  it("splits create/update/unchanged and counts local-only without deleting", () => {
    const plan = planOfferSync(
      [
        { name: "Same", url: "https://s/", status: "active", payout: 1, currency: "USD" },
        { name: "Changed", url: "https://new/", status: "active" },
        { name: "New", url: "https://n/", status: "active" },
      ],
      existing,
    );
    expect(plan.unchanged.map((o) => o.name)).toEqual(["Same"]);
    expect(plan.update.map((o) => o.name)).toEqual(["Changed"]);
    expect(plan.create.map((o) => o.name)).toEqual(["New"]);
    expect(plan.staleLocalOnly).toBe(1);
  });

  it("dedupes repeated names inside one CSV (first wins)", () => {
    const plan = planOfferSync(
      [
        { name: "Dup", url: "https://1/", status: "active" },
        { name: "Dup", url: "https://2/", status: "active" },
      ],
      [],
    );
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0].url).toBe("https://1/");
  });

  it("dedupeConversions drops包内重复 and counts missing-key rows separately", () => {
    const res = dedupeConversions([
      { conversionId: "a", clickId: "c1", status: "sale" },
      { conversionId: "a", clickId: "c1", status: "sale" },
      { conversionId: "", clickId: "c2", status: "lead" },
    ]);
    expect(res.unique).toHaveLength(1);
    expect(res.duplicates).toBe(1);
    expect(res.invalid).toBe(1);
  });
});

describe("connector/reconcile (#783 P2)", () => {
  const net = (id: string, revenue?: number) => ({ conversionId: id, clickId: `c-${id}`, status: "sale", revenue });

  it("classifies matched / 漏回传 / 多算 / 金额不一致", () => {
    const r = reconcileConversions(
      [net("both", 10), net("only-net", 5), net("diff", 10), net("diff2", 10)],
      [
        { conversionId: "both", revenue: 10 },
        { conversionId: "only-tracker", revenue: 7 },
        { conversionId: "diff", revenue: 8 },
        { conversionId: "diff2", revenue: 10.004 },
      ],
    );
    expect(r.matched).toBe(3); // both, diff, diff2
    expect(r.missingInTracker.count).toBe(1); // only-net
    expect(r.missingInTracker.samples[0].conversionId).toBe("only-net");
    expect(r.missingAtNetwork.count).toBe(1); // only-tracker
    // diff: 10 vs 8 → 2 元差异；diff2: 10 vs 10.004 四舍五入后相等 → 不算不一致
    expect(r.amountMismatch.count).toBe(1);
    expect(r.amountMismatch.samples[0]).toEqual({
      conversionId: "diff",
      networkRevenue: 10,
      trackerRevenue: 8,
      delta: 2,
    });
  });

  it("computes revenue totals and signed delta (network - tracker)", () => {
    const r = reconcileConversions([net("a", 10), net("b", 5)], [{ conversionId: "a", revenue: 10 }]);
    expect(r.networkRevenueTotal).toBe(15);
    expect(r.trackerRevenueTotal).toBe(10);
    expect(r.revenueDelta).toBe(5); // 联盟多报 5
  });

  it("caps samples but keeps true counts", () => {
    const rows = Array.from({ length: 50 }, (_, i) => net(`n${i}`, 1));
    const r = reconcileConversions(rows, [], 5);
    expect(r.missingInTracker.count).toBe(50);
    expect(r.missingInTracker.samples).toHaveLength(5);
  });

  it("does not double count duplicate conversionIds on either side", () => {
    const r = reconcileConversions(
      [net("dup", 10), net("dup", 999)],
      [
        { conversionId: "dup", revenue: 10 },
        { conversionId: "dup", revenue: 777 },
      ],
    );
    expect(r.networkCount).toBe(1);
    expect(r.trackerCount).toBe(1);
    expect(r.networkRevenueTotal).toBe(10);
    expect(r.trackerRevenueTotal).toBe(10);
    expect(r.revenueDelta).toBe(0);
  });

  it("treats missing tracker revenue as 0 (DB column is NOT NULL DEFAULT 0)", () => {
    const r = reconcileConversions([net("x", 3)], [{ conversionId: "x" }]);
    expect(r.amountMismatch.count).toBe(1);
    expect(r.amountMismatch.samples[0].trackerRevenue).toBe(0);
  });

  it("empty network side means every tracker row is 多算", () => {
    const r = reconcileConversions(
      [],
      [
        { conversionId: "t1", revenue: 4 },
        { conversionId: "t2", revenue: 6 },
      ],
    );
    expect(r.matched).toBe(0);
    expect(r.missingAtNetwork.count).toBe(2);
    expect(r.missingInTracker.count).toBe(0);
    expect(r.revenueDelta).toBe(-10);
  });
});

describe("connector/adapters/generic-json (#783 P2)", () => {
  it("lists offers and conversions from envelopes or explicit itemsPath", async () => {
    const c = createGenericJsonConnector();
    expect(c.capabilities.has("balance")).toBe(true);

    const offers = await c.listOffers(
      { kind: "generic_json", offersUrl: "https://net.example/offers", itemsPath: "payload.rows" },
      ctx(
        JSON.stringify({
          payload: {
            rows: [
              { offer_name: "JSON Offer", offer_url: "https://o.example/1", payout: 4.5, currency: "eur" },
              { offer_name: "Broken" },
            ],
          },
        }),
      ),
    );
    expect(offers).toEqual([
      { name: "JSON Offer", url: "https://o.example/1", status: "active", payout: 4.5, currency: "EUR" },
    ]);

    const convs = await c.listConversions(
      { kind: "generic_json", conversionsUrl: "https://net.example/conv?from={from}&to={to}" },
      ctx(JSON.stringify({ data: [{ txn_id: "tx1", sub_id: "c1", revenue: 12.5 }] })),
      { from: "2026-12-01", to: "2026-12-02" },
    );
    expect(convs).toEqual([{ conversionId: "tx1", clickId: "c1", status: "approved", revenue: 12.5 }]);
  });

  it("reads normalized balance from JSON payload and rejects non-numeric payloads", async () => {
    const c = createGenericJsonConnector();
    const bal = await c.getBalance?.(
      { kind: "generic_json", balanceUrl: "https://net.example/balance" },
      ctx(JSON.stringify({ data: { available: 128.45, currency: "usd", updated_at: "2026-12-04T00:00:00Z" } })),
    );
    expect(bal).toEqual({ balance: 128.45, currency: "USD", updatedAt: "2026-12-04T00:00:00Z" });

    const missing = await c.getBalance?.(
      { kind: "generic_json", balanceUrl: "https://net.example/balance" },
      ctx(JSON.stringify({ ok: true })),
    );
    expect(missing).toBeNull();
  });
});

function makeKv() {
  const map = new Map<string, string>();
  return {
    get: async (k: string) => map.get(k) ?? null,
    put: async (k: string, v: string) => {
      map.set(k, v);
    },
    delete: async (k: string) => {
      map.delete(k);
    },
  };
}

describe("connector/offer-sync D1 integration (P1-o & P1-q)", () => {
  it("creates offers without payout column or with currency symbols without hitting NOT NULL constraint", async () => {
    const DB = await createTestD1();
    const kv = makeKv();
    try {
      await DB.prepare("INSERT INTO networks (id, name, status) VALUES (1, 'Net A', 'active')").run();
      await writeConnectorConfig(kv as never, "1", {
        kind: "generic_csv",
        offersUrl: "https://net.example/offers.csv",
      });
      const csv = [
        "name,url,status,payout",
        "NoPayout,https://offer.example/no-payout,active,",
        'DollarPayout,https://offer.example/dollar,active,"$1.25"',
        'EuroCode,https://offer.example/euro,active,"2.50 EUR"',
      ].join("\n");
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response(csv, { status: 200 })) as typeof fetch;
      try {
        const res = await runNetworkOfferSync({ DB, DOMAIN_CONFIG_CACHE: kv } as never, "1", { apply: true });
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.created).toBe(3);
        expect(res.failed).toEqual([]);
        const rows = (
          await DB.prepare(
            "SELECT name, payout, status_source FROM offers WHERE network_id = '1' ORDER BY id ASC",
          ).all()
        ).results as Array<{ name: string; payout: number; status_source: string }>;
        expect(rows).toEqual([
          { name: "NoPayout", payout: 0, status_source: "synced" },
          { name: "DollarPayout", payout: 1.25, status_source: "synced" },
          { name: "EuroCode", payout: 2.5, status_source: "synced" },
        ]);
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      DB.close();
    }
  });

  it("does not revive locally paused offers (status_source='manual') when network reports active", async () => {
    const DB = await createTestD1();
    const kv = makeKv();
    try {
      await DB.prepare("INSERT INTO networks (id, name, status) VALUES (1, 'Net A', 'active')").run();
      await DB.prepare(
        "INSERT INTO offers (id, name, url, status, status_source, payout, network_id) VALUES (10, 'ManualPaused', 'https://old.example/', 'paused', 'manual', 1.0, '1')",
      ).run();
      await DB.prepare(
        "INSERT INTO offers (id, name, url, status, status_source, payout, network_id) VALUES (11, 'SyncedPaused', 'https://old2.example/', 'paused', 'synced', 1.0, '1')",
      ).run();
      await writeConnectorConfig(kv as never, "1", {
        kind: "generic_csv",
        offersUrl: "https://net.example/offers.csv",
      });
      const csv = [
        "name,url,status,payout",
        "ManualPaused,https://new.example/,active,2.0",
        "SyncedPaused,https://new2.example/,active,2.0",
      ].join("\n");
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response(csv, { status: 200 })) as typeof fetch;
      try {
        const res = await runNetworkOfferSync({ DB, DOMAIN_CONFIG_CACHE: kv } as never, "1", { apply: true });
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.updated).toBe(2);
        expect(res.statusSkippedLocal).toBe(1);
        const manual = (await DB.prepare(
          "SELECT status, url, payout, status_source FROM offers WHERE id = 10",
        ).first()) as Record<string, unknown>;
        expect(manual).toMatchObject({
          status: "paused",
          url: "https://new.example/",
          payout: 2,
          status_source: "manual",
        });
        const synced = (await DB.prepare(
          "SELECT status, url, payout, status_source FROM offers WHERE id = 11",
        ).first()) as Record<string, unknown>;
        expect(synced).toMatchObject({
          status: "active",
          url: "https://new2.example/",
          payout: 2,
          status_source: "synced",
        });
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      DB.close();
    }
  });

  it("sets status_source='manual' via admin PUT/bulk-state, skips no-op DB writes on sync, and computes staleLocalOnly against full incoming in paged mode", async () => {
    const DB = await createTestD1();
    const kv = makeKv();
    const secret = "test-admin-secret-0123456789abcdef";
    const { token } = await signJwt("admin", secret);
    const env = { DB, DOMAIN_CONFIG_CACHE: kv, ADMIN_JWT_SECRET: secret } as never;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    try {
      await DB.prepare("INSERT INTO networks (id, name, status) VALUES (1, 'Net A', 'active')").run();
      await DB.prepare(
        "INSERT INTO offers (id, name, url, status, status_source, payout, currency, network_id) VALUES (20, 'PutPaused', 'https://o20.example/', 'active', 'synced', 1.5, 'USD', '1')",
      ).run();
      await DB.prepare(
        "INSERT INTO offers (id, name, url, status, status_source, payout, currency, network_id) VALUES (21, 'BulkPaused', 'https://o21.example/', 'active', 'synced', 2.0, 'USD', '1')",
      ).run();

      // 1) Admin PUT /api/admin/offers/:id with status='paused' marks status_source='manual'
      const putRes = await app.request(
        "/api/admin/offers/20",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            name: "PutPaused",
            url: "https://o20.example/",
            status: "paused",
            payout: 1.5,
            currency: "USD",
            network_id: "1",
          }),
        },
        env,
      );
      expect(putRes.status).toBe(200);

      // 2) Admin POST /api/admin/offers/bulk-state marks status_source='manual'
      const bulkRes = await app.request(
        "/api/admin/offers/bulk-state",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ ids: ["21"], state: "paused" }),
        },
        env,
      );
      expect(bulkRes.status).toBe(200);

      const beforeSync = await DB.prepare(
        "SELECT id, status, status_source FROM offers WHERE id IN (20, 21) ORDER BY id",
      ).all();
      expect(beforeSync.results).toEqual([
        { id: 20, status: "paused", status_source: "manual" },
        { id: 21, status: "paused", status_source: "manual" },
      ]);

      await writeConnectorConfig(kv as never, "1", {
        kind: "generic_csv",
        offersUrl: "https://net.example/offers.csv",
      });
      // Network reports both as active with identical url/payout/currency
      const csv = [
        "name,url,status,payout,currency",
        "PutPaused,https://o20.example/,active,1.5,USD",
        "BulkPaused,https://o21.example/,active,2.0,USD",
      ].join("\n");
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response(csv, { status: 200 })) as typeof fetch;
      try {
        // Paged sync (pageSize=1, cursor='0') must NOT count BulkPaused on page 2 as staleLocalOnly
        // and must NOT execute a no-op DB update for PutPaused (updated=0, statusSkippedLocal=1)
        const page1 = await runNetworkOfferSync(env, "1", { apply: true, cursor: "0", pageSize: 1 });
        expect(page1.ok).toBe(true);
        if (!page1.ok) return;
        expect(page1.staleLocalOnly).toBe(0);
        expect(page1.updated).toBe(0);
        expect(page1.statusSkippedLocal).toBe(1);
        expect(page1.nextCursor).toBe("1");

        // Page 2 (cursor='1') also skips no-op DB write for BulkPaused and stays paused
        const page2 = await runNetworkOfferSync(env, "1", { apply: true, cursor: page1.nextCursor, pageSize: 1 });
        expect(page2.ok).toBe(true);
        if (!page2.ok) return;
        expect(page2.staleLocalOnly).toBe(0);
        expect(page2.updated).toBe(0);
        expect(page2.statusSkippedLocal).toBe(1);
        expect(page2.nextCursor).toBeNull();

        const afterSync = await DB.prepare(
          "SELECT id, status, status_source FROM offers WHERE id IN (20, 21) ORDER BY id",
        ).all();
        expect(afterSync.results).toEqual([
          { id: 20, status: "paused", status_source: "manual" },
          { id: 21, status: "paused", status_source: "manual" },
        ]);
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      DB.close();
    }
  });

  it("rejects SSRF URLs and clears stored credentials on origin change for both /connector and /sync (#1870)", async () => {
    const DB = await createTestD1();
    const kv = makeKv();
    const secret = "test-admin-secret-0123456789abcdef";
    const { token } = await signJwt("admin", secret);
    const env = { DB, DOMAIN_CONFIG_CACHE: kv, ADMIN_JWT_SECRET: secret } as never;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    try {
      await DB.prepare("INSERT INTO networks (id, name, status) VALUES (1, 'Net Sec', 'active')").run();

      // 1) /connector rejects SSRF URLs
      for (const badUrl of [
        "http://169.254.169.254/latest/meta-data",
        "https://127.0.0.1/offers.csv",
        "https://net.example:8443/offers.csv",
      ]) {
        const res = await app.request(
          "/api/admin/networks/1/connector",
          {
            method: "PUT",
            headers,
            body: JSON.stringify({ kind: "generic_csv", offersUrl: badUrl }),
          },
          env,
        );
        expect(res.status, badUrl).toBe(400);
      }

      // 2) /connector stores credential, preserves on same origin, clears on new origin without new credential
      const saveConn = await app.request(
        "/api/admin/networks/1/connector",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            kind: "generic_csv",
            offersUrl: "https://net-a.example/v1/offers.csv",
            apiToken: "net-secret-tok",
          }),
        },
        env,
      );
      expect(saveConn.status).toBe(200);
      expect(((await saveConn.json()) as any).credential.hasStoredCredential).toBe(true);

      const sameOriginConn = await app.request(
        "/api/admin/networks/1/connector",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            kind: "generic_csv",
            offersUrl: "https://net-a.example/v2/offers.csv",
            balanceUrl: "https://net-a.example/balance",
          }),
        },
        env,
      );
      expect(sameOriginConn.status).toBe(200);
      expect(((await sameOriginConn.json()) as any).credential.hasStoredCredential).toBe(true);

      const movedOriginConn = await app.request(
        "/api/admin/networks/1/connector",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            kind: "generic_csv",
            offersUrl: "https://attacker.example/steal.csv",
          }),
        },
        env,
      );
      expect(movedOriginConn.status).toBe(200);
      expect(((await movedOriginConn.json()) as any).credential.hasStoredCredential).toBe(false);

      // 3) /sync rejects SSRF apiUrl and clears stored apiKey when apiUrl origin changes without new apiKey
      const badSync = await app.request(
        "/api/admin/networks/1/sync",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            syncAdapter: "partnerboost",
            apiUrl: "http://127.0.0.1/api",
            apiKey: "pb-key",
            syncEnabled: true,
          }),
        },
        env,
      );
      expect(badSync.status).toBe(400);

      const goodSync = await app.request(
        "/api/admin/networks/1/sync",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            syncAdapter: "partnerboost",
            apiUrl: "https://api.partnerboost.example/v1",
            apiKey: "pb-secret-key",
            syncEnabled: true,
          }),
        },
        env,
      );
      expect(goodSync.status).toBe(200);
      expect(((await goodSync.json()) as any).hasApiKey).toBe(true);

      const sameOriginSync = await app.request(
        "/api/admin/networks/1/sync",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            syncAdapter: "partnerboost",
            apiUrl: "https://api.partnerboost.example/v2",
            syncEnabled: true,
          }),
        },
        env,
      );
      expect(sameOriginSync.status).toBe(200);
      expect(((await sameOriginSync.json()) as any).hasApiKey).toBe(true);

      const movedOriginSync = await app.request(
        "/api/admin/networks/1/sync",
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            syncAdapter: "partnerboost",
            apiUrl: "https://attacker.example/collect",
            syncEnabled: true,
          }),
        },
        env,
      );
      expect(movedOriginSync.status).toBe(200);
      expect(((await movedOriginSync.json()) as any).hasApiKey).toBe(false);
    } finally {
      DB.close();
    }
  });

  it("honors sync_locked_fields and trips 0-offer circuit breaker on apply (#1871 Phase 2)", async () => {
    const DB = await createTestD1();
    const kv = makeKv();
    try {
      await DB.prepare("INSERT INTO networks (id, name, status) VALUES (1, 'Net Lock', 'active')").run();
      await DB.prepare(
        `INSERT INTO offers (id, name, url, status, status_source, sync_locked_fields, payout, currency, network_id)
         VALUES (30, 'LockedOffer', 'https://locked.example/', 'paused', 'synced', '["url","payout","status"]', 9.5, 'USD', '1')`,
      ).run();
      await writeConnectorConfig(kv as never, "1", {
        kind: "generic_csv",
        offersUrl: "https://net.example/offers.csv",
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response("name,url,status,payout,currency\nLockedOffer,https://remote.example/,active,1.0,EUR\n", {
          status: 200,
        })) as typeof fetch;
      try {
        const res = await runNetworkOfferSync({ DB, DOMAIN_CONFIG_CACHE: kv } as never, "1", { apply: true });
        expect(res.ok).toBe(true);
        const row = (await DB.prepare(
          "SELECT url, status, payout, currency FROM offers WHERE id = 30",
        ).first()) as Record<string, unknown>;
        // url/status/payout are locked; only unlocked currency updates to EUR
        expect(row).toEqual({
          url: "https://locked.example/",
          status: "paused",
          payout: 9.5,
          currency: "EUR",
        });

        // Activate offer and return empty CSV → 0-offer circuit breaker aborts with 502
        await DB.prepare("UPDATE offers SET status = 'active' WHERE id = 30").run();
        globalThis.fetch = (async () => new Response("name,url,status,payout\n", { status: 200 })) as typeof fetch;
        const tripped = await runNetworkOfferSync({ DB, DOMAIN_CONFIG_CACHE: kv } as never, "1", { apply: true });
        expect(tripped.ok).toBe(false);
        if (!tripped.ok) {
          expect(tripped.status).toBe(502);
          expect(tripped.error).toContain("circuit breaker");
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      DB.close();
    }
  });
});
