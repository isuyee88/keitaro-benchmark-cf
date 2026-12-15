import { describe, expect, it } from "vitest";

import type { ReportRow } from "./report";
import { DASHBOARD_PANEL_VISIBLE_ROWS, dashboardPanelTotals } from "./report-dashboard-panel";

function row(name: string, clicks: number, uniques: number, conversions: number): ReportRow {
  return {
    name,
    clicks,
    uniques,
    conversions,
    cost: 0,
    revenue: 0,
    payout: 0,
    profit: 0,
    roi: 0,
    cr: 0,
    epc: 0,
    sales: 0,
    leads: 0,
    rejected: 0,
    cpc: 0,
  } as ReportRow;
}

const rows10 = Array.from({ length: 10 }, (_, i) => row(`v${i}`, i + 1, (i + 1) * 2, i % 3));

describe("Dashboard panel totals (#1537 follow-up / F-DASH-16)", () => {
  it("marks totals as partial when the table is truncated to the first 8 rows", () => {
    const totals = dashboardPanelTotals("country", ["clicks", "uniques", "conversions"], rows10);
    expect(DASHBOARD_PANEL_VISIBLE_ROWS).toBe(8);
    expect(totals.partial).toBe(true);
    expect(totals.visibleCount).toBe(8);
    expect(totals.totalCount).toBe(10);
    // Only the 8 visible rows are summed: clicks 1..8 = 36; uniques 2*(1..8) = 72.
    const firstEight = rows10.slice(0, 8);
    expect(totals.values[0]).toBe(String(firstEight.reduce((sum, r) => sum + r.clicks, 0)));
    expect(totals.values[1]).toBe(String(firstEight.reduce((sum, r) => sum + r.uniques, 0)));
    const expectedConversions = firstEight.reduce((sum, r) => sum + (r.conversions ?? 0), 0);
    expect(totals.values[2]).toBe(String(expectedConversions));
    // The hidden rows must not leak into the visible-row total.
    expect(totals.values[0]).not.toBe(String(rows10.reduce((sum, r) => sum + r.clicks, 0)));
  });

  it("does not mark totals partial when all rows fit in the panel", () => {
    const totals = dashboardPanelTotals("country", ["clicks"], rows10.slice(0, 8));
    expect(totals.partial).toBe(false);
    expect(totals.totalCount).toBe(8);
    expect(totals.values).toEqual(["36"]);
  });

  it("returns an empty total when no selected metric is numeric", () => {
    const totals = dashboardPanelTotals("country", ["conversions"], [{ name: "US" } as ReportRow]);
    expect(totals.partial).toBe(false);
    expect(totals.values).toEqual([""]);
  });
});
