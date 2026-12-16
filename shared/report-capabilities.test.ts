import { describe, expect, it } from "vitest";
import type { MetricAst } from "./custom-metrics";
import { isReportMetricAvailable, isRumOnlyQuery } from "./report-capabilities";

describe("isRumOnlyQuery", () => {
  it("returns false for standard click/conversion dimensions and filters", () => {
    expect(isRumOnlyQuery(["campaignId", "country"], { device: "mobile" })).toBe(false);
    expect(isRumOnlyQuery([], {})).toBe(false);
  });

  it("returns true when dimensions include rumHost or rumPath", () => {
    expect(isRumOnlyQuery(["rumHost"])).toBe(true);
    expect(isRumOnlyQuery(["campaignId", "rumPath"])).toBe(true);
  });

  it("returns true when non-empty filters include rumHost or rumPath", () => {
    expect(isRumOnlyQuery(["campaignId"], { rumHost: "lp.example.com" })).toBe(true);
    expect(isRumOnlyQuery(["country"], { rumPath: "/offer" })).toBe(true);
  });

  it("ignores empty or undefined rumHost/rumPath filters", () => {
    expect(isRumOnlyQuery(["campaignId"], { rumHost: "", rumPath: undefined })).toBe(false);
  });
});

describe("isReportMetricAvailable (rumOnly mode)", () => {
  const rumMetrics = ["ttfbP50", "ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"] as const;
  const nonRumMetrics = [
    "clicks",
    "uniques",
    "cost",
    "conversions",
    "revenue",
    "payout",
    "profit",
    "cr",
    "epc",
    "roi",
    "ttbAvg",
    "bots",
  ] as const;

  it("allows only RUM vitals metrics when rumOnly is true", () => {
    for (const key of rumMetrics) {
      expect(isReportMetricAvailable(key, false, undefined, { rumOnly: true })).toBe(true);
      expect(isReportMetricAvailable(key, true, undefined, { rumOnly: true })).toBe(true);
    }
    for (const key of nonRumMetrics) {
      expect(isReportMetricAvailable(key, true, undefined, { rumOnly: true })).toBe(false);
      expect(isReportMetricAvailable(key, false, undefined, { rumOnly: true })).toBe(false);
    }
  });

  it("evaluates custom formulas in rumOnly mode strictly against RUM refs", () => {
    const rumOnlyAst = {
      kind: "sub",
      left: { kind: "ref", name: "lcpP75" },
      right: { kind: "ref", name: "fcpP75" },
    } as unknown as MetricAst;
    const mixedAst: MetricAst = {
      kind: "div",
      left: { kind: "ref", name: "revenue" },
      right: { kind: "ref", name: "clicks" },
    };

    expect(isReportMetricAvailable("custom:lcp_minus_fcp", false, rumOnlyAst, { rumOnly: true })).toBe(true);
    expect(isReportMetricAvailable("custom:rev_per_click", true, mixedAst, { rumOnly: true })).toBe(false);
    expect(isReportMetricAvailable("custom:missing", true, null, { rumOnly: true })).toBe(false);
  });

  it("preserves existing behavior when rumOnly is false or omitted", () => {
    expect(isReportMetricAvailable("clicks", false)).toBe(true);
    expect(isReportMetricAvailable("revenue", false)).toBe(false);
    expect(isReportMetricAvailable("revenue", true)).toBe(true);
  });
});
