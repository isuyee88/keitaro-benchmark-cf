import { describe, expect, it } from "vitest";
import { CHART_MAX_POINTS, downsampleChartRows } from "./chart-downsample";

function makeRows(count: number, valuesFor: (i: number) => Record<string, number | undefined>) {
  return Array.from({ length: count }, (_, i) => ({
    bucket: `2027-01-01T${String(i).padStart(4, "0")}`,
    values: valuesFor(i),
  }));
}

describe("#1956 PR-3: per-series Min-Max/M4 chart downsampling guard", () => {
  it("passes through series with <= 300 points untouched", () => {
    const input = makeRows(300, (i) => ({ clicks: i / 300 }));
    const result = downsampleChartRows(input, ["clicks"]);
    expect(result.downsampled).toBe(false);
    expect(result.originalPointCount).toBe(300);
    expect(result.rows).toHaveLength(300);
  });

  it("caps long hourly ranges (2160h = 90d) to <= 300 points while preserving spike and outage extremes", () => {
    const input = makeRows(2160, (i) => ({
      clicks: i === 777 ? 1.0 : i === 1444 ? 0.0 : 0.45 + (i % 7) * 0.01,
    }));
    const result = downsampleChartRows(input, ["clicks"], CHART_MAX_POINTS);
    expect(result.downsampled).toBe(true);
    expect(result.originalPointCount).toBe(2160);
    expect(result.rows.length).toBeLessThanOrEqual(CHART_MAX_POINTS);
    expect(result.rows[0].bucket).toBe(input[0].bucket);
    expect(result.rows[result.rows.length - 1].bucket).toBe(input[input.length - 1].bucket);
    expect(result.rows.some((r) => r.bucket === input[777].bucket && r.values.clicks === 1.0)).toBe(true);
    expect(result.rows.some((r) => r.bucket === input[1444].bucket && r.values.clicks === 0.0)).toBe(true);
  });

  it("preserves single-series outage/spike even when another series stays at 0 or 1 across the bucket", () => {
    const input = makeRows(1500, (i) => ({
      conversions: 0, // constant 0 must not mask clicks outage
      revenue: 1.0, // constant 1 must not mask clicks spike
      clicks: i === 612 ? 0.0 : i === 918 ? 0.99 : 0.6,
    }));
    const result = downsampleChartRows(input, ["conversions", "revenue", "clicks"], CHART_MAX_POINTS);
    expect(result.downsampled).toBe(true);
    expect(result.rows.length).toBeLessThanOrEqual(CHART_MAX_POINTS);
    expect(result.rows.some((r) => r.bucket === input[612].bucket && r.values.clicks === 0.0)).toBe(true);
    expect(result.rows.some((r) => r.bucket === input[918].bucket && r.values.clicks === 0.99)).toBe(true);
  });
});
