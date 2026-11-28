import { describe, expect, it } from "vitest";
import { metricText, totalsText } from "./entity-metrics";
import { fmtMoney, fmtPct, type ReportRow } from "./report";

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
    for (const key of ["cost", "revenue", "profit"] as const) {
      expect(metricText(key, row)).toBe(fmtMoney(row[key]));
      expect(totalsText(key, [row, row])).toBe(fmtMoney(row[key] * 2));
    }
    expect(metricText("epc", row)).toBe(fmtMoney(row.epc));
    expect(metricText("cpc", row)).toBe(fmtMoney(row.cpc));
    expect(metricText("cr", row)).toBe(fmtPct(row.cr));
    expect(metricText("roi", row)).toBe(fmtPct(row.roi));
    expect(totalsText("cr", [row, row])).toBe(fmtPct(row.cr));
    expect(totalsText("roi", [row, row])).toBe(fmtPct(row.roi));
    expect(totalsText("epc", [row, row])).toBe(fmtMoney(row.epc));
    expect(totalsText("cpc", [row, { ...row, clicks: 4, cost: 0 }])).toBe(fmtMoney(4 / 16));
    for (const key of ["cr", "roi", "epc", "cpc"] as const) {
      expect(totalsText(key, [{ ...row, clicks: 0, cost: 0 }])).toBe("—");
    }
  });
});
