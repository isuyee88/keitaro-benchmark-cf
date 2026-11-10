import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import DashboardChart from "../components/DashboardChart";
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
const captured = vi.hoisted(() => ({ data: [] as Array<Record<string, string | number>> }));

vi.mock("recharts", async () => {
  const React = await import("react");
  const container = ({ children }: { children?: ReactNode }) => React.createElement("div", null, children);
  return {
    ResponsiveContainer: container,
    LineChart: ({ children, data }: { children?: ReactNode; data: typeof captured.data }) => {
      captured.data = data;
      return container({ children });
    },
    CartesianGrid: () => null,
    Legend: () => null,
    Tooltip: () => null,
    XAxis: () => null,
    YAxis: ({ yAxisId }: { yAxisId: string }) => React.createElement("span", { "data-axis": yAxisId }),
    Line: ({ dataKey, name, stroke }: { dataKey: string; name: string; stroke: string }) =>
      React.createElement("span", { "data-series": dataKey, "data-color": stroke }, name),
  };
});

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
    expect(html).not.toContain('data-axis="right"');
    expect(html).toContain('data-series="clicks"');
    expect(html).toContain('data-series="uniques"');
    expect(html).toContain('data-series="cost" data-color="gold"');
  });

  it("retains all existing series when conversion metrics are available", () => {
    const html = renderToStaticMarkup(createElement(DashboardChart, { points: [point], bucket: "day" }));
    expect(html).toContain('data-series="conversions"');
    expect(html).toContain('data-series="revenue"');
    expect(html).toContain('data-axis="right"');
  });
});

describe("chart normalization and sparse comparisons", () => {
  it("preserves all-negative profit and ROI instead of turning losses into zero", () => {
    renderToStaticMarkup(createElement(DashboardChart, { points: [point], bucket: "day" }));
    expect(captured.data[0].profit).toBe(-1);
    expect(captured.data[0].roi).toBe(-1);
  });

  it("fills missing day buckets before aligning comparison series", () => {
    renderToStaticMarkup(
      createElement(DashboardChart, {
        points: [point, { ...point, bucket: "2026-11-03", clicks: 20 }],
        comparePoints: [
          { ...point, bucket: "2026-10-29", clicks: 2 },
          { ...point, bucket: "2026-10-30", clicks: 4 },
          { ...point, bucket: "2026-10-31", clicks: 8 },
        ],
        bucket: "day",
      }),
    );
    expect(captured.data).toHaveLength(3);
    expect(captured.data[1].clicks).toBe(0);
    expect(captured.data[1].prev_clicks).toBe(0.5);
    expect(captured.data[2].prev_clicks).toBe(1);
  });
});

it("aligns a partial first day and fills leading missing comparison buckets from the requested bounds", () => {
  renderToStaticMarkup(
    createElement(DashboardChart, {
      points: [point, { ...point, bucket: "2026-11-02", clicks: 20 }],
      comparePoints: [{ ...point, bucket: "2026-10-31", clicks: 5 }],
      bucket: "day",
      sinceIso: "2026-11-01T04:00:00Z",
      untilIso: "2026-11-02T04:00:00Z",
      compareSinceIso: "2026-10-30T04:00:00Z",
      compareUntilIso: "2026-10-31T04:00:00Z",
    }),
  );
  expect(captured.data).toHaveLength(2);
  expect(captured.data[0].clicks).toBe(0.5);
  expect(captured.data[0].prev_clicks).toBe(0);
  expect(captured.data[1].prev_clicks).toBe(1);
});

it("uses the API's UTC bucket keys when filling a report-timezone window", () => {
  renderToStaticMarkup(
    createElement(DashboardChart, {
      points: [{ ...point, bucket: "2026-11-01 16:00:00", clicks: 10 }],
      bucket: "hour",
      sinceIso: "2026-11-01T16:00:00Z",
      untilIso: "2026-11-01T18:00:00Z",
    }),
  );
  expect(captured.data).toHaveLength(2);
  expect(captured.data[0].clicks).toBe(1);
  expect(captured.data[0].bucket).toBe("16:00");
  expect(captured.data[1].clicks).toBe(0);
});
