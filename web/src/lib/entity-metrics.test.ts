import { describe, expect, it } from "vitest";
import { metricText, metricTone, totalsText } from "./entity-metrics";
import { fmtMetricMoney, fmtMoney, fmtPct, type ReportRow } from "./report";
import type { MetricKey } from "./entity-ui";

const row: ReportRow = {
  name: "campaign",
  clicks: 12,
  uniques: 5,
  cost: 4,
  sales: 1,
  leads: 1,
  rejected: 3,
  offers: 7,
  cpc: 4 / 12,
  conversions: 2,
  revenue: 10,
  payout: 3,
  profit: 6,
  cr: 2 / 12,
  epc: 10 / 12,
  roi: 1.5,
};

describe("object metric values", () => {
  it("uses unique clicks instead of all clicks", () => {
    expect(metricText("uniques", row)).toBe("5");
    expect(totalsText("uniques", [row, { ...row, uniques: 2 }])).toBe("7");
  });
  it("formats payout for cells, export and totals", () => {
    expect(metricText("payout", row)).toBe(fmtMoney(3));
    expect(totalsText("payout", [row, { ...row, payout: 7 }])).toBe(fmtMoney(10));
  });
  it("preserves unavailable report and empty totals handling", () => {
    expect(metricText("payout", undefined)).toBe("0");
    expect(metricText(undefined, row)).toBe("—");
    expect(totalsText("payout", [])).toBe(fmtMoney(0));
  });
  it("shows zero aggregate values for an empty filtered population", () => {
    expect(totalsText("clicks", [])).toBe("0");
    expect(totalsText("revenue", [])).toBe(fmtMoney(0));
    expect(totalsText("cr", [])).toBe("—");
    expect(totalsText("roi", [])).toBe("—");
    expect(totalsText("ttbAvg", [])).toBeNull();
  });
  it("preserves all existing count, amount and ratio columns", () => {
    for (const key of ["clicks", "conversions", "sales", "leads", "rejected", "offers"] as const) {
      expect(metricText(key, row)).toBe(String(row[key]));
      expect(totalsText(key, [row, row])).toBe(String(row[key] * 2));
    }
    // 金额列改由 money-precision 契约接管：cost/cpc/epc 基础 4 位，
    // revenue/payout/profit 基础 2 位，一律套非零保底（见 money-precision.test.ts）。
    for (const key of ["cost", "revenue", "profit"] as const) {
      expect(metricText(key, row)).toBe(fmtMetricMoney(row[key], key));
      expect(totalsText(key, [row, row])).toBe(fmtMetricMoney(row[key] * 2, key));
    }
    expect(metricText("epc", row)).toBe(fmtMetricMoney(row.epc, "epc"));
    expect(metricText("cpc", row)).toBe(fmtMetricMoney(row.cpc, "cpc"));
    expect(metricText("cr", row)).toBe(fmtPct(row.cr));
    expect(metricText("roi", row)).toBe(fmtPct(row.roi));
    expect(totalsText("cr", [row, row])).toBe(fmtPct(row.cr));
    expect(totalsText("roi", [row, row])).toBe(fmtPct(row.roi));
    expect(totalsText("epc", [row, row])).toBe(fmtMetricMoney(row.epc, "epc"));
    expect(totalsText("cpc", [row, { ...row, clicks: 4, cost: 0 }])).toBe(fmtMetricMoney(4 / 16, "cpc"));
    for (const key of ["cr", "roi", "epc", "cpc"] as const) {
      expect(totalsText(key, [{ ...row, clicks: 0, cost: 0 }])).toBe("—");
    }
  });

  it("非零小额金额不再被渲染成 0.00（生产实测：最小正收入 0.000192）", () => {
    const tiny = { ...row, revenue: 0.000192, payout: 0.000192, cost: 0.00004 };
    expect(metricText("revenue", tiny)).not.toBe("$0.00");
    expect(metricText("payout", tiny)).not.toBe("$0.00");
    expect(metricText("cost", tiny)).not.toBe("$0.00");
  });
});

describe("metricTone (#676 盈利绿专档)", () => {
  it("positive profit/roi use the tc-prof green treatment", () => {
    expect(metricTone("profit", 5)).toBe("tc-prof");
    expect(metricTone("roi", 1.2)).toBe("tc-prof");
  });
  it("negative profit/roi use tc-neg", () => {
    expect(metricTone("profit", -3)).toBe("tc-neg");
    expect(metricTone("roi", -0.4)).toBe("tc-neg");
  });
  it("revenue keeps the plain tc-pos/neg tone", () => {
    expect(metricTone("revenue", 10)).toBe("tc-pos");
    expect(metricTone("revenue", -1)).toBe("tc-neg");
  });
  it("zero/null/NaN and non-monetary metrics stay neutral", () => {
    for (const v of [undefined, null, 0, NaN] as const) {
      expect(metricTone("profit", v)).toBe("");
      expect(metricTone("roi", v)).toBe("");
    }
    expect(metricTone("clicks", 5)).toBe("");
    expect(metricTone(undefined, 5)).toBe("");
  });
});

