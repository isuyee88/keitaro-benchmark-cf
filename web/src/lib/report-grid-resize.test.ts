import { describe, expect, it } from "vitest";

import {
  clampReportGridWidth,
  keyboardResizeWidths,
  REPORT_GRID_DEFAULT_COL_WIDTH,
  REPORT_GRID_MAX_COL_WIDTH,
  REPORT_GRID_MIN_COL_WIDTH,
  seedFrozenWidths,
} from "./report-grid-resize";

const columns = [
  { key: "__select", width: 34 },
  { key: "dim-country" },
  { key: "clicks" },
  { key: "actions", width: 88 },
];

describe("ReportGrid keyboard column resize (#1537 follow-up / F-DASH-22)", () => {
  it("freezes every column to its measured width before applying the keyboard delta", () => {
    // Actual auto-layout widths differ from the old 120px fallback for every column.
    const measured = [34, 187.4, 96.6, 88];
    const next = keyboardResizeWidths(columns, measured, "dim-country", 16);
    expect(next).toEqual({ __select: 34, "dim-country": 203, clicks: 97, actions: 88 });
    // Other columns are frozen at their real widths rather than jumping to 120px.
    expect(next.__select).toBe(34);
    expect(next.clicks).toBe(97);
    expect(next.actions).toBe(88);
  });

  it("starts from the frozen target width even when no explicit widths existed yet", () => {
    const measured = [60, 140, 160, 88];
    expect(keyboardResizeWidths(columns, measured, "clicks", -16)).toEqual({
      __select: 60,
      "dim-country": 140,
      clicks: 144,
      actions: 88,
    });
  });

  it("clamps the target width to the supported bounds without disturbing other columns", () => {
    const measured = [34, 70, 580, 88];
    expect(keyboardResizeWidths(columns, measured, "dim-country", -32)["dim-country"]).toBe(REPORT_GRID_MIN_COL_WIDTH);
    expect(keyboardResizeWidths(columns, measured, "clicks", 48)).toEqual({
      __select: 34,
      "dim-country": 70,
      clicks: REPORT_GRID_MAX_COL_WIDTH,
      actions: 88,
    });
    expect(clampReportGridWidth(Number.NaN)).toBe(REPORT_GRID_DEFAULT_COL_WIDTH);
  });

  it("falls back to current, declared, then default widths when a header cannot be measured", () => {
    const seeded = seedFrozenWidths(columns, [null, 0, Number.NaN, undefined], { "dim-country": 155 });
    expect(seeded).toEqual({
      __select: 34,
      "dim-country": 155,
      clicks: REPORT_GRID_DEFAULT_COL_WIDTH,
      actions: 88,
    });
  });

  it("rounds fractional measured widths to match rendered header pixels", () => {
    expect(seedFrozenWidths(columns, [34.4, 187.6, 96.2, 88.5])).toEqual({
      __select: 34,
      "dim-country": 188,
      clicks: 96,
      actions: 89,
    });
  });
});
