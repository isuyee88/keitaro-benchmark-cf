import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mergeWorkbenchRum } from "../lib/report-object";
import { dimensionRange } from "../lib/stats-range";
import { adminRequest } from "../lib/testing/admin-request";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { startOfReportDay } from "../lib/time";

vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));

interface RumSeedRow {
  hourUtc: string;
  requestHost?: string;
  requestPath?: string;
  campaignId?: string;
  landingId?: string;
  country?: string;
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
    ) VALUES (?, 'cf_rum', ?, ?, ?, ?, ?, 'desktop', 'chrome', ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    stmt.run(
      r.hourUtc,
      r.requestHost ?? "lp.example.com",
      r.requestPath ?? "/",
      r.campaignId ?? "",
      r.landingId ?? "",
      r.country ?? "US",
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

describe("Dashboard & Entity Stats RUM integration", () => {
  let db: any;

  beforeEach(async () => {
    db = await createTestD1();
  });

  afterEach(resetEdgeCache);

  it("GET /api/dashboard/bootstrap includes RUM vitals and ttbAvg in summary and series", async () => {
    seedRumRows(db, [
      {
        hourUtc: "2026-11-01T00:00:00.000Z",
        campaignId: "22",
        samples: 100,
        ttfbP50: 90,
        ttfbP75: 180,
        lcpP75: 1200,
        clsP75: 0.04,
        inpP75: 95,
        fcpP75: 750,
      },
      {
        hourUtc: "2026-11-01T01:00:00.000Z",
        campaignId: "22",
        samples: 300,
        ttfbP50: 130,
        ttfbP75: 260,
        lcpP75: 1600,
        clsP75: 0.08,
        inpP75: 135,
        fcpP75: 950,
      },
      {
        hourUtc: "2026-11-01T00:00:00.000Z",
        campaignId: "99",
        requestPath: "/other",
        samples: 500,
        ttfbP75: 900,
        lcpP75: 4200,
      },
    ]);

    const query = vi.fn().mockImplementation(async (stmt: { query: string }) => {
      if (stmt.query.includes("GROUP BY bucket")) {
        return {
          data: [
            { bucket: "2026-11-01 00:00:00", clicks: 10, uniques: 8, cost: 2, ttbAvg: 18.6 },
            { bucket: "2026-11-01 01:00:00", clicks: 20, uniques: 15, cost: 4, ttbAvg: 24.2 },
          ],
        };
      }
      if (stmt.query.includes("AS clicks")) {
        return { data: [{ clicks: 30, uniques: 23, cost: 6, ttbAvg: 22.4 }] };
      }
      return { data: [] };
    });

    const params = new URLSearchParams({
      since_iso: "2026-11-01T00:00:00.000Z",
      until_iso: "2026-11-01T02:00:00.000Z",
      campaign_id: "22",
      bucket: "hour",
      dims: "",
      include_summary: "1",
      include_recent: "0",
    });

    const res = await adminRequest(
      `/api/dashboard/bootstrap?${params.toString()}`,
      {},
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache({}) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.summary.ok).toBe(true);
    expect(body.summary.data).toMatchObject({
      clicks: 30,
      ttbAvg: 22,
      ttfbP50: 120,
      ttfbP75: 240,
      lcpP75: 1500,
      clsP75: 0.07,
      inpP75: 125,
      fcpP75: 900,
      rumSamples: 400,
    });

    expect(body.series.ok).toBe(true);
    expect(body.series.data.rows).toHaveLength(2);
    expect(body.series.data.rows[0]).toMatchObject({
      bucket: "2026-11-01 00:00:00",
      clicks: 10,
      ttbAvg: 19,
      ttfbP75: 180,
      lcpP75: 1200,
      clsP75: 0.04,
      inpP75: 95,
      fcpP75: 750,
      rumSamples: 100,
    });
    expect(body.series.data.rows[1]).toMatchObject({
      bucket: "2026-11-01 01:00:00",
      clicks: 20,
      ttbAvg: 24,
      ttfbP75: 260,
      lcpP75: 1600,
      clsP75: 0.08,
      inpP75: 135,
      fcpP75: 950,
      rumSamples: 300,
    });
  });

  it("GET /api/stats/summary merges weighted RUM vitals and ttbAvg", async () => {
    seedRumRows(db, [
      {
        hourUtc: "2026-11-01T00:00:00.000Z",
        campaignId: "7",
        samples: 50,
        ttfbP75: 160,
        lcpP75: 1100,
        clsP75: 0.03,
        inpP75: 80,
        fcpP75: 620,
      },
    ]);
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: 12, uniques: 10, cost: 3, ttbAvg: 14.8 }] });
    const res = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00.000Z&until_iso=2026-11-01T02:00:00.000Z&campaign_id=7",
      {},
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache({}) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      ok: true,
      clicks: 12,
      ttbAvg: 15,
      ttfbP75: 160,
      lcpP75: 1100,
      clsP75: 0.03,
      inpP75: 80,
      fcpP75: 620,
      rumSamples: 50,
    });
  });

  it("dimensionRange (stats-range.ts) merges RUM vitals for campaigns and landings and skips gracefully without DB", async () => {
    const nowMs = Date.parse("2026-11-04T06:00:00.000Z");
    const dayStart = startOfReportDay(nowMs, "Asia/Shanghai");
    const fromHist = new Date(Date.parse(dayStart) - 2 * 3600_000).toISOString();
    const toHist = new Date(Date.parse(dayStart) - 3600_000).toISOString();

    await db
      .prepare(
        `INSERT INTO click_stats_hourly
         (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at)
         VALUES (?, 'camp-1', 'offer-1', '', 'lp-1', '', '', 'US', 'desktop', 'windows', 'chrome', 15, 10, ?)`,
      )
      .bind(fromHist, fromHist)
      .run();

    seedRumRows(db, [
      {
        hourUtc: fromHist,
        campaignId: "camp-1",
        landingId: "lp-1",
        samples: 60,
        ttfbP75: 140,
        lcpP75: 1050,
        clsP75: 0.05,
        inpP75: 90,
        fcpP75: 700,
      },
    ]);

    const campOut = await dimensionRange(
      { DB: db, ANALYTICS_SQL: { query: vi.fn() } as any },
      "campaignId",
      fromHist,
      toHist,
      nowMs,
    );
    expect(campOut.rows).toEqual([
      {
        value: "camp-1",
        clicks: 15,
        uniques: 10,
        ttfbP75: 140,
        lcpP75: 1050,
        clsP75: 0.05,
        inpP75: 90,
        fcpP75: 700,
        rumSamples: 60,
      },
    ]);

    const lpOut = await dimensionRange(
      { DB: db, ANALYTICS_SQL: { query: vi.fn() } as any },
      "landingId",
      fromHist,
      toHist,
      nowMs,
    );
    expect(lpOut.rows).toEqual([
      {
        value: "lp-1",
        clicks: 15,
        uniques: 10,
        ttfbP75: 140,
        lcpP75: 1050,
        clsP75: 0.05,
        inpP75: 90,
        fcpP75: 700,
        rumSamples: 60,
      },
    ]);

    // Today (AE only) with DB absent skips RUM lookup gracefully
    const aeOnly = await dimensionRange(
      {
        DB: undefined as any,
        ANALYTICS_SQL: {
          query: vi.fn().mockResolvedValue({ data: [{ index1: "camp-1", clicks: 3, uniques: 2 }] }),
        } as any,
      },
      "campaignId",
      "2026-11-04T00:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      nowMs,
    );
    expect(aeOnly.rows).toEqual([{ value: "camp-1", clicks: 3, uniques: 2 }]);
  });

  it("GET /api/report/over with entity_scope=campaigns|landings merges RUM vitals", async () => {
    db.raw.exec("INSERT INTO campaigns (id, name, state) VALUES (10, 'Camp 10', 'active')");
    db.raw.exec("INSERT INTO landings (id, name, html) VALUES (20, 'LP 20', '<p>ok</p>')");
    seedRumRows(db, [
      {
        hourUtc: "2026-11-01T00:00:00.000Z",
        campaignId: "10",
        landingId: "20",
        samples: 80,
        ttfbP75: 155,
        lcpP75: 1230,
        clsP75: 0.06,
        inpP75: 105,
        fcpP75: 780,
      },
    ]);

    const query = vi.fn().mockImplementation(async (stmt: { query: string }) => {
      if (stmt.query.includes("blob4")) {
        return { data: [{ blob4: "20", clicks: 25, uniques: 20, cost: 0, ttbAvg: 10 }] };
      }
      return { data: [{ index1: "10", clicks: 40, uniques: 30, cost: 5, ttbAvg: 12 }] };
    });

    const campRes = await adminRequest(
      "/api/report/over?dim=campaignId&entity_scope=campaigns&metrics=1&since_iso=2026-11-01T00:00:00.000Z&until_iso=2026-11-01T02:00:00.000Z",
      {},
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache({}) },
    );
    expect(campRes.status).toBe(200);
    const campBody = (await campRes.json()) as any;
    expect(campBody.rows).toHaveLength(1);
    expect(campBody.rows[0]).toMatchObject({
      campaignId: "10",
      clicks: 40,
      ttbAvg: 12,
      ttfbP75: 155,
      lcpP75: 1230,
      clsP75: 0.06,
      inpP75: 105,
      fcpP75: 780,
      rumSamples: 80,
    });

    const lpRes = await adminRequest(
      "/api/report/over?dim=landingId&entity_scope=landings&metrics=1&since_iso=2026-11-01T00:00:00.000Z&until_iso=2026-11-01T02:00:00.000Z",
      {},
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache({}) },
    );
    expect(lpRes.status).toBe(200);
    const lpBody = (await lpRes.json()) as any;
    expect(lpBody.rows).toHaveLength(1);
    expect(lpBody.rows[0]).toMatchObject({
      landingId: "20",
      clicks: 25,
      ttbAvg: 10,
      ttfbP75: 155,
      lcpP75: 1230,
      clsP75: 0.06,
      inpP75: 105,
      fcpP75: 780,
      rumSamples: 80,
    });
  });

  it("dimensionRange merges RUM vitals for country, device, and browser", async () => {
    const nowMs = Date.parse("2026-11-04T06:00:00.000Z");
    const dayStart = startOfReportDay(nowMs, "Asia/Shanghai");
    const fromHist = new Date(Date.parse(dayStart) - 2 * 3600_000).toISOString();
    const toHist = new Date(Date.parse(dayStart) - 3600_000).toISOString();

    await db
      .prepare(
        `INSERT INTO click_stats_hourly
         (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at)
         VALUES (?, 'camp-1', 'offer-1', '', 'lp-1', '', '', 'US', 'desktop', 'windows', 'chrome', 15, 10, ?)`,
      )
      .bind(fromHist, fromHist)
      .run();

    seedRumRows(db, [
      {
        hourUtc: fromHist,
        country: "US",
        samples: 45,
        ttfbP75: 135,
        lcpP75: 1020,
      },
    ]);

    for (const [dim, val] of [
      ["country", "US"],
      ["device", "desktop"],
      ["browser", "chrome"],
    ] as const) {
      const out = await dimensionRange(
        { DB: db, ANALYTICS_SQL: { query: vi.fn() } as any },
        dim,
        fromHist,
        toHist,
        nowMs,
      );
      expect(out.rows).toEqual([
        {
          value: val,
          clicks: 15,
          uniques: 10,
          ttfbP75: 135,
          lcpP75: 1020,
          rumSamples: 45,
        },
      ]);
    }
  });

  it("mergeWorkbenchRum aggregates colliding legacy and canonical IDs via samples-weighted average", () => {
    const members = new Map<string, string>([
      ["10", "10"],
      ["legacy-camp-10", "10"],
    ]);
    const merged = mergeWorkbenchRum(
      [
        {
          key: { campaignId: "10" },
          metrics: { ttfbP75: 100, lcpP75: 1000, clsP75: 0.02, rumSamples: 100 },
        },
        {
          key: { campaignId: "legacy-camp-10" },
          metrics: { ttfbP75: 300, lcpP75: 1400, clsP75: 0.06, inpP75: 90, rumSamples: 300 },
        },
      ],
      "campaignId",
      members,
    );
    expect(merged).toEqual([
      {
        key: { campaignId: "10" },
        metrics: {
          ttfbP75: 250,
          lcpP75: 1300,
          clsP75: 0.05,
          inpP75: 90,
          rumSamples: 400,
        },
      },
    ]);
  });
});
