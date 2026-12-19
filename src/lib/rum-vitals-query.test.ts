import { beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { loadRumVitalsByBucket, loadRumVitalsGrouped, loadRumVitalsSummary } from "./rum-vitals-query";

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

describe("rum-vitals-query", () => {
  let db: any;

  beforeEach(async () => {
    db = await createTestD1();
  });

  describe("loadRumVitalsSummary", () => {
    it("computes samples-weighted averages across rows while ignoring NULL-metric rows", async () => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          campaignId: "10",
          landingId: "101",
          country: "US",
          samples: 100,
          ttfbP50: 100,
          ttfbP75: 200,
          lcpP75: 1200,
          clsP75: 0.05,
          inpP75: 120,
          fcpP75: 800,
        },
        {
          hourUtc: "2026-12-16T02:00:00.000Z",
          campaignId: "10",
          landingId: "101",
          country: "GB",
          samples: 300,
          ttfbP50: 200,
          ttfbP75: 600,
          lcpP75: 2000,
          clsP75: 0.1234,
          inpP75: null, // must NOT dilute inpP75 denominator
          fcpP75: 1000,
        },
        {
          // Outside [since, until) upper bound
          hourUtc: "2026-12-16T03:00:00.000Z",
          campaignId: "10",
          landingId: "101",
          samples: 500,
          ttfbP75: 9999,
          lcpP75: 9999,
        },
      ]);

      const summary = await loadRumVitalsSummary(db, {
        since: "2026-12-16T01:00:00Z",
        until: "2026-12-16T03:00:00Z",
        campaignId: "10",
      });

      expect(summary).toEqual({
        ttfbP50: 175,
        ttfbP75: 500, // (100*200 + 300*600) / 400 = 500
        lcpP75: 1800, // (100*1200 + 300*2000) / 400 = 1800
        clsP75: 0.105, // (100*0.05 + 300*0.1234) / 400 = 0.10505 -> 0.105
        inpP75: 120, // only 100 samples had non-null INP
        fcpP75: 950,
        rumSamples: 400,
      });
    });

    it("returns {} for empty tables, zero-sample rows, and all-NULL metric rows (never NaN or 0)", async () => {
      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          until: "2026-12-16T05:00:00.000Z",
        }),
      ).toEqual({});

      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          campaignId: "zero",
          samples: 0,
          ttfbP50: 100,
          ttfbP75: 250,
          lcpP75: 1500,
          clsP75: 0.1,
          inpP75: 100,
          fcpP75: 700,
        },
        {
          hourUtc: "2026-12-16T02:00:00.000Z",
          campaignId: "all-null",
          samples: 150,
          ttfbP50: null,
          ttfbP75: null,
          lcpP75: null,
          clsP75: null,
          inpP75: null,
          fcpP75: null,
        },
      ]);

      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          campaignId: "zero",
        }),
      ).toEqual({});

      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          campaignId: "all-null",
        }),
      ).toEqual({});
    });

    it("preserves valid 0 metric values when denominator > 0", async () => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          landingId: "101",
          samples: 50,
          clsP75: 0,
          ttfbP75: 0,
        },
      ]);

      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          landingId: "101",
        }),
      ).toEqual({
        ttfbP75: 0,
        clsP75: 0,
        rumSamples: 50,
      });
    });

    it("filters by sourceKind and prefers lp_beacon over cf_rum in auto mode", async () => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "cf_rum",
          campaignId: "10",
          samples: 100,
          lcpP75: 2000,
        },
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "lp_beacon",
          campaignId: "10",
          samples: 80,
          lcpP75: 1400,
        },
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "cf_rum",
          requestPath: "/c/20",
          campaignId: "20",
          samples: 60,
          lcpP75: 1900,
        },
      ]);

      // Default is cf_rum in Phase 1
      expect(await loadRumVitalsSummary(db, { since: "2026-12-16T00:00:00.000Z", campaignId: "10" })).toEqual({
        lcpP75: 2000,
        rumSamples: 100,
      });

      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          campaignId: "10",
          sourceKind: "lp_beacon",
        }),
      ).toEqual({ lcpP75: 1400, rumSamples: 80 });

      // auto prefers lp_beacon when present
      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          campaignId: "10",
          sourceKind: "auto",
        }),
      ).toEqual({ lcpP75: 1400, rumSamples: 80 });

      // auto falls back cleanly to cf_rum when lp_beacon absent
      expect(
        await loadRumVitalsSummary(db, {
          since: "2026-12-16T00:00:00.000Z",
          campaignId: "20",
          sourceKind: "auto",
        }),
      ).toEqual({ lcpP75: 1900, rumSamples: 60 });
    });
  });

  describe("loadRumVitalsByBucket", () => {
    beforeEach(() => {
      // 2026-12-13 is Sunday (weekday 7), 2026-12-14 is Monday (weekday 1), 2026-12-16 is Wednesday (weekday 3)
      seedRumRows(db, [
        {
          hourUtc: "2026-11-30T23:00:00.000Z", // Monday; in Asia/Shanghai (+08:00) -> 2026-12-01 07:00:00
          campaignId: "10",
          country: "US",
          samples: 50,
          ttfbP75: 300,
          lcpP75: 1500,
        },
        {
          hourUtc: "2026-12-13T10:00:00.000Z", // Sunday -> weekday "7", week "2026-12-13 00:00:00"
          campaignId: "10",
          country: "US",
          samples: 100,
          ttfbP75: 200,
          lcpP75: 1200,
        },
        {
          hourUtc: "2026-12-14T10:00:00.000Z", // Monday -> weekday "1", week "2026-12-13 00:00:00"
          campaignId: "10",
          country: "US",
          samples: 100,
          ttfbP75: 400,
          lcpP75: 1800,
        },
        {
          hourUtc: "2026-12-16T01:00:00.000Z", // Wednesday -> weekday "3"
          campaignId: "10",
          country: "GB",
          samples: 200,
          ttfbP75: 500,
          lcpP75: 2100,
        },
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          campaignId: "10",
          country: "US",
          samples: 200,
          ttfbP75: 300,
          lcpP75: 1700,
        },
      ]);
    });

    it("groups accurately by hour matching report.ts bucket key format", async () => {
      const map = await loadRumVitalsByBucket(db, {
        since: "2026-12-13T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "hour",
      });

      expect([...map.keys()]).toEqual(["2026-12-13 10:00:00", "2026-12-14 10:00:00", "2026-12-16 01:00:00"]);
      expect(map.get("2026-12-16 01:00:00")).toEqual({
        ttfbP75: 400,
        lcpP75: 1900,
        rumSamples: 400,
      });
    });

    it("groups accurately by day and respects filters", async () => {
      const map = await loadRumVitalsByBucket(db, {
        since: "2026-12-13T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "day",
        filters: { country: "US" },
      });

      expect([...map.keys()]).toEqual(["2026-12-13 00:00:00", "2026-12-14 00:00:00", "2026-12-16 00:00:00"]);
      expect(map.get("2026-12-16 00:00:00")).toEqual({
        ttfbP75: 300,
        lcpP75: 1700,
        rumSamples: 200,
      });
    });

    it("groups accurately by weekday (1=Mon .. 7=Sun)", async () => {
      const map = await loadRumVitalsByBucket(db, {
        since: "2026-12-13T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "weekday",
      });

      expect(map.get("7")).toEqual({ ttfbP75: 200, lcpP75: 1200, rumSamples: 100 });
      expect(map.get("1")).toEqual({ ttfbP75: 400, lcpP75: 1800, rumSamples: 100 });
      expect(map.get("3")).toEqual({ ttfbP75: 400, lcpP75: 1900, rumSamples: 400 });
    });

    it("groups accurately by month, week, and year and supports reportTimezone", async () => {
      const monthUtc = await loadRumVitalsByBucket(db, {
        since: "2026-11-01T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "month",
      });
      expect([...monthUtc.keys()]).toEqual(["2026-11-01 00:00:00", "2026-12-01 00:00:00"]);

      const monthShanghai = await loadRumVitalsByBucket(db, {
        since: "2026-11-01T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "month",
        reportTimezone: "Asia/Shanghai",
      });
      // 2026-11-30T23:00Z + 8h = 2026-12-01 07:00
      expect([...monthShanghai.keys()]).toEqual(["2026-12-01 00:00:00"]);

      const weekMap = await loadRumVitalsByBucket(db, {
        since: "2026-12-13T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "week",
      });
      expect([...weekMap.keys()]).toEqual(["2026-12-13 00:00:00"]);
      expect(weekMap.get("2026-12-13 00:00:00")?.rumSamples).toBe(600);

      const yearMap = await loadRumVitalsByBucket(db, {
        since: "2026-11-01T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "year",
      });
      expect([...yearMap.keys()]).toEqual(["2026"]);
    });

    it("falls back per bucket when sourceKind is auto", async () => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "lp_beacon",
          campaignId: "10",
          samples: 50,
          ttfbP75: 111,
          lcpP75: 999,
        },
      ]);

      const map = await loadRumVitalsByBucket(db, {
        since: "2026-12-13T00:00:00.000Z",
        until: "2026-12-17T00:00:00.000Z",
        bucket: "day",
        sourceKind: "auto",
      });

      expect(map.get("2026-12-13 00:00:00")).toEqual({ ttfbP75: 200, lcpP75: 1200, rumSamples: 100 });
      expect(map.get("2026-12-16 00:00:00")).toEqual({ ttfbP75: 111, lcpP75: 999, rumSamples: 50 });
    });
  });

  describe("loadRumVitalsGrouped", () => {
    beforeEach(() => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          requestHost: "lp.alpha.example",
          requestPath: "/offer-a",
          campaignId: "10",
          landingId: "101",
          country: "US",
          device: "mobile",
          browser: "chrome",
          samples: 100,
          ttfbP75: 200,
          lcpP75: 1200,
          clsP75: 0.04,
          inpP75: 110,
          fcpP75: 700,
        },
        {
          hourUtc: "2026-12-16T02:00:00.000Z",
          requestHost: "lp.alpha.example",
          requestPath: "/offer-a",
          campaignId: "10",
          landingId: "101",
          country: "US",
          device: "desktop",
          browser: "safari",
          samples: 300,
          ttfbP75: 600,
          lcpP75: 2000,
          clsP75: 0.08,
          inpP75: 190,
          fcpP75: 900,
        },
        {
          hourUtc: "2026-12-16T02:00:00.000Z",
          requestHost: "lp.beta.example",
          requestPath: "/offer-b",
          campaignId: "20",
          landingId: "202",
          country: "DE",
          device: "mobile",
          browser: "firefox",
          samples: 50,
          ttfbP75: 350,
          lcpP75: 1600,
          clsP75: 0.12,
          inpP75: 150,
          fcpP75: 850,
        },
      ]);
    });

    it("groups by campaignId, landingId, country, device, browser, rumHost, rumPath", async () => {
      const byHostPath = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["rumHost", "rumPath"],
      });
      expect(byHostPath).toEqual([
        {
          key: { rumHost: "lp.alpha.example", rumPath: "/offer-a" },
          metrics: {
            ttfbP75: 500,
            lcpP75: 1800,
            clsP75: 0.07,
            inpP75: 170,
            fcpP75: 850,
            rumSamples: 400,
          },
        },
        {
          key: { rumHost: "lp.beta.example", rumPath: "/offer-b" },
          metrics: {
            ttfbP75: 350,
            lcpP75: 1600,
            clsP75: 0.12,
            inpP75: 150,
            fcpP75: 850,
            rumSamples: 50,
          },
        },
      ]);

      const byDims = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["campaignId", "landingId", "country", "device", "browser"],
      });
      expect(byDims).toHaveLength(3);
      expect(byDims[0].key).toEqual({
        campaignId: "10",
        landingId: "101",
        country: "US",
        device: "desktop",
        browser: "safari",
      });
    });

    it("applies exact and operator filters (eq/neq/in/not_in) and returns [] for unsupported dims/filters", async () => {
      const mobileOnly = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["campaignId"],
        filters: { device: "mobile", country: "in:US,GB" },
      });
      expect(mobileOnly).toEqual([
        {
          key: { campaignId: "10" },
          metrics: { ttfbP75: 200, lcpP75: 1200, clsP75: 0.04, inpP75: 110, fcpP75: 700, rumSamples: 100 },
        },
      ]);

      const excludeBeta = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["rumHost"],
        filters: { rumHost: "neq:lp.beta.example" },
      });
      expect(excludeBeta.map((r) => r.key.rumHost)).toEqual(["lp.alpha.example"]);

      // Unsupported AE-only dimension -> []
      expect(
        await loadRumVitalsGrouped(db, {
          since: "2026-12-16T00:00:00.000Z",
          until: "2026-12-16T05:00:00.000Z",
          dimensions: ["offerId"],
        }),
      ).toEqual([]);

      // Unsupported AE-only filter -> [] (never leak unfiltered RUM rows)
      expect(
        await loadRumVitalsGrouped(db, {
          since: "2026-12-16T00:00:00.000Z",
          until: "2026-12-16T05:00:00.000Z",
          dimensions: ["campaignId"],
          filters: { offerId: "99" },
        }),
      ).toEqual([]);
    });

    it("supports time dimensions combined with entity dimensions", async () => {
      const grouped = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["hour", "country"],
      });
      expect(grouped.map((g) => g.key)).toEqual([
        { hour: "2026-12-16 02:00:00", country: "US" },
        { hour: "2026-12-16 01:00:00", country: "US" },
        { hour: "2026-12-16 02:00:00", country: "DE" },
      ]);
    });

    it("prefers lp_beacon per group in auto mode and supports limit/offset pagination", async () => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "lp_beacon",
          requestHost: "lp.alpha.example",
          requestPath: "/offer-a",
          campaignId: "10",
          landingId: "101",
          country: "US",
          device: "mobile",
          browser: "chrome",
          samples: 25,
          ttfbP75: 120,
          lcpP75: 950,
        },
      ]);

      const autoGrouped = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["campaignId"],
        sourceKind: "auto",
      });
      expect(autoGrouped).toEqual([
        {
          key: { campaignId: "20" },
          metrics: { ttfbP75: 350, lcpP75: 1600, clsP75: 0.12, inpP75: 150, fcpP75: 850, rumSamples: 50 },
        },
        {
          key: { campaignId: "10" },
          metrics: { ttfbP75: 120, lcpP75: 950, rumSamples: 25 },
        },
      ]);

      const paged = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["campaignId"],
        sourceKind: "auto",
        limit: 1,
        offset: 1,
      });
      expect(paged).toEqual([
        {
          key: { campaignId: "10" },
          metrics: { ttfbP75: 120, lcpP75: 950, rumSamples: 25 },
        },
      ]);
    });

    it("excludes zero-sample and all-NULL groups before LIMIT", async () => {
      seedRumRows(db, [
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "cf_rum",
          requestHost: "null.example",
          campaignId: "null-group",
          samples: 500,
          ttfbP50: null,
          ttfbP75: null,
          lcpP75: null,
          clsP75: null,
          inpP75: null,
          fcpP75: null,
        },
        {
          hourUtc: "2026-12-16T01:00:00.000Z",
          sourceKind: "cf_rum",
          requestHost: "zero.example",
          campaignId: "zero-group",
          samples: 0,
          ttfbP75: 100,
        },
      ]);

      const page = await loadRumVitalsGrouped(db, {
        since: "2026-12-16T00:00:00.000Z",
        until: "2026-12-16T05:00:00.000Z",
        dimensions: ["campaignId"],
        limit: 1,
        offset: 0,
      });
      expect(page).toHaveLength(1);
      expect(page[0].key.campaignId).toBe("10");
    });
  });
});
