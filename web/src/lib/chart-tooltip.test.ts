import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DashboardChart from "../components/DashboardChart";
import { buildDashboardChartModel, formatChartSeriesValue } from "./chart-model";
import { setDisplayCurrency } from "./display-currency";
import { formatChartTooltipValue, REPORT_COST_PRECISION } from "./chart-tooltip";
import type { TimeSeriesPoint } from "./report";

vi.mock("./chart-palette", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./chart-palette")>()),
  useChartTheme: () => "light",
}));

vi.mock("./display-currency", async (importOriginal) => {
  const original = await importOriginal<typeof import("./display-currency")>();
  return { ...original, useDisplayCurrency: () => original.getDisplayCurrency() };
});

vi.mock("./display-timezone", async (importOriginal) => {
  const original = await importOriginal<typeof import("./display-timezone")>();
  return { ...original, useDisplayTimezone: () => original.getDisplayTimezone() };
});

function point(bucket: string, overrides: Partial<TimeSeriesPoint> = {}): TimeSeriesPoint {
  return {
    name: "",
    bucket,
    clicks: 0,
    uniques: 0,
    cost: 0,
    conversions: 0,
    sales: 0,
    leads: 0,
    rejected: 0,
    cpc: 0,
    offers: 0,
    revenue: 0,
    payout: 0,
    profit: 0,
    cr: 0,
    epc: 0,
    roi: 0,
    ...overrides,
  };
}

function chart(props: Parameters<typeof DashboardChart>[0]) {
  const model = buildDashboardChartModel({ ...props, theme: "light" });
  const data = model.rows.map((row) => ({ bucket: row.bucket, tooltipValues: row.tooltipValues, ...row.values }));
  return {
    data: data as Array<Record<string, unknown>>,
    lines: model.plotSeries,
    display(index: number, dataKey: string): string {
      return formatChartSeriesValue(dataKey, model.rows[index]?.tooltipValues, model.groupMode, model.groupMetricKey);
    },
    renderHtml(): string {
      return renderToStaticMarkup(React.createElement(DashboardChart, props));
    },
  };
}

beforeEach(() => {
  // The node-only Vitest project inherits the root tsconfig's classic JSX transform.
  vi.stubGlobal("React", React);
  setDisplayCurrency("USD");
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDisplayCurrency("USD");
});

