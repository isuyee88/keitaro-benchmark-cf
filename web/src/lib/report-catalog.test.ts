import { describe, expect, it, vi } from "vitest";
import { DEFAULT_REPORT_METRIC_KEYS, metricTotalValue, REPORT_METRICS, reportMetricByKey } from "./report-catalog";
import { fetchRangeReport, GROUPING_DIMS, groupingDimLabel, type GroupedRow } from "./report";
import { displayReportMetric, isRumOnlyQuery } from "../../../shared/report-capabilities";

const ROW: GroupedRow = {
  values: ["a"],
  clicks: 100,
  uniques: 80,
  cost: 10,
  bots: 5,
  sales: 2,
  leads: 3,
  rejected: 1,
  cpc: 0.1,
  offers: 0,
  conversions: 4,
  revenue: 60,
  payout: 20,
  profit: 50,
  cr: 0.04,
  epc: 0.6,
  roi: 5,
};

describe("#492/#494 report metric catalog (single source)", () => {
  it("exposes at least 30 metrics with unique keys and explicit scope labels", () => {
    expect(REPORT_METRICS.length).toBeGreaterThanOrEqual(30);
    const keys = new Set(REPORT_METRICS.map((m) => m.key));
    expect(keys.size).toBe(REPORT_METRICS.length);
    for (const metric of REPORT_METRICS) {
      expect(["clicks", "campaign", "confirmed"]).toContain(metric.scope);
      expect(metric.label.length).toBeGreaterThan(0);
    }
  });

  it("derives ratio metrics from server row fields (0 for zero denominators)", () => {
    const byKey = (key: string) => reportMetricByKey(key)!;
    expect(byKey("cpc").compute(ROW)).toBeCloseTo(0.1);
    expect(byKey("cr").compute(ROW)).toBeCloseTo(0.04);
    expect(byKey("roi").compute(ROW)).toBeCloseTo(5);
    expect(byKey("botShare").compute(ROW)).toBeCloseTo(0.05);
    expect(byKey("crSales").compute(ROW)).toBeCloseTo(0.02);
    expect(byKey("cpa").compute(ROW)).toBeCloseTo(2.5);
    expect(byKey("rpc").compute(ROW)).toBeCloseTo(15);
    expect(byKey("profitPerSale").compute(ROW)).toBeCloseTo(25);
    expect(byKey("clicksPerConversion").compute(ROW)).toBeCloseTo(25);
    const zeroRow = { ...ROW, conversions: 0, sales: 0, clicks: 0 };
    expect(byKey("cpa").compute(zeroRow)).toBe(0);
    expect(byKey("cr").compute(zeroRow)).toBe(0);
  });

  it("computes totals by sum and recomputes ratios from aggregated numerators/denominators", () => {
    const second = { ...ROW, clicks: 300, conversions: 6, revenue: 140, profit: 110, cost: 30 };
    const rows = [ROW, second];
    expect(metricTotalValue(reportMetricByKey("clicks")!, rows)).toBe(400);
    expect(metricTotalValue(reportMetricByKey("revenue")!, rows)).toBe(200);
    // Σ revenue / Σ clicks
    expect(metricTotalValue(reportMetricByKey("epc")!, rows)).toBeCloseTo(200 / 400);
    // Σ profit / Σ cost
    expect(metricTotalValue(reportMetricByKey("roi")!, rows)).toBeCloseTo((50 + 110) / (10 + 30));
    expect(metricTotalValue(reportMetricByKey("cr")!, rows)).toBeCloseTo((4 + 6) / 400);
    expect(metricTotalValue(reportMetricByKey("clicks")!, [])).toBeNull();
  });

  it("keeps defaults clicks/uniques/conversions/roi", () => {
    expect(DEFAULT_REPORT_METRIC_KEYS).toEqual(["clicks", "uniques", "conversions", "roi"]);
  });

  it("registers all 6 RUM metrics with none totals for P75 quantiles and sum for rumSamples", () => {
    const rumKeys = ["ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"] as const;
    const rumRow: GroupedRow = {
      ...ROW,
      ttfbP75: 500,
      lcpP75: 1900,
      clsP75: 0.085,
      inpP75: 120,
      fcpP75: 1100,
      rumSamples: 40,
    };
    for (const key of rumKeys) {
      const metric = reportMetricByKey(key);
      expect(metric, `missing catalog metric ${key}`).toBeDefined();
      if (key === "rumSamples") {
        expect(metricTotalValue(metric!, [rumRow, { ...rumRow, rumSamples: 60 }])).toBe(100);
      } else {
        expect(metricTotalValue(metric!, [rumRow, rumRow])).toBeNull();
      }
    }
    expect(reportMetricByKey("clsP75")!.kind).toBe("decimal3");
  });

  it("exposes rumHost/rumPath in GROUPING_DIMS and gates non-RUM metrics in rumOnly mode", () => {
    expect(GROUPING_DIMS).toContain("rumHost");
    expect(GROUPING_DIMS).toContain("rumPath");
    expect(groupingDimLabel("rumHost")).toBe("RUM Host");
    expect(groupingDimLabel("rumPath")).toBe("RUM Path");

    const rumOnly = isRumOnlyQuery(["rumHost"], {});
    expect(rumOnly).toBe(true);
    expect(displayReportMetric("ttfbP75", false, () => "500", null, { rumOnly })).toBe("500");
    expect(displayReportMetric("clicks", false, () => "100", null, { rumOnly })).toBe("—");
    expect(displayReportMetric("ttbAvg", false, () => "18", null, { rumOnly })).toBe("—");
    expect(displayReportMetric("conversions", false, () => "4", null, { rumOnly })).toBe("—");
  });

  it("fetchRangeReport preserves RUM fields on GroupedRow", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            dim: "country",
            source: "d1",
            rows: [
              {
                value: "US",
                clicks: 50,
                uniques: 40,
                ttfbP75: 145,
                lcpP75: 1120,
                clsP75: 0.04,
                inpP75: 85,
                fcpP75: 690,
                rumSamples: 30,
              },
            ],
            hasMore: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    ) as unknown as typeof fetch;
    try {
      const page = await fetchRangeReport("country", "2026-01-01T00:00:00.000Z");
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]).toMatchObject({
        values: ["US"],
        clicks: 50,
        uniques: 40,
        ttfbP75: 145,
        lcpP75: 1120,
        clsP75: 0.04,
        inpP75: 85,
        fcpP75: 690,
        rumSamples: 30,
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
