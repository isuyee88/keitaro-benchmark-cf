import { describe, expect, it } from "vitest";

import {
  buildWebPerfCards,
  cwvGradeTone,
  formatWebPerfValue,
  WEB_PERF_METRICS,
  webPerfDeltaPercent,
} from "../kpi-webperf";
import type { Summary } from "../stats";

const BASE_SUMMARY: Summary = {
  since: "2026-11-01T00:00:00.000Z",
  clicks: 160,
  uniques: 110,
  conversions: 5,
  rejected: 1,
  cost: 0.423,
  revenue: 12.5,
  payout: 3,
  profit: 12.077,
  roi: 0.2855,
  conversionRate: 0.0313,
};

describe("Issue #1641 Step 2 Web Vitals card model", () => {
  it("formats ms metrics with grouping, CLS with 3 decimals, and missing/non-finite values as —", () => {
    expect(formatWebPerfValue("ttbAvg", 1234.4)).toBe("1,234 ms");
    expect(formatWebPerfValue("ttfbP75", 600)).toBe("600 ms");
    expect(formatWebPerfValue("lcpP75", 3200)).toBe("3,200 ms");
    expect(formatWebPerfValue("clsP75", 0.1234)).toBe("0.123");
    expect(formatWebPerfValue("clsP75", 0)).toBe("0.000");
    for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatWebPerfValue("ttbAvg", value)).toBe("—");
      expect(formatWebPerfValue("clsP75", value)).toBe("—");
    }
  });

  it("keeps the four-card order, raw values and CWV grades", () => {
    expect(WEB_PERF_METRICS.map((metric) => metric.key)).toEqual(["ttbAvg", "ttfbP75", "lcpP75", "clsP75"]);
    const cards = buildWebPerfCards({ ...BASE_SUMMARY, ttbAvg: 1234, ttfbP75: 600, lcpP75: 3200, clsP75: 0.123 }, null);
    expect(cards.map((card) => card.key)).toEqual(["ttbAvg", "ttfbP75", "lcpP75", "clsP75"]);
    expect(cards.map((card) => card.value)).toEqual(["1,234 ms", "600 ms", "3,200 ms", "0.123"]);
    expect(cards.map((card) => card.grade)).toEqual([null, "ok", "warn", "warn"]);
    expect(cards.every((card) => card.deltaPercent === null)).toBe(true);
  });

  it("grades CWV metrics at their good/poor thresholds", () => {
    const withValues = (values: Partial<Summary>) => buildWebPerfCards({ ...BASE_SUMMARY, ...values });
    const gradeOf = (values: Partial<Summary>, key: "ttfbP75" | "lcpP75" | "clsP75") =>
      withValues(values).find((card) => card.key === key)?.grade;

    expect(gradeOf({ ttfbP75: 800 }, "ttfbP75")).toBe("ok");
    expect(gradeOf({ ttfbP75: 1800 }, "ttfbP75")).toBe("warn");
    expect(gradeOf({ ttfbP75: 1801 }, "ttfbP75")).toBe("bad");
    expect(gradeOf({ lcpP75: 2500 }, "lcpP75")).toBe("ok");
    expect(gradeOf({ lcpP75: 4000 }, "lcpP75")).toBe("warn");
    expect(gradeOf({ lcpP75: 4001 }, "lcpP75")).toBe("bad");
    expect(gradeOf({ clsP75: 0.1 }, "clsP75")).toBe("ok");
    expect(gradeOf({ clsP75: 0.25 }, "clsP75")).toBe("warn");
    expect(gradeOf({ clsP75: 0.251 }, "clsP75")).toBe("bad");
  });

  it("renders missing and NaN metrics as — with unknown grades instead of NaN", () => {
    const cards = buildWebPerfCards({ ...BASE_SUMMARY, ttbAvg: undefined, ttfbP75: Number.NaN, clsP75: undefined });
    for (const card of cards) expect(card.value).toBe("—");
    expect(cards.map((card) => card.rawValue)).toEqual([null, null, null, null]);
    expect(cards.map((card) => card.grade)).toEqual([null, "unknown", "unknown", "unknown"]);
  });

  it("computes lower-better deltas only with a positive finite baseline", () => {
    expect(webPerfDeltaPercent(600, 800)).toBeCloseTo(-25);
    expect(webPerfDeltaPercent(3200, 2500)).toBeCloseTo(28);
    expect(webPerfDeltaPercent(0.123, 0.1)).toBeCloseTo(23);
    expect(webPerfDeltaPercent(100, 100)).toBe(0);
    expect(webPerfDeltaPercent(100, 0)).toBeNull();
    expect(webPerfDeltaPercent(100, -5)).toBeNull();
    expect(webPerfDeltaPercent(100, undefined)).toBeNull();
    expect(webPerfDeltaPercent(Number.NaN, 5)).toBeNull();
    expect(webPerfDeltaPercent(100, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("derives deltas from an optional compare summary and omits them per missing metric", () => {
    const current = { ...BASE_SUMMARY, ttbAvg: 600, ttfbP75: 600, lcpP75: 3200, clsP75: 0.123 };
    const previous = { ...BASE_SUMMARY, ttbAvg: 750, ttfbP75: 800, lcpP75: 2500 };
    const cards = buildWebPerfCards(current, previous);
    expect(cards.map((card) => card.deltaPercent === null)).toEqual([false, false, false, true]);
    expect(cards[0].deltaPercent).toBeCloseTo(-20);
    expect(cards[1].deltaPercent).toBeCloseTo(-25);
    expect(cards[2].deltaPercent).toBeCloseTo(28);
    expect(cards[3].deltaPercent).toBeNull();
  });

  it("maps CWV grades to text/badge tones", () => {
    expect(cwvGradeTone("ok")).toBe("positive");
    expect(cwvGradeTone("warn")).toBe("warning");
    expect(cwvGradeTone("bad")).toBe("negative");
    expect(cwvGradeTone("unknown")).toBe("neutral");
  });
});
