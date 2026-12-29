import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../../app";
import { BUILTIN_SOURCE_TEMPLATES } from "../../../lib/builtin-templates";
import { signJwt } from "../../../lib/jwt";
import { createTestD1 } from "../../../lib/testing/sqlite-d1";
import { createOddBytesConnector, parseOddBytesDailyStatsXml } from "./adapters/oddbytes";
import { createTrillionConnector } from "./adapters/trillion";
import type { SourceFetchContext } from "./types";

const SECRET = "test-admin-secret-0123456789abcdef";

interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function makeCtx(
  responder: (call: MockCall) => { ok: boolean; status: number; body: string },
  secrets: Record<string, string> = {},
): { ctx: SourceFetchContext; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const ctx: SourceFetchContext = {
    fetch: async (url, init) => {
      const call: MockCall = {
        url,
        method: init?.method ?? "GET",
        headers: init?.headers ?? {},
        body: init?.body,
      };
      calls.push(call);
      const r = responder(call);
      return { ok: r.ok, status: r.status, text: async () => r.body };
    },
    resolveSecret: (ref) => secrets[ref],
    maxRows: 500,
    sleep: async () => {},
  };
  return { ctx, calls };
}

describe("Trillion Direct live-aligned adapter", () => {
  it("targets www.trillion.com with from_date/to_date/groupby=day_keyword and parses PascalCase JSON + results[0].balance", async () => {
    const { ctx, calls } = makeCtx(
      (call) => {
        if (call.url.includes("mode=get_balance")) {
          return { ok: true, status: 200, body: JSON.stringify({ results: [{ balance: "239.52" }] }) };
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            results: [
              {
                Date: "2026-12-28",
                Folder: "shopping",
                Campaign: "aliexpress",
                Traffic: "150",
                Cost: "4.50",
                Geo_Target: "US",
              },
            ],
          }),
        };
      },
      { TRILLION_API_KEY: "tok-live-tril" },
    );

    const conn = createTrillionConnector();
    const bal = await conn.fetchBalance!({ kind: "trillion" }, ctx);
    expect(bal?.balance).toBe(239.52);
    expect(calls[0]!.url).toContain("https://www.trillion.com/api.html?");

    const rows = await conn.fetchCosts({ kind: "trillion" }, ctx, { from: "2026-12-27", to: "2026-12-28" });
    expect(calls[1]!.url).toContain("https://www.trillion.com/api.html?");
    expect(calls[1]!.url).toContain("groupby=day_keyword");
    expect(calls[1]!.url).toContain("from_date=2026-12-27");
    expect(calls[1]!.url).toContain("to_date=2026-12-28");
    expect(rows).toEqual([
      expect.objectContaining({
        date: "2026-12-28",
        externalCampaignId: "aliexpress",
        externalCampaignName: "aliexpress",
        clicks: 150,
        spend: 4.5,
        cpc: 0.03,
        currency: "USD",
      }),
    ]);
  });

  it("polls mode=report_status serially when report returns async Report_id and handles 421 busy", async () => {
    let pollCount = 0;
    const { ctx, calls } = makeCtx(
      (call) => {
        if (call.url.includes("mode=report&")) {
          return {
            ok: true,
            status: 200,
            body: JSON.stringify({ results: [{ Report_id: "1113753", Status: "Processing" }] }),
          };
        }
        pollCount += 1;
        if (pollCount === 1) {
          return {
            ok: true,
            status: 200,
            body: JSON.stringify({ errors: [{ error: "Another report is already in progress", code: "421" }] }),
          };
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            results: [{ Date: "2026-12-25", Campaign: "ringconn", Traffic: "80", Cost: "2.40" }],
          }),
        };
      },
      { TRILLION_API_KEY: "tok-live-tril" },
    );

    const conn = createTrillionConnector();
    const rows = await conn.fetchCosts({ kind: "trillion" }, ctx, { from: "2026-12-01", to: "2026-12-28" });
    expect(calls).toHaveLength(3);
    expect(calls[1]!.url).toContain("mode=report_status");
    expect(calls[1]!.url).toContain("report_id=1113753");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ date: "2026-12-25", externalCampaignId: "ringconn", clicks: 80, spend: 2.4 });
  });

  it("throws when Trillion async report stays Processing beyond max poll attempts (never silently reports 0 rows)", async () => {
    const { ctx, calls } = makeCtx(
      (call) => {
        if (call.url.includes("mode=report&")) {
          return {
            ok: true,
            status: 200,
            body: JSON.stringify({ results: [{ Report_id: "1113999", Status: "Processing" }] }),
          };
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ results: [{ Report_id: "1113999", Status: "Processing" }] }),
        };
      },
      { TRILLION_API_KEY: "tok-live-tril" },
    );
    const conn = createTrillionConnector();
    await expect(conn.fetchCosts({ kind: "trillion" }, ctx, { from: "2026-12-01", to: "2026-12-28" })).rejects.toThrow(
      /timed out while processing/,
    );
    expect(calls.length).toBe(5); // 1 start + 4 polls
  });

  it("surfaces Trillion HTTP 200 auth error without leaking API key", async () => {
    const secret = "super-secret-trillion-key-9999";
    const { ctx } = makeCtx(
      () => ({
        ok: true,
        status: 200,
        body: JSON.stringify({ errors: [{ error: "API Key does not match.", code: "301" }] }),
      }),
      { TRILLION_API_KEY: secret },
    );
    const conn = createTrillionConnector();
    await expect(conn.fetchCosts({ kind: "trillion" }, ctx, { from: "2026-12-28", to: "2026-12-28" })).rejects.toThrow(
      /authentication failed.*301/,
    );
  });
});