describe("DashboardChart business-value tooltips", () => {
  it("shows actual counts while keeping independently normalized current and comparison curves", () => {
    const result = chart({
      bucket: "day",
      points: [point("2026-11-11", { clicks: 2 }), point("2026-11-12", { clicks: 3 })],
      comparePoints: [point("2026-11-09", { clicks: 20 }), point("2026-11-10", { clicks: 30 })],
    });

    expect(result.data[0].clicks).toBeCloseTo(2 / 3);
    expect(result.data[0].prev_clicks).toBeCloseTo(2 / 3);
    expect(result.display(0, "clicks")).toBe("2");
    expect(result.display(0, "prev_clicks")).toBe("20");
    expect(result.display(1, "clicks")).toBe("3");
    expect(result.renderHtml()).toContain('data-testid="dashboard-chart"');
  });

  it("formats source money, negative ROI and actual CR without exposing plot ratios", () => {
    const result = chart({
      bucket: "day",
      points: [
        point("2026-11-11", { clicks: 3, conversions: 2, cost: 0.0035, revenue: 12.5, profit: -3.5, roi: -0.25 }),
        point("2026-11-12", { clicks: 3, conversions: 2, cost: 7, revenue: 100, profit: 10, roi: 2 }),
      ],
      comparePoints: [point("2026-11-09", { revenue: 99.5, profit: -1.25, roi: -0.5 })],
    });

    expect(result.display(0, "cost")).toBe("$0.0035");
    expect(result.display(0, "revenue")).toBe("$12.50");
    expect(result.display(0, "profit")).toBe("$-3.50");
    expect(result.display(0, "roi")).toBe("-25.00%");
    expect(result.display(0, "cr")).toBe("66.67%");
    expect(result.display(0, "prev_revenue")).toBe("$99.50");
    expect(result.display(0, "prev_profit")).toBe("$-1.25");
    expect(result.display(0, "prev_roi")).toBe("-50.00%");
  });

  it("preserves zero and sampled fractional counts and uses the selected display currency", () => {
    setDisplayCurrency("EUR");
    const result = chart({
      bucket: "day",
      points: [point("2026-11-11", { clicks: 2.25, uniques: 0, cost: 0, revenue: 0, profit: 0 })],
    });

    expect(result.display(0, "clicks")).toBe("2.25");
    expect(result.display(0, "uniques")).toBe("0");
    expect(result.display(0, "cost")).toBe("€0.0000");
    expect(result.display(0, "revenue")).toBe("€0.00");
    expect(result.display(0, "roi")).toBe("0.00%");
    expect(result.display(0, "cr")).toBe("0.00%");
  });

  it("renders absent and nonfinite source values as unavailable without corrupting valid curve samples", () => {
    const result = chart({
      bucket: "day",
      points: [
        point("2026-11-11", { clicks: Number.POSITIVE_INFINITY, cost: Number.NaN, revenue: undefined }),
        point("2026-11-12", { clicks: 2, cost: 3, revenue: 4 }),
      ],
    });

    expect(result.display(0, "clicks")).toBe("—");
    expect(result.display(0, "cost")).toBe("—");
    expect(result.display(0, "revenue")).toBe("—");
    expect(result.display(0, "cr")).toBe("—");
    expect(result.data[1].clicks).toBe(1);
    expect(result.data[0].clicks).toBe(0);
  });

  it("omits unavailable conversion metrics from both lines and raw tooltip data", () => {
    const hidden = { conversions: 987.123, revenue: 654.321, profit: 765.432, roi: 543.21, cr: 876.543 };
    const result = chart({
      bucket: "day",
      conversionsAvailable: false,
      points: [point("2026-11-11", { clicks: 3, cost: 2, ...hidden })],
      comparePoints: [point("2026-11-10", { clicks: 30, ...hidden })],
    });

    expect(result.lines.map((line) => line.key)).toEqual([
      "clicks",
      "uniques",
      "cost",
      "prev_clicks",
      "prev_uniques",
      "prev_cost",
    ]);
    for (const value of Object.values(hidden)) expect(JSON.stringify(result.data)).not.toContain(String(value));
    expect(result.display(0, "clicks")).toBe("3");
    expect(result.display(0, "prev_clicks")).toBe("30");
  });

  it("uses unavailable markers for absent tooltip metadata and retains zero-denominator CR", () => {
    expect(formatChartTooltipValue(undefined, { clicks: 2 })).toBe("—");
    expect(formatChartTooltipValue("clicks")).toBe("—");
    const result = chart({ bucket: "day", points: [point("2026-11-11")] });
    expect(result.display(0, "clicks")).toBe("0");
    expect(result.display(0, "cr")).toBe("0.00%");
  });

  it("displays filled window buckets as zero without reusing a missing comparison bucket", () => {
    const result = chart({
      bucket: "day",
      points: [point("2026-11-11", { clicks: 2 }), point("2026-11-13", { clicks: 4 })],
      sinceIso: "2026-11-11T00:00:00Z",
      untilIso: "2026-11-14T00:00:00Z",
      comparePoints: [point("2026-11-08", { clicks: 20, revenue: 15 })],
      compareSinceIso: "2026-11-08T00:00:00Z",
      compareUntilIso: "2026-11-09T00:00:00Z",
    });

    expect(result.data.map((row) => row.bucket)).toEqual(["2026-11-11", "2026-11-12", "2026-11-13"]);
    expect(result.display(0, "prev_clicks")).toBe("20");
    expect(result.display(0, "prev_revenue")).toBe("$15.00");
    expect(result.data[1].clicks).toBe(0);
    expect(result.display(1, "clicks")).toBe("0");
    expect(result.display(1, "cost")).toBe("$0.0000");
    expect(result.display(1, "cr")).toBe("0.00%");
    for (const index of [1, 2]) {
      expect(result.data[index].prev_clicks).toBeUndefined();
      expect(result.display(index, "prev_clicks")).toBe("—");
      expect(result.display(index, "prev_revenue")).toBe("—");
    }
    expect(result.display(2, "clicks")).toBe("4");
  });

  it("#498/A07：共用成本精度常量，tooltip 保留非零小额（0.0042 不再显示为 $0.00）", () => {
    expect(REPORT_COST_PRECISION).toBe(4);
    expect(formatChartTooltipValue("cost", { cost: 0.0042 })).toBe("$0.0042");
    expect(formatChartTooltipValue("cost", { cost: -0.0042 })).toBe("$-0.0042");
    expect(formatChartTooltipValue("cost", { cost: 123.45 })).toBe("$123.4500");
    expect(formatChartTooltipValue("cost", { cost: 0 })).toBe("$0.0000");
  });

  it("#498：Trends 可选 seriesLabels 覆盖图例口径（all），Dashboard 默认保持 confirmed", () => {
    const plain = chart({ bucket: "day", points: [point("2026-11-11", { revenue: 1, profit: 1, roi: 1 })] });
    expect(plain.lines.find((line) => line.key === "revenue")?.label).toBe("Revenue (confirmed)");
    expect(plain.lines.find((line) => line.key === "profit")?.label).toBe("Profit/Loss (confirmed)");
    expect(plain.lines.find((line) => line.key === "roi")?.label).toBe("ROI (confirmed)");

    const trends = chart({
      bucket: "day",
      points: [point("2026-11-11", { revenue: 1, profit: 1, roi: 1 })],
      seriesLabels: { revenue: "Revenue", profit: "Profit/Loss (all)", roi: "ROI (all)" },
    });
    expect(trends.lines.find((line) => line.key === "revenue")?.label).toBe("Revenue");
    expect(trends.lines.find((line) => line.key === "profit")?.label).toBe("Profit/Loss (all)");
    expect(trends.lines.find((line) => line.key === "roi")?.label).toBe("ROI (all)");
  });

  it("#498：取色按原始指标索引（同指标当前/对比同色、不同指标不同色），label 覆盖不破坏取色", () => {
    const result = chart({
      bucket: "day",
      points: [point("2026-11-11", { clicks: 3, uniques: 1, conversions: 1, cost: 2, revenue: 1, profit: 1, roi: 1 })],
      comparePoints: [point("2026-11-10", { revenue: 9, profit: 2, roi: 1, clicks: 30 })],
    });
    const lines = result.lines;
    const currentColors = lines.slice(0, 7).map((line) => line.color);
    for (const color of currentColors) expect(color).toMatch(/^#/);
    expect(new Set(currentColors).size).toBe(7);
    const metricColor = (key: string) => lines.find((l) => l.key === key)!.color;
    expect(metricColor("revenue")).not.toBe(metricColor("profit"));
    expect(metricColor("clicks")).not.toBe(metricColor("revenue"));
    const prevRevenue = lines.find((l) => l.key === "prev_revenue")!;
    expect(prevRevenue.color).toBe(metricColor("revenue"));
    expect(prevRevenue.label).toBe("Comparison · Revenue (confirmed)");
  });
});
