import { describe, expect, it, vi } from "vitest";
import { parseFormula } from "../../../shared/custom-metrics";
import { hasConversionMetrics, displayReportMetric } from "../../../shared/report-capabilities";

describe("report conversion metric availability", () => {
  it("supports captured entity and 0077 snapshot dimensions, masking only click-only dimensions", () => {
    expect(hasConversionMetrics([], {})).toBe(true);
    expect(hasConversionMetrics(["campaignId", "offerId"], { sourceId: "1" })).toBe(true);
    for (const field of ["country", "browser", "os", "device", "subId1", "subId2", "subId3"]) {
      expect(hasConversionMetrics([field], {})).toBe(true);
      expect(hasConversionMetrics(["offerId"], { [field]: "value" })).toBe(true);
    }
    for (const field of ["subId", "region", "city", "connection"]) {
      expect(hasConversionMetrics([field], {})).toBe(false);
      expect(hasConversionMetrics(["offerId"], { [field]: "value" })).toBe(false);
    }
    expect(hasConversionMetrics([], { subId: "" })).toBe(true);
  });

  it("renders a dash for unavailable conversion and financial values, retaining actual click metrics", () => {
    const render = vi.fn(() => "0.00");
    for (const key of ["conversions", "revenue", "payout", "profit", "cr", "epc", "roi"]) {
      expect(displayReportMetric(key, false, render)).toBe("—");
    }
    expect(render).not.toHaveBeenCalled();
    for (const key of ["clicks", "uniques", "cost", "bots"]) {
      expect(displayReportMetric(key, false, () => "actual")).toBe("actual");
    }
    expect(displayReportMetric("revenue", true, () => "0.00")).toBe("0.00");
  });

  it("masks only custom formulas dependent on unavailable metrics", () => {
    for (const [formula, expected] of [
      ["cost / clicks", "actual"],
      ["(revenue-cost)/clicks", "—"],
      ["-payout", "—"],
      ["clicks + 42", "actual"],
    ]) {
      const parsed = parseFormula(formula);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(displayReportMetric("custom:1", false, () => "actual", parsed.ast)).toBe(expected);
    }
  });
});
