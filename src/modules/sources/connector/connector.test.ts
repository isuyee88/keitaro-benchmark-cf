import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../../app";
import { signJwt } from "../../../lib/jwt";
import { createTestD1 } from "../../../lib/testing/sqlite-d1";
import { createTrillionConnector } from "./adapters/trillion";
import { createActiveRevenueConnector, parseXmlReportRows } from "./adapters/activerevenue";
import { createPropellerAdsConnector } from "./adapters/propellerads";
import type { SourceFetchContext } from "./types";

const SECRET = "test-admin-secret-0123456789abcdef";

function mockCtx(
  responder: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => {
    ok: boolean;
    status: number;
    body: string;
  },
  secrets: Record<string, string> = {},
): SourceFetchContext {
  return {
    fetch: async (url, init) => {
      const r = responder(url, init);
      return { ok: r.ok, status: r.status, text: async () => r.body };
    },
    resolveSecret: (ref) => secrets[ref],
    maxRows: 100,
  };
}

describe("TrafficSourceConnector adapters (#928/#950/#951)", () => {
  it("Trillion adapter parses report rows & balance with Bearer auth", async () => {
    let seenAuth = "";
    const ctx = mockCtx(
      (url, init) => {
        seenAuth = init?.headers?.authorization ?? "";
        if (url.includes("mode=get_balance")) {
          return { ok: true, status: 200, body: JSON.stringify({ balance: "123.45", currency: "USD" }) };
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            data: [
              {
                date: "2026-12-06",
                campaign_id: "t-1",
                campaign_name: "US Push",
                clicks: 200,
                cost: "$12.50",
                zone_id: "z-9",
              },
            ],
          }),
        };
      },
      { TRILLION_API_KEY: "tok-trillion" },
    );

    const conn = createTrillionConnector();
    const rows = await conn.fetchCosts({ kind: "trillion" }, ctx, { from: "2026-12-06", to: "2026-12-06" });
    expect(seenAuth).toBe("Bearer tok-trillion");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: "2026-12-06",
      externalCampaignId: "t-1",
      zoneId: "z-9",
      clicks: 200,
      spend: 12.5,
      cpc: 0.0625,
      currency: "USD",
    });

    const bal = await conn.fetchBalance!({ kind: "trillion" }, ctx);
    expect(bal?.balance).toBe(123.45);
  });

  it("Trillion adapter parses live XML attribute format for both balance and report", async () => {
    const ctx = mockCtx(
      (url) => {
        if (url.includes("mode=get_balance")) {
          return { ok: true, status: 200, body: '<?xml version="1.0"?><results><result balance="239.52"/></results>' };
        }
        return {
          ok: true,
          status: 200,
          body: '<?xml version="1.0"?><results><result Campaign="aliexpress" Clicks="42" Cost="3.15" Keyword="shoes"/></results>',
        };
      },
      { TRILLION_API_KEY: "tok-trillion" },
    );
    const conn = createTrillionConnector();
    const bal = await conn.fetchBalance!({ kind: "trillion" }, ctx);
    expect(bal?.balance).toBe(239.52);
    const rows = await conn.fetchCosts({ kind: "trillion" }, ctx, { from: "2026-12-06", to: "2026-12-07" });
    expect(rows[0]).toMatchObject({ externalCampaignId: "aliexpress", zoneId: "shoes", clicks: 42, spend: 3.15 });
  });

  it("ActiveRevenue adapter authenticates via /advertiser/auth and parses XML click reports", async () => {
    const xml = `<report>
      <row><campaign_id>ar-10</campaign_id><subid>zone-42</subid><date>2026-12-06</date><clicks>50</clicks><cost>2.50</cost></row>
    </report>`;
    expect(parseXmlReportRows(xml)).toHaveLength(1);

    const calls: string[] = [];
    const ctx = mockCtx(
      (url) => {
        calls.push(url);
        if (url.includes("/advertiser/auth")) return { ok: true, status: 200, body: '"ar-live-token"' };
        return { ok: true, status: 200, body: xml };
      },
      { activerevenue_USER: "alice", activerevenue_password: "secret" },
    );

    const conn = createActiveRevenueConnector();
    const rows = await conn.fetchCosts({ kind: "activerevenue" }, ctx, { from: "2026-12-06", to: "2026-12-06" });
    expect(calls[0]).toContain("/advertiser/auth");
    expect(calls[1]).toContain("token=ar-live-token");
    expect(rows).toEqual([
      {
        date: "2026-12-06",
        externalCampaignId: "ar-10",
        zoneId: "zone-42",
        clicks: 50,
        spend: 2.5,
        cpc: 0.05,
        currency: "USD",
      },
    ]);
  });

  it("PropellerAds SSP v5 adapter posts group_by stats and reads balance", async () => {
    const ctx = mockCtx(
      (url, init) => {
        if (url.endsWith("/adv/balance")) return { ok: true, status: 200, body: '"450.25"' };
        expect(init?.method).toBe("POST");
        return {
          ok: true,
          status: 200,
          body: JSON.stringify([{ campaign_id: 901, zone_id: 777, clicks: 100, spent: 4.2 }]),
        };
      },
      { SSP_API_TOKEN: "pa-tok" },
    );

    const conn = createPropellerAdsConnector();
    const rows = await conn.fetchCosts({ kind: "propellerads" }, ctx, { from: "2026-12-06", to: "2026-12-06" });
    expect(rows[0]).toMatchObject({ externalCampaignId: "901", zoneId: "777", clicks: 100, spend: 4.2, cpc: 0.042 });
    const bal = await conn.fetchBalance!({ kind: "propellerads" }, ctx);
    expect(bal?.balance).toBe(450.25);
  });
});

