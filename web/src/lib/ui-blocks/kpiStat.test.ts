import { describe, expect, it } from "vitest";

import { evaluateKpiDelta, formatKpiStatValue } from "../../components/ui-blocks/kpiStat";

describe("Issue #1641 Step 2 KPI stat helpers", () => {
  it("formats finite numbers, decimals, units, and invalid/empty values safely", () => {
    expect(formatKpiStatValue(1280, { unit: " clicks" })).toBe("1,280 clicks");
    expect(formatKpiStatValue(142.356, { unit: "ms", decimals: 1 })).toBe("142.4ms");
    expect(formatKpiStatValue("142.356", { decimals: 1, unit: "ms" })).toBe("142.4ms");
    expect(formatKpiStatValue(Number.NaN, { fallback: "N/A" })).toBe("N/A");
    expect(formatKpiStatValue(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatKpiStatValue(null)).toBe("—");
    expect(formatKpiStatValue(undefined)).toBe("—");
    expect(formatKpiStatValue("   ")).toBe("—");
    expect(formatKpiStatValue("plain text", { unit: "%" })).toBe("plain text%");
  });

  it("evaluates delta polarity for higher-better vs lower-better latency/CLS metrics", () => {
    expect(evaluateKpiDelta(12.4, "higher-better")).toEqual({
      deltaText: "+12.4%",
      isPositiveOutcome: true,
    });
    expect(evaluateKpiDelta(-18.2, "lower-better")).toEqual({
      deltaText: "-18.2%",
      isPositiveOutcome: true,
    });
    expect(evaluateKpiDelta(9.5, "lower-better")).toEqual({
      deltaText: "+9.5%",
      isPositiveOutcome: false,
    });
    expect(evaluateKpiDelta(12.4, "neutral")).toEqual({
      deltaText: "+12.4%",
      isPositiveOutcome: null,
    });
    expect(evaluateKpiDelta(0, "higher-better")).toEqual({
      deltaText: "0.0%",
      isPositiveOutcome: null,
    });
    expect(evaluateKpiDelta(undefined, "higher-better")).toEqual({
      deltaText: null,
      isPositiveOutcome: null,
    });
    expect(evaluateKpiDelta(Number.NaN, "lower-better")).toEqual({
      deltaText: null,
      isPositiveOutcome: null,
    });
  });
});
