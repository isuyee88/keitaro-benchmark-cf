import { describe, expect, it } from "vitest";

import { chartDataSummary, chartSummaryLabel, isChartNavKey, nextChartIndex, type ChartNavKey } from "./chart-a11y";
import type { ChartDataRow } from "./chart-model";

describe("chart keyboard navigation", () => {
  it("recognizes only the supported navigation keys", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "Escape"] as const) {
      expect(isChartNavKey(key)).toBe(true);
    }
    expect(isChartNavKey("Tab")).toBe(false);
    expect(isChartNavKey("Enter")).toBe(false);
  });

  it("moves from no selection to the first/last bucket and clamps at the edges", () => {
    expect(nextChartIndex(null, "ArrowRight", 3)).toBe(0);
    expect(nextChartIndex(null, "ArrowLeft", 3)).toBe(2);
    expect(nextChartIndex(0, "ArrowLeft", 3)).toBe(0);
    expect(nextChartIndex(2, "ArrowRight", 3)).toBe(2);
    expect(nextChartIndex(1, "ArrowRight", 3)).toBe(2);
    expect(nextChartIndex(1, "ArrowLeft", 3)).toBe(0);
    expect(nextChartIndex(1, "Home", 3)).toBe(0);
    expect(nextChartIndex(1, "End", 3)).toBe(2);
    expect(nextChartIndex(1, "Escape", 3)).toBeNull();
    expect(nextChartIndex(null, "ArrowRight", 0)).toBeNull();
    expect(nextChartIndex(1, "ArrowRight", 0)).toBeNull();
  });

  it("builds a useful accessible summary for an empty or populated chart", () => {
    expect(chartSummaryLabel([], [])).toBe("Chart: no data");
    const label = chartSummaryLabel(
      [{ bucket: "2026-11-11" }, { bucket: "2026-11-12" }],
      [{ label: "Clicks" }, { label: "Cost" }],
    );
    expect(label).toContain("2026-11-11");
    expect(label).toContain("2026-11-12");
    expect(label).toContain("2 buckets");
    expect(label).toContain("Clicks, Cost");
    expect(label).toContain("Left and Right");
  });

  it("produces a per-bucket text summary with formatted business values", () => {
    const rows: ChartDataRow[] = [
      { bucket: "2026-11-11", tooltipValues: { clicks: 2, cost: 0.0035 }, values: {} },
      { bucket: "2026-11-12", tooltipValues: { clicks: 3, cost: 7 }, values: {} },
    ];
    const summary = chartDataSummary(
      rows,
      [
        { key: "clicks", label: "Clicks" },
        { key: "cost", label: "Cost" },
      ],
      false,
      undefined,
    );
    expect(summary).toEqual([
      {
        bucket: "2026-11-11",
        values: [
          { label: "Clicks", value: "2" },
          { label: "Cost", value: "$0.0035" },
        ],
      },
      {
        bucket: "2026-11-12",
        values: [
          { label: "Clicks", value: "3" },
          { label: "Cost", value: "$7.0000" },
        ],
      },
    ]);
  });

  it("formats grouped metric values with the selected metric key", () => {
    const rows: ChartDataRow[] = [{ bucket: "2026-11-11", tooltipValues: { "campaign-a": 1.5 }, values: {} }];
    const summary = chartDataSummary(rows, [{ key: "campaign-a", label: "Campaign A" }], true, "roi" as never);
    expect(summary[0].values[0]).toEqual({ label: "Campaign A", value: "150.00%" });
  });
});

// Keep the union type covered at compile time.
const _allKeys: ChartNavKey[] = ["ArrowLeft", "ArrowRight", "Home", "End", "Escape"];
void _allKeys;
