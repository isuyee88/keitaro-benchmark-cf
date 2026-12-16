import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
import { createTestD1 } from "../lib/testing/sqlite-d1";

vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));

interface RumSeedRow {
  hourUtc: string;
  sourceKind?: "cf_rum" | "lp_beacon";
  requestHost?: string;
  requestPath?: string;
  campaignId?: string;
  landingId?: string;
  country?: string;
  device?: string;
  browser?: string;
  samples: number;
  ttfbP50?: number | null;
  ttfbP75?: number | null;
  lcpP75?: number | null;
  clsP75?: number | null;
  inpP75?: number | null;
  fcpP75?: number | null;
}

function seedRumRows(db: any, rows: RumSeedRow[]) {
  const stmt = db.raw.prepare(`
    INSERT INTO rum_vitals_hourly (
      hour_utc, source_kind, request_host, request_path, campaign_id, landing_id,
      country, device, browser, samples,
      ttfb_p50_ms, ttfb_p75_ms, lcp_p75_ms, cls_p75, inp_p75_ms, fcp_p75_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    stmt.run(
      r.hourUtc,
      r.sourceKind ?? "cf_rum",
      r.requestHost ?? "lp.example.com",
      r.requestPath ?? "/",
      r.campaignId ?? "",
      r.landingId ?? "",
      r.country ?? "US",
      r.device ?? "desktop",
      r.browser ?? "chrome",
      r.samples,
      r.ttfbP50 ?? null,
      r.ttfbP75 ?? null,
      r.lcpP75 ?? null,
      r.clsP75 ?? null,
      r.inpP75 ?? null,
      r.fcpP75 ?? null,
    );
  }
}

describe("report RUM integration (/over & /group)", () => {
  let db: any;

  beforeEach(async () => {
    db = await createTestD1();
  });

  afterEach(resetEdgeCache);

  it("/over?bucket=day performs >90d full outer join using requestedSince", async () => {
    const now = Date.now();
    const oldDay = new Date(now - 120 * 86_400_000);
    oldDay.setUTCHours(10, 0, 0, 0);
    const recentDay = new Date(now - 2 * 86_400_000);
    recentDay.setUTCHours(10, 0, 0, 0);
    const sinceIso = new Date(now - 130 * 86_400_000).toISOString();

    const oldBucket = `${oldDay.toISOString().slice(0, 10)} 00:00:00`;
    const recentBucket = `${recentDay.toISOString().slice(0, 10)} 00:00:00`;

    seedRumRows(db, [
      {
        hourUtc: oldDay.toISOString(),
        samples: 50,
        ttfbP50: 80,
        ttfbP75: 150,
        lcpP75: 1100,
        clsP75: 0.04,
        inpP75: 90,
        fcpP75: 700,
      },
      {
        hourUtc: recentDay.toISOString(),
        samples: 100,
        ttfbP50: 100,
        ttfbP75: 200,
        lcpP75: 1400,
        clsP75: 0.08,
        inpP75: 110,
        fcpP75: 850,
      },
    ]);

    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ bucket: recentBucket, clicks: "25", uniques: "20", cost: "5" }],
    });
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db, ...withEdgeCache({}) };

    const res = await adminRequest(
      `/api/report/over?bucket=day&since_iso=${encodeURIComponent(sinceIso)}&metrics=1`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.coverage.truncated).toBe(true);
    expect(body.rows).toHaveLength(2);

    const oldRow = body.rows.find((r: any) => r.bucket === oldBucket);
    const recentRow = body.rows.find((r: any) => r.bucket === recentBucket);
    expect(oldRow).toMatchObject({
      bucket: oldBucket,
      clicks: 0,
      uniques: 0,
      cost: 0,
      conversions: 0,
      ttfbP50: 80,
      ttfbP75: 150,
      lcpP75: 1100,
      clsP75: 0.04,
      inpP75: 90,
      fcpP75: 700,
      rumSamples: 50,
    });
    expect(recentRow).toMatchObject({
      bucket: recentBucket,
      clicks: 25,
      uniques: 20,
      cost: 5,
      ttfbP50: 100,
      ttfbP75: 200,
      lcpP75: 1400,
      rumSamples: 100,
    });
  });

  it("/over?dim=country&metrics=1 merges RUM vitals and retains RUM-only dimension rows", async () => {
    const sinceIso = "2026-12-01T00:00:00.000Z";
    seedRumRows(db, [
      { hourUtc: "2026-12-10T01:00:00.000Z", country: "US", samples: 40, ttfbP75: 120, lcpP75: 950 },
      { hourUtc: "2026-12-10T01:00:00.000Z", country: "JP", samples: 15, ttfbP75: 180, lcpP75: 1300 },
    ]);

    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ blob6: "US", clicks: "12", uniques: "10", cost: "2" }],
    });
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db, ...withEdgeCache({}) };

    const res = await adminRequest(
      `/api/report/over?dim=country&since_iso=${encodeURIComponent(sinceIso)}&metrics=1`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const us = body.rows.find((r: any) => r.country === "US");
    const jp = body.rows.find((r: any) => r.country === "JP");

    expect(us).toMatchObject({ country: "US", clicks: 12, ttfbP75: 120, lcpP75: 950, rumSamples: 40 });
    expect(jp).toMatchObject({ country: "JP", clicks: 0, ttfbP75: 180, lcpP75: 1300, rumSamples: 15 });
  });

  it("/group in rumHost/rumPath mode queries loadRumVitalsGrouped directly without calling CLICK_AE", async () => {
    const sinceIso = "2026-12-01T00:00:00.000Z";
    seedRumRows(db, [
      {
        hourUtc: "2026-12-10T01:00:00.000Z",
        requestHost: "lp1.example.com",
        requestPath: "/a",
        campaignId: "camp-1",
        samples: 80,
        ttfbP50: 70,
        ttfbP75: 130,
        lcpP75: 1050,
        clsP75: 0.02,
        inpP75: 85,
        fcpP75: 650,
      },
      {
        hourUtc: "2026-12-10T02:00:00.000Z",
        requestHost: "lp2.example.com",
        requestPath: "/b",
        campaignId: "camp-2",
        samples: 20,
        ttfbP75: 210,
        lcpP75: 1600,
      },
    ]);

    const mockQuery = vi.fn();
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db, ...withEdgeCache({}) };

    const res = await adminRequest(
      `/api/report/group?dims=rumHost,rumPath&since_iso=${encodeURIComponent(sinceIso)}&metrics=1&limit=1&offset=0`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    expect(mockQuery).not.toHaveBeenCalled();

    const body: any = await res.json();
    expect(body.conversion_metrics_available).toBe(false);
    expect(body.has_more).toBe(true);
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      values: ["lp1.example.com", "/a"],
      clicks: 0,
      uniques: 0,
      cost: 0,
      bots: 0,
      conversions: 0,
      sales: 0,
      leads: 0,
      rejected: 0,
      revenue: 0,
      payout: 0,
      profit: 0,
      cr: 0,
      epc: 0,
      roi: 0,
      cpc: 0,
      ttfbP50: 70,
      ttfbP75: 130,
      lcpP75: 1050,
      clsP75: 0.02,
      inpP75: 85,
      fcpP75: 650,
      rumSamples: 80,
    });

    // filter_rumHost with shared dimension + time dimension also uses RUM-only mode
    const filteredRes = await adminRequest(
      `/api/report/group?dims=campaignId,day&filter_rumHost=lp2.example.com&since_iso=${encodeURIComponent(sinceIso)}`,
      {},
      env,
    );
    expect(filteredRes.status).toBe(200);
    expect(mockQuery).not.toHaveBeenCalled();
    const filteredBody: any = await filteredRes.json();
    expect(filteredBody.rows).toHaveLength(1);
    expect(filteredBody.rows[0]).toMatchObject({
      values: ["camp-2", "2026-12-10 00:00:00"],
      ttfbP75: 210,
      lcpP75: 1600,
      rumSamples: 20,
    });
  });

  it("/group returns 400 when rumHost/rumPath is combined with AE-only dimensions or filters", async () => {
    const sinceIso = "2026-12-01T00:00:00.000Z";
    const env = { ANALYTICS_SQL: { query: vi.fn() }, DB: db, ...withEdgeCache({}) };

    const badDim = await adminRequest(
      `/api/report/group?dims=rumHost,offerId&since_iso=${encodeURIComponent(sinceIso)}`,
      {},
      env,
    );
    expect(badDim.status).toBe(400);

    const badSubId = await adminRequest(
      `/api/report/group?dims=rumPath,subId&since_iso=${encodeURIComponent(sinceIso)}`,
      {},
      env,
    );
    expect(badSubId.status).toBe(400);

    const badFilter = await adminRequest(
      `/api/report/group?dims=rumHost&filter_sourceId=src-1&since_iso=${encodeURIComponent(sinceIso)}`,
      {},
      env,
    );
    expect(badFilter.status).toBe(400);
  });

  it("/group in standard mode merges loadRumVitalsGrouped onto shared dimensions", async () => {
    const sinceIso = "2026-12-01T00:00:00.000Z";
    seedRumRows(db, [
      { hourUtc: "2026-12-10T01:00:00.000Z", country: "US", device: "desktop", samples: 60, ttfbP75: 115, lcpP75: 980 },
      { hourUtc: "2026-12-10T01:00:00.000Z", country: "DE", device: "mobile", samples: 25, ttfbP75: 160, lcpP75: 1250 },
    ]);

    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ blob6: "US", blob7: "desktop", clicks: "30", uniques: "22", cost: "3", bots: "1" }],
    });
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db, ...withEdgeCache({}) };

    const res = await adminRequest(
      `/api/report/group?dims=country,device&since_iso=${encodeURIComponent(sinceIso)}&metrics=1`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const usRow = body.rows.find((r: any) => r.values[0] === "US" && r.values[1] === "desktop");
    const deRow = body.rows.find((r: any) => r.values[0] === "DE" && r.values[1] === "mobile");

    expect(usRow).toMatchObject({
      values: ["US", "desktop"],
      clicks: 30,
      ttfbP75: 115,
      lcpP75: 980,
      rumSamples: 60,
    });
    expect(deRow).toMatchObject({
      values: ["DE", "mobile"],
      clicks: 0,
      uniques: 0,
      cost: 0,
      bots: 0,
      conversions: 0,
      sales: 0,
      leads: 0,
      rejected: 0,
      revenue: 0,
      payout: 0,
      profit: 0,
      cr: 0,
      epc: 0,
      roi: 0,
      cpc: 0,
      ttfbP75: 160,
      lcpP75: 1250,
      rumSamples: 25,
    });
  });

  it("/over?bucket=day&dim=country&metrics=1 merges ttbAvg and >90d RUM vitals", async () => {
    const now = Date.now();
    const oldMs = now - 120 * 86_400_000;
    const recentMs = now - 2 * 86_400_000;
    const oldDate = new Date(oldMs).toISOString();
    const recentDate = new Date(recentMs).toISOString();
    const sinceIso = new Date(oldMs - 86_400_000).toISOString();
    const oldBucket = `${new Date(oldMs + 8 * 3600_000).toISOString().slice(0, 10)} 00:00:00`;
    const recentBucket = `${new Date(recentMs + 8 * 3600_000).toISOString().slice(0, 10)} 00:00:00`;

    seedRumRows(db, [
      { hourUtc: oldDate, country: "US", samples: 40, ttfbP75: 190, lcpP75: 1450 },
      { hourUtc: recentDate, country: "US", samples: 60, ttfbP75: 110, lcpP75: 920 },
    ]);

    const mockQuery = vi.fn().mockImplementation(async (stmt: { query: string }) => {
      if (stmt.query.includes("ORDER BY clicks DESC")) {
        return { data: [{ blob6: "US", clicks: "25" }] };
      }
      return {
        data: [{ blob6: "US", bucket: recentBucket, clicks: "25", uniques: "20", cost: "4", ttbAvg: 17.6 }],
      };
    });

    const res = await adminRequest(
      `/api/report/over?bucket=day&dim=country&since_iso=${encodeURIComponent(sinceIso)}&metrics=1`,
      {},
      { ANALYTICS_SQL: { query: mockQuery }, DB: db, ...withEdgeCache({}) },
    );
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.rows).toHaveLength(2);
    expect(body.rows[0]).toMatchObject({
      dimValue: "US",
      bucket: oldBucket,
      clicks: 0,
      ttfbP75: 190,
      lcpP75: 1450,
      rumSamples: 40,
    });
    expect(body.rows[1]).toMatchObject({
      dimValue: "US",
      bucket: recentBucket,
      clicks: 25,
      ttbAvg: 18,
      ttfbP75: 110,
      lcpP75: 920,
      rumSamples: 60,
    });
  });

  it("/over rejects rumHost/rumPath filters in both time-series and dimension-series modes with 400", async () => {
    const sinceIso = "2026-12-01T00:00:00.000Z";
    const env = { ANALYTICS_SQL: { query: vi.fn() }, DB: db, ...withEdgeCache({}) };

    const tsRes = await adminRequest(
      `/api/report/over?bucket=day&since_iso=${encodeURIComponent(sinceIso)}&filter_rumHost=lp1.example.com`,
      {},
      env,
    );
    expect(tsRes.status).toBe(400);

    const dimRes = await adminRequest(
      `/api/report/over?bucket=day&dim=country&since_iso=${encodeURIComponent(sinceIso)}&filter_rumPath=/a`,
      {},
      env,
    );
    expect(dimRes.status).toBe(400);
  });
});
