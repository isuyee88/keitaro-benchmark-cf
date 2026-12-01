import { describe, expect, it, vi, afterEach } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { DIMS, timeSeriesReportQuery } from "../lib/report";
import { conversionBucketQuery, queryConversionBuckets } from "../lib/report-metrics";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { writeConversion } from "../lib/conversions";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

const SINCE = "2026-11-01T00:00:00Z";

describe("report filters across time series", () => {
  it("marks conversion metrics unavailable when selected dimensions are not captured", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const env = { ANALYTICS_SQL: { query }, DB: {} };
    for (const endpoint of [
      "over?bucket=day&filter_country=US",
      "group?dims=browser",
      "group?dims=offerId&filter_os=iOS",
    ]) {
      const response = await adminRequest(`/api/report/${endpoint}&metrics=1&since_iso=${SINCE}`, {}, env);
      expect(response.status).toBe(200);
      expect(((await response.json()) as any).conversion_metrics_available).toBe(false);
    }
  });

  it("marks supported metrics available only when D1 is bound and requested", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const db = {
      prepare: vi
        .fn()
        .mockReturnValue({ bind: vi.fn().mockReturnValue({ all: vi.fn().mockResolvedValue({ results: [] }) }) }),
    };
    for (const [hasDb, metrics] of [
      [false, true],
      [true, false],
      [true, true],
    ]) {
      const response = await adminRequest(
        `/api/report/over?bucket=day&filter_campaignId=1&metrics=${metrics ? 1 : 0}&since_iso=${SINCE}`,
        {},
        { ANALYTICS_SQL: { query }, ...(hasDb ? { DB: db } : {}) },
      );
      expect(response.status).toBe(200);
      expect(((await response.json()) as any).conversion_metrics_available).toBe(hasDb && metrics);
    }
  });

  it("binds all selected dimensions before aggregating clicks", () => {
    const value = "x' OR 1=1 --";
    const q = timeSeriesReportQuery(SINCE, "day", undefined, { offerId: value, browser: "Safari" });
    expect(q.sql).toContain("blob2 = $f_offerId");
    expect(q.sql).toContain("blob9 = $f_browser");
    expect(q.sql).not.toContain(value);
    expect(q.params).toMatchObject({ f_offerId: value, f_browser: "Safari" });
  });

  it("filters actual D1 conversion rows before computing revenue", async () => {
    const db = await createTestD1();
    await writeConversion(db, {
      conversionId: "rf-a",
      clickId: "rf-a",
      campaignId: "a",
      offerId: "o",
      revenue: 3,
      payout: 1,
      status: "sale",
    });
    await writeConversion(db, {
      conversionId: "rf-b",
      clickId: "rf-b",
      campaignId: "b",
      offerId: "o",
      revenue: 99,
      payout: 30,
      status: "sale",
    });
    const rows = await queryConversionBuckets(db, "day", SINCE, undefined, { campaignId: "a", offerId: "o" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ conversions: 1, revenue: 3, payout: 1 });
    expect(await queryConversionBuckets(db, "day", SINCE, undefined, { country: "US" })).toEqual([]);
  });

  it("does not query unfiltered conversions for a click-only dimension", () => {
    const q = conversionBucketQuery("day", SINCE, undefined, { country: "US" });
    expect(q.sql).toContain("1 = 0");
  });

  it("passes the same campaign and offer filters to AE and D1", async () => {
    const query = vi.fn().mockResolvedValue({ data: [{ bucket: "2026-11-01 00:00:00", clicks: 2 }] });
    const all = vi.fn().mockResolvedValue({ results: [] });
    const bind = vi.fn().mockReturnValue({ all });
    const prepare = vi.fn().mockReturnValue({ bind });
    const response = await adminRequest(
      `/api/report/over?bucket=day&metrics=1&since_iso=${SINCE}&filter_campaignId=a&filter_offerId=o`,
      {},
      { ANALYTICS_SQL: { query }, DB: { prepare } },
    );
    expect(response.status).toBe(200);
    expect(query.mock.calls[0][0].params).toMatchObject({ f_campaignId: "a", f_offerId: "o" });
    expect(prepare.mock.calls[0][0]).toContain("campaign_id = ?");
    expect(prepare.mock.calls[0][0]).toContain("offer_id = ?");
    expect(bind.mock.calls[0]).toEqual([SINCE, "a", "o"]);
  });

  it("rejects oversized filters before running a query", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const response = await adminRequest(
      `/api/report/over?bucket=day&filter_country=${"x".repeat(129)}`,
      {},
      { ANALYTICS_SQL: { query } },
    );
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("isolates cache keys for values containing filter separators", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const put = vi.fn().mockResolvedValue(undefined);
    const env = { ANALYTICS_SQL: { query }, ...withEdgeCache({ get: vi.fn().mockResolvedValue(null), put }) };
    const filters = [
      new URLSearchParams({ filter_campaignId: "a&offerId=b" }),
      new URLSearchParams({ filter_campaignId: "a", filter_offerId: "b" }),
    ];
    for (const endpoint of ["over?bucket=day", "group?dims=offerId"]) {
      for (const values of filters) {
        expect((await adminRequest(`/api/report/${endpoint}&since_iso=${SINCE}&${values}`, {}, env)).status).toBe(200);
      }
    }
    expect(put.mock.calls[0][0]).not.toBe(put.mock.calls[1][0]);
    expect(put.mock.calls[2][0]).not.toBe(put.mock.calls[3][0]);
  });

  it("keeps filter cache keys within the KV key byte limit", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const put = vi.fn().mockResolvedValue(undefined);
    const env = { ANALYTICS_SQL: { query }, ...withEdgeCache({ get: vi.fn().mockResolvedValue(null), put }) };
    const params = new URLSearchParams(Object.fromEntries(DIMS.map((dim) => [`filter_${dim}`, "界".repeat(128)])));
    for (const endpoint of ["over?bucket=day", "group?dims=offerId"]) {
      expect((await adminRequest(`/api/report/${endpoint}&since_iso=${SINCE}&${params}`, {}, env)).status).toBe(200);
    }
    for (const [key] of put.mock.calls) expect(new TextEncoder().encode(key).length).toBeLessThanOrEqual(512);
  });
});

it("does not share report cache entries between production and staging datasets", async () => {
  const entries = new Map<string, unknown>();
  const kv = {
    get: async (key: string) => entries.get(key) ?? null,
    put: async (key: string, value: string) => {
      entries.set(key, JSON.parse(value));
    },
  };
  const query = vi.fn().mockResolvedValue({ data: [] });
  for (const endpoint of [
    "?campaign=1",
    "/over?bucket=day",
    "/over?dim=campaignId",
    "/over?dim=campaignId&until_iso=2026-11-02T00:00:00Z",
    "/group?dims=campaignId",
  ]) {
    for (const environment of ["production", "staging", "production"]) {
      expect(
        (
          await adminRequest(
            `/api/report${endpoint}&since_iso=${SINCE}`,
            {},
            { ENVIRONMENT: environment, ...withEdgeCache(kv), ANALYTICS_SQL: { query } },
          )
        ).status,
      ).toBe(200);
    }
  }
  expect(query).toHaveBeenCalledTimes(10);
  expect(entries.size).toBe(10);
});