describe("#491 sources supplement columns formatting", () => {
  const srow: ReportRow = {
    ...row,
    bots: 2,
    streamUniques: 3,
    globalUniques: 1,
    revenueSale: 12.5,
    revenueLead: 4,
    revenueRejected: -2,
    revenueTrash: 0,
  };

  it("renders counts as integers and per-status revenue as money", () => {
    expect(metricText("bots", srow)).toBe("2");
    expect(metricText("streamUniques", srow)).toBe("3");
    expect(metricText("globalUniques", srow)).toBe("1");
    expect(metricText("revenueSale", srow)).toBe(fmtMoney(12.5));
    expect(metricText("revenueLead", srow)).toBe(fmtMoney(4));
    expect(metricText("revenueRejected", srow)).toBe(fmtMoney(-2));
    expect(metricText("revenueTrash", srow)).toBe(fmtMoney(0));
  });

  it("computes bot share from bots/clicks", () => {
    expect(metricText("botShare", srow)).toBe(fmtPct(2 / 12));
    expect(metricText("botShare", { ...srow, clicks: 0, bots: 0 })).toBe("0%");
  });

  it("totals sum counts and per-status revenue; bot share from summed operands", () => {
    const second: ReportRow = { ...srow, clicks: 8, bots: 2, revenueSale: 2.5 };
    expect(totalsText("bots" as MetricKey, [srow, second])).toBe("4");
    expect(totalsText("streamUniques" as MetricKey, [srow, second])).toBe("6");
    expect(totalsText("revenueSale" as MetricKey, [srow, second])).toBe(fmtMoney(15));
    expect(totalsText("revenueTrash" as MetricKey, [srow, second])).toBe(fmtMoney(0));
    expect(totalsText("botShare" as MetricKey, [srow, second])).toBe(fmtPct(4 / 20));
  });
});

describe("Web Performance (RUM) metrics formatting and totals", () => {
  const rumRow: ReportRow = {
    ...row,
    ttbAvg: 18,
    ttfbP75: 620,
    lcpP75: 2150,
    clsP75: 0.085,
    inpP75: 180,
    fcpP75: 1450,
    rumSamples: 1234,
  };

  it("formats RUM metrics and renders missing values as em-dash", () => {
    expect(metricText("ttfbP75", rumRow)).toBe("620");
    expect(metricText("lcpP75", rumRow)).toBe("2,150");
    expect(metricText("clsP75", rumRow)).toBe("0.085");
    expect(metricText("clsP75", { ...rumRow, clsP75: 0.1 })).toBe("0.100");
    expect(metricText("inpP75", rumRow)).toBe("180");
    expect(metricText("fcpP75", rumRow)).toBe("1,450");
    expect(metricText("rumSamples", rumRow)).toBe("1,234");

    for (const key of ["ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"] as const) {
      expect(metricText(key, row)).toBe("—");
    }
  });

  it("returns null in totalsText for quantile/average RUM metrics", () => {
    for (const key of ["ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "ttbAvg"] as const) {
      expect(totalsText(key, [rumRow, rumRow])).toBeNull();
    }
  });

  it("applies CWV threshold tones for good, needs-improvement, and poor", () => {
    expect(metricTone("ttfbP75", 800)).toContain("--tc-pos");
    expect(metricTone("ttfbP75", 1200)).toContain("--tc-warning-text");
    expect(metricTone("ttfbP75", 1801)).toContain("--tc-neg");

    expect(metricTone("lcpP75", 2500)).toContain("--tc-pos");
    expect(metricTone("lcpP75", 3000)).toContain("--tc-warning-text");
    expect(metricTone("lcpP75", 4001)).toContain("--tc-neg");

    expect(metricTone("clsP75", 0)).toContain("--tc-pos");
    expect(metricTone("clsP75", 0.1)).toContain("--tc-pos");
    expect(metricTone("clsP75", 0.2)).toContain("--tc-warning-text");
    expect(metricTone("clsP75", 0.251)).toContain("--tc-neg");

    expect(metricTone("inpP75", 200)).toContain("--tc-pos");
    expect(metricTone("inpP75", 350)).toContain("--tc-warning-text");
    expect(metricTone("inpP75", 501)).toContain("--tc-neg");

    expect(metricTone("fcpP75", 1800)).toContain("--tc-pos");
    expect(metricTone("fcpP75", 2400)).toContain("--tc-warning-text");
    expect(metricTone("fcpP75", 3001)).toContain("--tc-neg");
  });
});