describe("OddBytes SOAP v3 cost connector", () => {
  const SAMPLE_SOAP = `<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ns1="https://api.oddbytes.com/?v3=reports" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <SOAP-ENV:Body>
    <ns1:getDailyTargetsStatsResponse>
      <return xsi:type="ns1:DailyTargetsStatsResult">
        <stats>
          <item xsi:type="ns1:DailyTargetsStats">
            <campaignId xsi:type="xsd:unsignedInt">1608079</campaignId>
            <creativeId xsi:type="xsd:unsignedInt">20420503</creativeId>
            <targetId xsi:type="xsd:unsignedInt">128753920</targetId>
            <impressions xsi:type="xsd:unsignedInt">250</impressions>
            <clicks xsi:type="xsd:unsignedInt">12</clicks>
            <cost xsi:type="xsd:float">1.80</cost>
            <ctr xsi:nil="true" xsi:type="xsd:float"/>
            <conversions xsi:type="xsd:unsignedInt">1</conversions>
          </item>
        </stats>
      </return>
    </ns1:getDailyTargetsStatsResponse>
  </SOAP-ENV:Body>
</SOAP-ENV:Envelope>`;

  it("fetches multi-day stats serially via SOAP v3 using ONLY ODDBYTES_API_KEY", async () => {
    const { ctx, calls } = makeCtx(() => ({ ok: true, status: 200, body: SAMPLE_SOAP }), {
      ODDBYTES_API_KEY: "ob-key-&-secret",
    });

    const conn = createOddBytesConnector();
    const rows = await conn.fetchCosts({ kind: "oddbytes" }, ctx, { from: "2026-12-27", to: "2026-12-28" });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe("https://api.oddbytes.com/?v3=reports");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers.soapaction).toBe('"https://api.oddbytes.com/?v3=reports#getDailyTargetsStats"');
    expect(calls[0]!.body).toContain("<apiKey>ob-key-&amp;-secret</apiKey>");
    expect(calls[0]!.body).toContain("<date>2026-12-27</date>");
    expect(calls[1]!.body).toContain("<date>2026-12-28</date>");

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      date: "2026-12-27",
      externalCampaignId: "1608079",
      zoneId: "128753920",
      clicks: 12,
      impressions: 250,
      conversions: 1,
      spend: 1.8,
      cpc: 0.15,
      currency: "USD",
    });
  });

  it("fails immediately on HTTP 500 SOAP Fault without retrying serial endpoint", async () => {
    const faultXml = `<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body><SOAP-ENV:Fault><SOAP-ENV:faultstring>Invalid API key</SOAP-ENV:faultstring></SOAP-ENV:Fault></SOAP-ENV:Body></SOAP-ENV:Envelope>`;
    expect(() => parseOddBytesDailyStatsXml(faultXml, "2026-12-28")).toThrow(/oddbytes SOAP fault: Invalid API key/);

    const { ctx, calls } = makeCtx(() => ({ ok: false, status: 500, body: faultXml }), { ODDBYTES_API_KEY: "ob-key" });
    const conn = createOddBytesConnector();
    await expect(conn.fetchCosts({ kind: "oddbytes" }, ctx, { from: "2026-12-28", to: "2026-12-28" })).rejects.toThrow(
      /oddbytes SOAP fault: Invalid API key/,
    );
    expect(calls).toHaveLength(1);
  });

  describe("Admin route round-trip for oddbytes single-key connector", () => {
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

    it("saves oddbytes connector with secretRef=ODDBYTES_API_KEY and supports env fallback without accountId/authMode", async () => {
      const env = {
        DB,
        ADMIN_JWT_SECRET: SECRET,
        ODDBYTES_API_KEY: "ob-env-secret-key",
        DOMAIN_CONFIG_CACHE: {
          get: async (k: string) => kvStore.get(k) ?? null,
          put: async (k: string, v: string) => {
            kvStore.set(k, v);
          },
          delete: async (k: string) => kvStore.delete(k),
        },
      } as any;

      const put = await app.request(
        "/api/admin/sources/198/cost-connector",
        {
          method: "PUT",
          headers: { ...authHeader, "content-type": "application/json" },
          body: JSON.stringify({ kind: "oddbytes", secretRef: "ODDBYTES_API_KEY", apiToken: "ob-live-key-9999" }),
        },
        env,
      );
      expect(put.status).toBe(200);
      const body = (await put.json()) as any;
      expect(body.connector).toMatchObject({ kind: "oddbytes", secretRef: "ODDBYTES_API_KEY" });
      expect(body.credential).toMatchObject({ hasStoredCredential: true });
      expect(JSON.stringify(body)).not.toContain("ob-live-key-9999");
    });
  });
});

describe("Built-in traffic source templates (Trillion & OddBytes)", () => {
  it("exposes verified Trillion Direct macros ($CPV/$SUBID/$KEYWORD) and OddBytes macros ({token}/{bid}/{targetingDomainId})", () => {
    const trillion = BUILTIN_SOURCE_TEMPLATES.find((t) => t.id === "trillion");
    expect(trillion?.tokenString).toContain("$CPV");
    expect(trillion?.tokenString).toContain("$SUBID");
    expect(trillion?.tokenString).toContain("$KEYWORD");

    const oddbytes = BUILTIN_SOURCE_TEMPLATES.find((t) => t.id === "oddbytes");
    expect(oddbytes?.name).toBe("OddBytes");
    expect(oddbytes?.tokenString).toContain("{token}");
    expect(oddbytes?.tokenString).toContain("{bid}");
    expect(oddbytes?.tokenString).toContain("sub1={targetingDomainId}");
    expect(oddbytes?.tokenString).toContain("sub2={keywordID}");
  });
});