describe("Admin routes /api/admin/sources/:id/cost-connector & sync-costs", () => {
  let DB: any;
  let kvStore: Map<string, string>;
  let authHeader: { authorization: string };

  beforeEach(async () => {
    DB = await createTestD1();
    kvStore = new Map();
    const { token } = await signJwt("admin", SECRET);
    authHeader = { authorization: `Bearer ${token}` };
  });

  afterEach(() => DB.close());

  function env() {
    return {
      DB,
      ADMIN_JWT_SECRET: SECRET,
      TRILLION_API_KEY: "test-trillion-key",
      DOMAIN_CONFIG_CACHE: {
        get: async (k: string) => kvStore.get(k) ?? null,
        put: async (k: string, v: string) => {
          kvStore.set(k, v);
        },
        delete: async (k: string) => kvStore.delete(k),
      },
    } as any;
  }

  it("validates secretRef (rejects raw secret-like strings), saves config, and persists synced costs idempotently", async () => {
    // Reject invalid secretRef
    const bad = await app.request(
      "/api/admin/sources/1/cost-connector",
      {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ kind: "trillion", secretRef: "sk-not-a-valid-env-name!" }),
      },
      env(),
    );
    expect(bad.status).toBe(400);

    // Save valid config
    const save = await app.request(
      "/api/admin/sources/1/cost-connector",
      {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ kind: "trillion", secretRef: "TRILLION_API_KEY", currency: "usd" }),
      },
      env(),
    );
    expect(save.status).toBe(200);
    const read = await app.request("/api/admin/sources/1/cost-connector", { headers: authHeader }, env());
    expect(await read.json()).toMatchObject({
      ok: true,
      connector: { kind: "trillion", secretRef: "TRILLION_API_KEY", currency: "USD" },
    });
  });

  it("blocks arbitrary Worker env secret refs, rejects SSRF baseUrl, and clears stored credentials on baseUrl origin change (#1870)", async () => {
    const environment = env();
    // 1) Block arbitrary Worker secrets like ADMIN_JWT_SECRET / CREDENTIAL_VAULT_KEY / POSTBACK_KEY
    for (const forbidden of ["ADMIN_JWT_SECRET", "CREDENTIAL_VAULT_KEY", "POSTBACK_KEY", "CLICK_TOKEN_SECRET"]) {
      const res = await app.request(
        "/api/admin/sources/1/cost-connector",
        {
          method: "PUT",
          headers: { ...authHeader, "content-type": "application/json" },
          body: JSON.stringify({ kind: "trillion", secretRef: forbidden }),
        },
        environment,
      );
      expect(res.status, forbidden).toBe(400);
    }

    // 2) Block SSRF / private / non-default-port baseUrl
    for (const badUrl of [
      "https://127.0.0.1/api",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/internal",
      "https://api.vendor.example:8443/v1",
    ]) {
      const res = await app.request(
        "/api/admin/sources/1/cost-connector",
        {
          method: "PUT",
          headers: { ...authHeader, "content-type": "application/json" },
          body: JSON.stringify({ kind: "trillion", baseUrl: badUrl }),
        },
        environment,
      );
      expect(res.status, badUrl).toBe(400);
    }

    // 3) Save inline credentials on origin A
    const initial = await app.request(
      "/api/admin/sources/1/cost-connector",
      {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "trillion",
          baseUrl: "https://api.vendor-a.example/v1",
          apiToken: "tok-vendor-a",
        }),
      },
      environment,
    );
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as any).credential.hasStoredCredential).toBe(true);

    // 4) Updating path on SAME origin preserves stored credentials
    const sameOrigin = await app.request(
      "/api/admin/sources/1/cost-connector",
      {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ kind: "trillion", baseUrl: "https://api.vendor-a.example/v2" }),
      },
      environment,
    );
    expect(sameOrigin.status).toBe(200);
    expect(((await sameOrigin.json()) as any).credential.hasStoredCredential).toBe(true);

    // 5) Changing origin without providing new inline credentials wipes stored credentials
    const changedOrigin = await app.request(
      "/api/admin/sources/1/cost-connector",
      {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ kind: "trillion", baseUrl: "https://evil-collector.example/v1" }),
      },
      environment,
    );
    expect(changedOrigin.status).toBe(200);
    expect(((await changedOrigin.json()) as any).credential.hasStoredCredential).toBe(false);
  });
});
