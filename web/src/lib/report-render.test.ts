import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import DashboardChart from "../components/DashboardChart";
import { buildDashboardChartModel, buildMonotonePath, formatChartSeriesValue } from "./chart-model";
import type { TimeSeriesPoint } from "./report";

// The standalone Vitest config uses the classic JSX transform; the application
// build uses the automatic React transform. Supply its runtime only in this suite.
beforeAll(() => vi.stubGlobal("React", { createElement }));
afterAll(() => vi.unstubAllGlobals());

vi.mock("./chart-palette", () => ({
  useChartTheme: () => "light",
  CHART_SERIES: { light: ["blue", "purple", "red", "gold", "orange", "green", "cyan"] },
  CHART_CHROME: { light: { grid: "gray", tick: "gray", axisLine: "gray" } },
}));

const point: TimeSeriesPoint = {
  name: "",
  bucket: "2026-11-01",
  clicks: 10,
  uniques: 5,
  cost: 4,
  conversions: 0,
  sales: 0,
  leads: 0,
  rejected: 0,
  cpc: 0,
  offers: 0,
  revenue: 0,
  payout: 0,
  profit: -4,
  cr: 0,
  epc: 0,
  roi: -1,
};

describe("unavailable conversion chart output", () => {
  it("omits unavailable series and CR axis while retaining click/cost colors", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardChart, {
        points: [point],
        comparePoints: [point],
        bucket: "day",
        conversionsAvailable: false,
      }),
    );
    for (const key of ["conversions", "revenue", "profit", "roi", "cr"]) {
      expect(html).not.toContain('data-series="' + key + '"');
      expect(html).not.toContain('data-series="prev_' + key + '"');
    }
    expect(html).not.toContain(">CR</text>");
    expect(html).toContain('data-series="clicks"');
    expect(html).toContain('data-series="uniques"');
    expect(html).toContain('data-series="cost" data-color="gold"');
  });

  it("retains all existing series when conversion metrics are available", () => {
    const html = renderToStaticMarkup(createElement(DashboardChart, { points: [point], bucket: "day" }));
    expect(html).toContain('data-series="conversions"');
    expect(html).toContain('data-series="revenue"');
    expect(html).toContain(">CR</text>");
  });
});

describe("chart normalization and sparse comparisons", () => {
  it("preserves all-negative profit and ROI instead of turning losses into zero", () => {
    const model = buildDashboardChartModel({ points: [point], bucket: "day", theme: "light" });
    expect(model.rows[0].values.profit).toBe(-1);
    expect(model.rows[0].values.roi).toBe(-1);
    expect(model.hasNegative).toBe(true);
    expect(model.leftDomain).toEqual([-1, 1]);
  });

  it("fills missing day buckets before aligning comparison series", () => {
    const model = buildDashboardChartModel({
      points: [point, { ...point, bucket: "2026-11-03", clicks: 20 }],
      comparePoints: [
        { ...point, bucket: "2026-10-29", clicks: 2 },
        { ...point, bucket: "2026-10-30", clicks: 4 },
        { ...point, bucket: "2026-10-31", clicks: 8 },
      ],
      bucket: "day",
      theme: "light",
    });
    expect(model.rows).toHaveLength(3);
    expect(model.rows[1].values.clicks).toBe(0);
    expect(model.rows[1].values.prev_clicks).toBe(0.5);
    expect(model.rows[2].values.prev_clicks).toBe(1);
  });
});

it("aligns a partial first day and fills leading missing comparison buckets from the requested bounds", () => {
  const model = buildDashboardChartModel({
    points: [point, { ...point, bucket: "2026-11-02", clicks: 20 }],
    comparePoints: [{ ...point, bucket: "2026-10-31", clicks: 5 }],
    bucket: "day",
    sinceIso: "2026-11-01T04:00:00Z",
    untilIso: "2026-11-02T04:00:00Z",
    compareSinceIso: "2026-10-30T04:00:00Z",
    compareUntilIso: "2026-10-31T04:00:00Z",
    theme: "light",
  });
  expect(model.rows).toHaveLength(2);
  expect(model.rows[0].values.clicks).toBe(0.5);
  expect(model.rows[0].values.prev_clicks).toBe(0);
  expect(model.rows[1].values.prev_clicks).toBe(1);
});

it("uses the API's UTC bucket keys when filling a report-timezone window", () => {
  const model = buildDashboardChartModel({
    points: [{ ...point, bucket: "2026-11-01 16:00:00", clicks: 10 }],
    bucket: "hour",
    sinceIso: "2026-11-01T16:00:00Z",
    untilIso: "2026-11-01T18:00:00Z",
    theme: "light",
  });
  expect(model.rows).toHaveLength(2);
  expect(model.rows[0].values.clicks).toBe(1);
  expect(model.rows[0].bucket).toBe("16:00");
  expect(model.rows[1].values.clicks).toBe(0);
});

describe("buildMonotonePath", () => {
  it("handles 0, 1, 2, and 3+ points without NaN or empty endpoints", () => {
    expect(buildMonotonePath([])).toBe("");
    expect(buildMonotonePath([{ x: 10, y: 20 }])).toBe("M10.00,20.00L10.01,20.00");
    expect(
      buildMonotonePath([
        { x: 0, y: 10 },
        { x: 50, y: 30 },
      ]),
    ).toBe("M0.00,10.00L50.00,30.00");
    const spline = buildMonotonePath([
      { x: 0, y: 100 },
      { x: 50, y: 20 },
      { x: 100, y: 80 },
    ]);
    expect(spline).toMatch(/^M0\.00,100\.00C/);
    expect(spline).toMatch(/100\.00,80\.00$/);
  });
});

describe("groupSeries mode", () => {
  it("normalizes each dimension group independently, preserves negative axis, and hides CR axis", () => {
    const model = buildDashboardChartModel({
      points: [],
      bucket: "day",
      theme: "light",
      groupMetricKey: "profit",
      groupSeries: [
        { id: "us", name: "United States", points: [point, { ...point, bucket: "2026-11-02", profit: 8 }] },
        {
          id: "de",
          name: "Germany",
          points: [
            { ...point, profit: 2 },
            { ...point, bucket: "2026-11-02", profit: 4 },
          ],
        },
      ],
    });
    expect(model.groupMode).toBe(true);
    expect(model.showRightAxis).toBe(false);
    expect(model.hasNegative).toBe(true);
    expect(model.plotSeries.map((s) => [s.key, s.label])).toEqual([
      ["us", "United States"],
      ["de", "Germany"],
    ]);
    expect(model.rows[0].values.us).toBeCloseTo(-0.5);
    expect(model.rows[1].values.us).toBe(1);
    expect(model.rows[0].values.de).toBeCloseTo(0.5);
    expect(formatChartSeriesValue("us", model.rows[0].tooltipValues, model.groupMode, model.groupMetricKey)).toBe(
      "$-4.00",
    );
  });
});
