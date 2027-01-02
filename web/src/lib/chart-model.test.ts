import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CHART_POINTS,
  buildDashboardChartModel,
  downsampleChartRows,
  type ChartDataRow,
} from "./chart-model";
import type { TimeSeriesPoint } from "./report";

function makeRow(index: number, clicks: number): ChartDataRow {
  return {
    bucket: `b-${index}`,
    tooltipValues: { clicks },
    values: { clicks },
  };
}

function makeHourlyPoints(count: number): TimeSeriesPoint[] {
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  return Array.from({ length: count }, (_, i) => {
    const iso = new Date(start + i * 3600_000).toISOString().slice(0, 13) + ":00:00Z";
    const spike = i === 1000 ? 500 : 10 + (i % 7);
    return {
      bucket: iso,
      clicks: spike,
      uniques: spike,
      conversions: i === 1000 ? 50 : 1,
      cost: 1,
      revenue: 2,
      profit: 1,
      roi: 100,
    };
  });
}

describe("downsampleChartRows (LTTB)", () => {
  it("returns rows unchanged when within maxPoints threshold", () => {
    const rows = Array.from({ length: 48 }, (_, i) => makeRow(i, i / 48));
    const result = downsampleChartRows(rows, DEFAULT_MAX_CHART_POINTS);
    expect(result).toHaveLength(48);
    expect(result[0].bucket).toBe("b-0");
    expect(result[47].bucket).toBe("b-47");
  });

  it("caps 2160 hourly rows to DEFAULT_MAX_CHART_POINTS while preserving endpoints and spikes", () => {
    const rows = Array.from({ length: 2160 }, (_, i) => makeRow(i, i === 1000 ? 1 : 0.1));
    const result = downsampleChartRows(rows, DEFAULT_MAX_CHART_POINTS);
    expect(result).toHaveLength(DEFAULT_MAX_CHART_POINTS);
    expect(result[0].bucket).toBe("b-0");
    expect(result[result.length - 1].bucket).toBe("b-2159");
    expect(result.some((r) => r.bucket === "b-1000")).toBe(true);
  });

  it("automatically downsamples long hourly series inside buildDashboardChartModel", () => {
    const points = makeHourlyPoints(600);
    const model = buildDashboardChartModel({
      points,
      bucket: "hour",
      theme: "light",
    });
    expect(model.downsampled).toBe(true);
    expect(model.originalPointCount).toBe(600);
    expect(model.rows).toHaveLength(DEFAULT_MAX_CHART_POINTS);
  });
});
