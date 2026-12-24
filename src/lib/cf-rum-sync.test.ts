import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { normalizeRumCls, normalizeRumMetricMs, syncCfRumVitals } from "./cf-rum-sync";
import type { Env } from "../types";

const HOUR = "2026-12-16T01:00:00.000Z";

function makeGraphQlResponse(groups: unknown[], errors?: Array<{ message: string }>) {
  return new Response(
    JSON.stringify({
      data: errors ? null : { viewer: { accounts: [{ rumWebVitalsEventsAdaptiveGroups: groups }] } },
      errors: errors ?? [],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("normalizeRumMetricMs & normalizeRumCls", () => {
  it("converts microseconds to rounded milliseconds and maps negative/non-finite to null", () => {
    expect(normalizeRumMetricMs(150_000)).toBe(150);
    expect(normalizeRumMetricMs(320_400)).toBe(320);
    expect(normalizeRumMetricMs(320_600)).toBe(321);
    expect(normalizeRumMetricMs(1_850_000)).toBe(1850);
    expect(normalizeRumMetricMs(900_000)).toBe(900);
    expect(normalizeRumMetricMs(0)).toBe(0);
    expect(normalizeRumMetricMs(-1)).toBeNull();
    expect(normalizeRumMetricMs(-0.5)).toBeNull();
    expect(normalizeRumMetricMs(Number.NaN)).toBeNull();
    expect(normalizeRumMetricMs(Number.POSITIVE_INFINITY)).toBeNull();
    expect(normalizeRumMetricMs(null)).toBeNull();
    expect(normalizeRumMetricMs(undefined)).toBeNull();
  });

  it("preserves non-negative finite CLS decimals and maps negative/non-finite to null", () => {
    expect(normalizeRumCls(0.085)).toBe(0.085);
    expect(normalizeRumCls(0)).toBe(0);
    expect(normalizeRumCls(-0.01)).toBeNull();
    expect(normalizeRumCls(Number.NaN)).toBeNull();
    expect(normalizeRumCls(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(normalizeRumCls(null)).toBeNull();
    expect(normalizeRumCls(undefined)).toBeNull();
  });
});

describe("syncCfRumVitals", () => {
  let db: any;

  beforeEach(async () => {
    db = await createTestD1();
  });

  it("skips gracefully when CF_RUM_SYNC_ENABLED === 'off'", async () => {
    const fetchFn = vi.fn();
    const env = {
      DB: db,
      CF_API_TOKEN: "tok",
      CF_ACCOUNT_ID: "acct",
      CF_RUM_SYNC_ENABLED: "off",
    } as unknown as Env;

    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({
      attempted: false,
      skippedReason: "disabled",
      fetchedRows: 0,
      upsertedRows: 0,
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("skips gracefully when credentials are missing", async () => {
    const fetchFn = vi.fn();
    const env = { DB: db } as unknown as Env;

    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({
      attempted: false,
      skippedReason: "missing_credentials",
      fetchedRows: 0,
      upsertedRows: 0,
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("supports CF_DOMAIN_TOKEN/CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID and optional CF_RUM_SITE_TAGS", async () => {
    const fetchFn = vi.fn(async () => makeGraphQlResponse([]));
    const env = {
      DB: db,
      CLOUDFLARE_API_TOKEN: "cf-tok-fallback",
      CLOUDFLARE_ACCOUNT_ID: "acct-fallback",
      CF_RUM_SITE_TAGS: "site-1, site-2",
    } as unknown as Env;

    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({ attempted: true, fetchedRows: 0, upsertedRows: 0 });
    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.cloudflare.com/client/v4/graphql");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer cf-tok-fallback");
    const body = JSON.parse(String(init.body));
    expect(body.variables.accountTag).toBe("acct-fallback");
    expect(body.variables.siteTags).toEqual(["site-1", "site-2"]);
    expect(body.query).toContain("siteTag_in");
  });

  it("omits siteTag_in when CF_RUM_SITE_TAGS is unset and converts us->ms + negative->null", async () => {
    const fetchFn = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 42,
          dimensions: {
            datetimeHour: "2026-12-16T01:00:00Z",
            requestHost: "unmatched.example",
            requestPath: "/landing-x",
            countryName: "us",
            deviceType: "Mobile",
            userAgentBrowser: "Chrome Mobile",
          },
          quantiles: {
            timeToFirstByteP50: 150_000,
            timeToFirstByteP75: 320_400,
            largestContentfulPaintP75: 1_850_000,
            cumulativeLayoutShiftP75: 0.085,
            interactionToNextPaintP75: -1,
            firstContentfulPaintP75: 900_000,
          },
        },
      ]),
    );
    const env = {
      DB: db,
      CF_API_TOKEN: "tok",
      CF_ACCOUNT_ID: "acct-1",
    } as unknown as Env;

    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({ attempted: true, fetchedRows: 1, upsertedRows: 1 });
    const body = JSON.parse(String((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.query).not.toContain("siteTag_in");

    const rows = db.raw.prepare("SELECT * FROM rum_vitals_hourly").all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hour_utc: HOUR,
      source_kind: "cf_rum",
      request_host: "unmatched.example",
      request_path: "/landing-x",
      campaign_id: "",
      landing_id: "",
      country: "US",
      device: "mobile",
      browser: "chrome",
      samples: 42,
      ttfb_p50_ms: 150,
      ttfb_p75_ms: 320,
      lcp_p75_ms: 1850,
      cls_p75: 0.085,
      inp_p75_ms: null,
      fcp_p75_ms: 900,
    });
  });

  it("attributes /c/:id, /c/:slug, host+path domain/landing aliases, routing_rules URLs, and keeps shared landings campaign-empty", async () => {
    db.raw.exec(`
      DELETE FROM domains;
      DELETE FROM campaigns;
      DELETE FROM landings;
      DELETE FROM flows;
      DELETE FROM campaign_flows;

      INSERT INTO domains(id, hostname, status, cf_status) VALUES
        (1, 'go.trk.example', 'active', 'attached'),
        (2, 'lp.brand.example', 'active', 'attached');

      INSERT INTO campaigns(id, name, state, domain_id, alias) VALUES
        (10, 'Camp Ten', 'active', '1', 'spring-sale'),
        (20, 'Camp Twenty', 'active', '1', 'summer-sale'),
        (30, 'Camp Thirty', 'active', '2', NULL);

      INSERT INTO landings(id, campaign_id, name, type, state, domain_id, alias, url, routing_rules) VALUES
        (101, '10', 'Camp10 Primary LP', 'local', 'active', '1', 'offer-a', NULL, NULL),
        (102, NULL, 'Shared LP', 'local', 'active', '1', 'shared-lp', NULL, NULL),
        (103, '30', 'External Variant LP', 'redirect', 'active', NULL, NULL, 'https://ext.example/v-main', '[{"id":"r1","name":"US","enabled":true,"filters":"","variants":[{"id":"v1","name":"A","weight":100,"type":"redirect","url":"https://ext.example/v-test"}]}]');

      INSERT INTO flows(id, campaign_id, name, landing_id, is_default, state) VALUES
        (201, '10', 'Default Flow 10', '101', 1, 'active'),
        (202, '20', 'Shared Flow A', '102', 0, 'active'),
        (203, '30', 'Shared Flow B', '102', 0, 'active');

      INSERT INTO campaign_flows(campaign_id, flow_id, is_default, state) VALUES
        ('10', '201', 1, 'active'),
        ('20', '202', 0, 'active'),
        ('30', '203', 0, 'active');
    `);

    const fetchFn = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 10,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "go.trk.example",
            requestPath: "/c/10",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: { timeToFirstByteP75: 200_000, largestContentfulPaintP75: 1_200_000 },
        },
        {
          count: 8,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "go.trk.example",
            requestPath: "/c/spring-sale",
            countryName: "GB",
            deviceType: "desktop",
            userAgentBrowser: "Safari",
          },
          quantiles: { timeToFirstByteP75: 250_000 },
        },
        {
          count: 15,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "go.trk.example",
            requestPath: "/offer-a",
            countryName: "US",
            deviceType: "mobile",
            userAgentBrowser: "Safari",
          },
          quantiles: { largestContentfulPaintP75: 1_500_000 },
        },
        {
          count: 12,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "go.trk.example",
            requestPath: "/shared-lp",
            countryName: "DE",
            deviceType: "desktop",
            userAgentBrowser: "Firefox",
          },
          quantiles: { largestContentfulPaintP75: 1_700_000 },
        },
        {
          count: 7,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "ext.example",
            requestPath: "/v-test",
            countryName: "CA",
            deviceType: "tablet",
            userAgentBrowser: "Edge",
          },
          quantiles: { largestContentfulPaintP75: 1_900_000 },
        },
        {
          count: 5,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "unknown.example",
            requestPath: "/nope",
            countryName: "FR",
            deviceType: "desktop",
            userAgentBrowser: "Opera",
          },
          quantiles: { largestContentfulPaintP75: 2_100_000 },
        },
      ]),
    );

    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({ attempted: true, fetchedRows: 6, upsertedRows: 6 });

    const rows = db.raw
      .prepare(
        "SELECT request_host, request_path, campaign_id, landing_id FROM rum_vitals_hourly ORDER BY request_path",
      )
      .all();

    expect(rows).toEqual([
      { request_host: "go.trk.example", request_path: "/c/10", campaign_id: "10", landing_id: "101" },
      { request_host: "go.trk.example", request_path: "/c/spring-sale", campaign_id: "10", landing_id: "101" },
      { request_host: "unknown.example", request_path: "/nope", campaign_id: "", landing_id: "" },
      { request_host: "go.trk.example", request_path: "/offer-a", campaign_id: "10", landing_id: "101" },
      { request_host: "go.trk.example", request_path: "/shared-lp", campaign_id: "", landing_id: "102" },
      { request_host: "ext.example", request_path: "/v-test", campaign_id: "30", landing_id: "103" },
    ]);
  });

  it("performs idempotent upsert on re-sync for the same hour without creating duplicate rows", async () => {
    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const firstFetch = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 20,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/c/99",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: {
            timeToFirstByteP50: 100_000,
            timeToFirstByteP75: 200_000,
            largestContentfulPaintP75: 1_400_000,
            cumulativeLayoutShiftP75: 0.05,
            interactionToNextPaintP75: 90_000,
            firstContentfulPaintP75: 700_000,
          },
        },
      ]),
    );
    await syncCfRumVitals(env, [HOUR], { fetchFn: firstFetch });

    // Re-sync same hour with updated late-arriving samples/metrics and newly added campaign
    db.raw.exec("INSERT INTO campaigns(id, name, state) VALUES (99, 'Late Camp', 'active')");
    const secondFetch = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 35,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/c/99",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: {
            timeToFirstByteP50: 120_000,
            timeToFirstByteP75: 240_000,
            largestContentfulPaintP75: 1_600_000,
            cumulativeLayoutShiftP75: -1,
            interactionToNextPaintP75: 110_000,
            firstContentfulPaintP75: 800_000,
          },
        },
      ]),
    );
    const secondRes = await syncCfRumVitals(env, [HOUR], { fetchFn: secondFetch });
    expect(secondRes).toEqual({ attempted: true, fetchedRows: 1, upsertedRows: 1 });

    const rows = db.raw.prepare("SELECT * FROM rum_vitals_hourly").all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hour_utc: HOUR,
      campaign_id: "99",
      samples: 35,
      ttfb_p50_ms: 120,
      ttfb_p75_ms: 240,
      lcp_p75_ms: 1600,
      cls_p75: null,
      inp_p75_ms: 110,
      fcp_p75_ms: 800,
    });
  });

  it("merges rows collapsing to the same normalized primary key using sample-weighted average", async () => {
    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const fetchFn = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 100,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/lp-1",
            countryName: "US",
            deviceType: "mobile",
            userAgentBrowser: "Chrome",
          },
          quantiles: { largestContentfulPaintP75: 1_000_000, cumulativeLayoutShiftP75: 0.1 },
        },
        {
          count: 300,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/lp-1",
            countryName: "US",
            deviceType: "mobile",
            userAgentBrowser: "Chrome Mobile",
          },
          quantiles: { largestContentfulPaintP75: 3_000_000, cumulativeLayoutShiftP75: 0.2 },
        },
      ]),
    );

    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({ attempted: true, fetchedRows: 2, upsertedRows: 1 });

    const rows = db.raw.prepare("SELECT * FROM rum_vitals_hourly").all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      browser: "chrome",
      samples: 400,
      lcp_p75_ms: 2500,
      cls_p75: 0.175,
    });
  });

  it("attributes /lp/site/:id, /lp/:alias, and domain root / paths", async () => {
    db.raw.exec(`
      DELETE FROM domains;
      DELETE FROM campaigns;
      DELETE FROM landings;
      INSERT INTO domains(id, hostname, campaign_id, status, cf_status) VALUES
        (1, 'root.trk.example', '55', 'active', 'attached');
      INSERT INTO campaigns(id, name, state) VALUES
        (55, 'Root Camp', 'active');
      INSERT INTO landings(id, campaign_id, name, type, state, alias) VALUES
        (77, '55', 'Site LP', 'local', 'active', 'global-promo');
    `);
    const fetchFn = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 4,
          dimensions: { datetimeHour: HOUR, requestHost: "any.example", requestPath: "/lp/site/77/index.html" },
          quantiles: { largestContentfulPaintP75: 1_100_000 },
        },
        {
          count: 6,
          dimensions: { datetimeHour: HOUR, requestHost: "any.example", requestPath: "/lp/global-promo" },
          quantiles: { largestContentfulPaintP75: 1_200_000 },
        },
        {
          count: 9,
          dimensions: { datetimeHour: HOUR, requestHost: "root.trk.example", requestPath: "/" },
          quantiles: { timeToFirstByteP75: 180_000 },
        },
      ]),
    );
    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({ attempted: true, fetchedRows: 3, upsertedRows: 3 });

    const rows = db.raw
      .prepare("SELECT request_path, campaign_id, landing_id FROM rum_vitals_hourly ORDER BY request_path")
      .all();
    expect(rows).toEqual([
      { request_path: "/", campaign_id: "55", landing_id: "77" },
      { request_path: "/lp/global-promo", campaign_id: "55", landing_id: "77" },
      { request_path: "/lp/site/77/index.html", campaign_id: "55", landing_id: "77" },
    ]);
  });

  it("splits time window in half when GraphQL hits the 10000 row limit and throws on GraphQL errors", async () => {
    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const fullPage = Array.from({ length: 10_000 }, (_, i) => ({
      count: 1,
      dimensions: {
        datetimeHour: HOUR,
        requestHost: "bulk.example",
        requestPath: `/p/${i}`,
      },
      quantiles: { timeToFirstByteP75: 100_000 },
    }));
    const splitFetch = vi
      .fn()
      .mockResolvedValueOnce(makeGraphQlResponse(fullPage))
      .mockResolvedValueOnce(
        makeGraphQlResponse([
          {
            count: 3,
            dimensions: { datetimeHour: HOUR, requestHost: "bulk.example", requestPath: "/half-1" },
            quantiles: { timeToFirstByteP75: 200_000 },
          },
        ]),
      )
      .mockResolvedValueOnce(
        makeGraphQlResponse([
          {
            count: 5,
            dimensions: { datetimeHour: HOUR, requestHost: "bulk.example", requestPath: "/half-2" },
            quantiles: { timeToFirstByteP75: 400_000 },
          },
        ]),
      );

    const splitRes = await syncCfRumVitals(env, [HOUR], { fetchFn: splitFetch });
    expect(splitFetch).toHaveBeenCalledTimes(3);
    expect(splitRes).toEqual({ attempted: true, fetchedRows: 2, upsertedRows: 2 });

    const errorFetch = vi.fn(async () => makeGraphQlResponse([], [{ message: "unauthorized" }]));
    await expect(syncCfRumVitals(env, [HOUR], { fetchFn: errorFetch })).rejects.toThrow(/unauthorized/);
  });

  it("propagates transient D1 attribution errors and preserves existing non-empty attribution on upsert", async () => {
    db.raw.exec(`
      INSERT INTO campaigns(id, name, state) VALUES (88, 'Preserved Camp', 'active');
      INSERT INTO landings(id, campaign_id, name, type, state) VALUES (188, '88', 'Preserved LP', 'local', 'active');
      INSERT INTO flows(id, campaign_id, name, landing_id, is_default, state) VALUES (288, '88', 'Default Flow', '188', 1, 'active');
      INSERT INTO campaign_flows(campaign_id, flow_id, is_default, state) VALUES ('88', '288', 1, 'active');
    `);

    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const initialFetch = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 10,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/c/88",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: { timeToFirstByteP75: 200_000 },
        },
      ]),
    );
    await syncCfRumVitals(env, [HOUR], { fetchFn: initialFetch });

    // Simulate a transient D1 failure during attribution loading: must reject rather than wiping attribution to ''
    const failingDb = {
      prepare: (sql: string) => {
        if (sql.includes("FROM campaigns")) {
          return {
            bind: () => ({
              all: async () => {
                throw new Error("D1 transient unavailable");
              },
            }),
            all: async () => {
              throw new Error("D1 transient unavailable");
            },
          };
        }
        return db.prepare(sql);
      },
      batch: db.batch.bind(db),
    };
    await expect(
      syncCfRumVitals({ DB: failingDb, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env, [HOUR], {
        fetchFn: initialFetch,
      }),
    ).rejects.toThrow(/D1 transient unavailable/);

    // Even if the campaign is later archived so excluded.campaign_id becomes '', existing attribution is preserved
    db.raw.exec("UPDATE campaigns SET archived_at = '2026-12-16T02:00:00Z' WHERE id = 88");
    const lateFetch = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 25,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/c/88",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: { timeToFirstByteP75: 250_000 },
        },
      ]),
    );
    await syncCfRumVitals(env, [HOUR], { fetchFn: lateFetch });

    const rows = db.raw.prepare("SELECT campaign_id, landing_id, samples, ttfb_p75_ms FROM rum_vitals_hourly").all();
    expect(rows).toEqual([{ campaign_id: "88", landing_id: "188", samples: 25, ttfb_p75_ms: 250 }]);
  });

  it("prefers active campaign for domain+alias collision and ignores archived landings in active flows/pools", async () => {
    db.raw.exec(`
      INSERT INTO domains(id, hostname) VALUES (1, 'trk.example');
      INSERT INTO campaigns(id, name, alias, domain_id, state) VALUES
        (10, 'Inactive Camp', 'promo', 1, 'inactive'),
        (11, 'Active Camp', 'promo', 1, 'active'),
        (20, 'Flow Camp', 'flow-camp', 1, 'active');
      INSERT INTO landings(id, campaign_id, name, type, state) VALUES
        (201, '20', 'Archived LP', 'local', 'active');
      INSERT INTO flows(id, campaign_id, name, landing_id, is_default, state) VALUES
        (301, '20', 'Flow With Archived LP', '201', 1, 'active');
      INSERT INTO campaign_flows(campaign_id, flow_id, is_default, state) VALUES ('20', '301', 1, 'active');
      INSERT INTO flow_landing_pool(flow_id, landing_id) VALUES ('301', '201');
      UPDATE landings SET archived_at = '2026-12-15T00:00:00Z' WHERE id = 201;
    `);

    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const fetchFn = vi.fn(async () =>
      makeGraphQlResponse([
        {
          count: 15,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/c/promo",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: { timeToFirstByteP75: 150_000 },
        },
        {
          count: 20,
          dimensions: {
            datetimeHour: HOUR,
            requestHost: "trk.example",
            requestPath: "/c/flow-camp",
            countryName: "US",
            deviceType: "desktop",
            userAgentBrowser: "Chrome",
          },
          quantiles: { timeToFirstByteP75: 180_000 },
        },
      ]),
    );

    const res = await syncCfRumVitals(env, [HOUR], { fetchFn });
    expect(res).toEqual({ attempted: true, fetchedRows: 2, upsertedRows: 2 });

    const rows = db.raw
      .prepare("SELECT request_path, campaign_id, landing_id FROM rum_vitals_hourly ORDER BY request_path")
      .all();
    expect(rows).toEqual([
      { request_path: "/c/flow-camp", campaign_id: "20", landing_id: "" },
      { request_path: "/c/promo", campaign_id: "11", landing_id: "" },
    ]);
  });

  it("queries one UTC hour per GraphQL window and prunes stale cf_rum rows on clean re-sync (#1746 C1-5)", async () => {
    const HOUR_2 = "2026-12-16T02:00:00.000Z";
    const env = { DB: db, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct" } as unknown as Env;
    const multiHourFetch = vi
      .fn()
      .mockResolvedValueOnce(
        makeGraphQlResponse([
          {
            count: 10,
            dimensions: { datetimeHour: HOUR, requestHost: "h.example", requestPath: "/keep" },
            quantiles: { timeToFirstByteP75: 150_000 },
          },
          {
            count: 5,
            dimensions: { datetimeHour: HOUR, requestHost: "h.example", requestPath: "/stale" },
            quantiles: { timeToFirstByteP75: 250_000 },
          },
        ]),
      )
      .mockResolvedValueOnce(
        makeGraphQlResponse([
          {
            count: 8,
            dimensions: { datetimeHour: HOUR_2, requestHost: "h.example", requestPath: "/h2" },
            quantiles: { timeToFirstByteP75: 180_000 },
          },
        ]),
      );

    const first = await syncCfRumVitals(env, [HOUR, HOUR_2], { fetchFn: multiHourFetch });
    expect(multiHourFetch).toHaveBeenCalledTimes(2);
    expect(first).toEqual({ attempted: true, fetchedRows: 3, upsertedRows: 3 });

    // Re-sync HOUR without /stale: /stale should be pruned while HOUR_2 stays untouched
    const resyncFetch = vi.fn().mockResolvedValueOnce(
      makeGraphQlResponse([
        {
          count: 12,
          dimensions: { datetimeHour: HOUR, requestHost: "h.example", requestPath: "/keep" },
          quantiles: { timeToFirstByteP75: 140_000 },
        },
      ]),
    );
    await syncCfRumVitals(env, [HOUR], { fetchFn: resyncFetch });
    const remaining = db.raw
      .prepare("SELECT hour_utc, request_path, samples FROM rum_vitals_hourly ORDER BY hour_utc, request_path")
      .all();
    expect(remaining).toEqual([
      { hour_utc: HOUR, request_path: "/keep", samples: 12 },
      { hour_utc: HOUR_2, request_path: "/h2", samples: 8 },
    ]);
  });
});
