import { describe, expect, it } from "vitest";

import type { TrendMetricRow } from "../report-dimension";
import { formatTrendsSummaryValue, summarizeTrendRows, TRENDS_SUMMARY_METRICS } from "../trends-summary";

function row(overrides: Partial<TrendMetricRow> = {}): TrendMetricRow {
  return {
    clicks: 10,
    uniques: 8,
    conversions: 2,
    revenue: 5,
    cost: 0.5,
    profit: 4.5,
    cr: 0.2,
    epc: 0.5,
    roi: 9,
    payout: 2,
    sales: 1,
    leads: 1,
    rejected: 0,
    cpc: 0.05,
    ttbAvg: 120,
    ttfbP75: 700,
    lcpP75: 2400,
    clsP75: 0.08,
    inpP75: 180,
    fcpP75: 1200,
    rumSamples: 50,
    ...overrides,
  };
}

const ROWS = [
  row({ clicks: 10, conversions: 2, cost: 0.5, revenue: 5, profit: 4.5 }),
  row({ clicks: 20, conversions: 1, cost: 0.25, revenue: 0, profit: -0.25 }),
  row({ clicks: 30, conversions: 3, cost: 12.75, revenue: 7.5, profit: 6 }),
];

describe("Issue #1641 Step 2 Trends additive summary", () => {
  it("covers only additive metrics; uniques and P75 distributions are never summed", () => {
    expect(TRENDS_SUMMARY_METRICS).toEqual(["clicks", "conversions", "cost", "revenue", "profit"]);
    for (const nonAdditive of ["uniques", "ttbAvg", "ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"]) {
      expect(TRENDS_SUMMARY_METRICS as readonly string[]).not.toContain(nonAdditive);
    }
  });

  it("sums clicks, conversions, cost, revenue and profit across loaded rows", () => {
    const summary = summarizeTrendRows(ROWS, { conversionsAvailable: true });
    expect(summary.rowCount).toBe(3);
    expect(summary.conversionsAvailable).toBe(true);
    expect(Object.keys(summary.metrics)).toEqual(["clicks", "conversions", "cost", "revenue", "profit"]);
    expect(summary.metrics).toEqual({
      clicks: 60,
      conversions: 6,
      cost: 13.5,
      revenue: 12.5,
      profit: 10.25,
    });
  });

  it("renders null totals for empty rows instead of misleading zeros", () => {
    const summary = summarizeTrendRows([], { conversionsAvailable: true });
    expect(summary.rowCount).toBe(0);
    expect(summary.metrics).toEqual({
      clicks: null,
      conversions: null,
      cost: null,
      revenue: null,
      profit: null,
    });
  });

  it("keeps click/cost totals and nulls conversion-derived metrics when conversions are unavailable", () => {
    const summary = summarizeTrendRows(ROWS, { conversionsAvailable: false });
    expect(summary.conversionsAvailable).toBe(false);
    expect(summary.metrics).toEqual({
      clicks: 60,
      conversions: null,
      cost: 13.5,
      revenue: null,
      profit: null,
    });
  });

  it("ignores non-finite samples and yields null when a metric has no finite samples", () => {
    expect(summarizeTrendRows([row({ clicks: Number.NaN })], { conversionsAvailable: true }).metrics.clicks).toBeNull();
    expect(
      summarizeTrendRows(
        [row({ clicks: Number.NaN, cost: 0.25 }), row({ clicks: 5, cost: Number.POSITIVE_INFINITY })],
        {
          conversionsAvailable: true,
        },
      ).metrics,
    ).toMatchObject({ clicks: 5, cost: 0.25 });
  });

  it("formats totals with the same precision contract as the Trends table", () => {
    expect(formatTrendsSummaryValue("clicks", 160)).toBe("160");
    expect(formatTrendsSummaryValue("conversions", 5)).toBe("5");
    expect(formatTrendsSummaryValue("cost", 0.423)).toBe("$0.4230");
    expect(formatTrendsSummaryValue("cost", 0)).toBe("$0.0000");
    expect(formatTrendsSummaryValue("revenue", 12.5)).toBe("$12.50");
    expect(formatTrendsSummaryValue("profit", 12.077)).toBe("$12.08");
    expect(formatTrendsSummaryValue("profit", -2.5)).toBe("$-2.50");
    expect(formatTrendsSummaryValue("clicks", null)).toBe("—");
    expect(formatTrendsSummaryValue("cost", Number.NaN)).toBe("—");
  });
});
