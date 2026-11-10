import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadGridOrder,
  completeColumnOrder,
  migrateColumnOrder,
  moveColumn,
  orderedColumns,
  reorderVisibleSlots,
  resolveGridOrder,
  saveGridOrder,
} from "./column-order";

afterEach(() => vi.unstubAllGlobals());

describe("shared table column order", () => {
  it("honors saved order, removes duplicate/obsolete keys, and preserves column objects", () => {
    const columns = [
      { key: "id", label: "ID" },
      { key: "name", label: "Name" },
      { key: "cost", label: "Cost" },
    ];
    expect(orderedColumns(columns, ["cost", "id", "cost", "old"])).toEqual([columns[2], columns[0]]);
  });
  it("moves in both directions without mutating input or losing unrelated columns", () => {
    const keys = Object.freeze(["id", "name", "cost"]);
    expect(moveColumn(keys, "id", "cost")).toEqual(["name", "cost", "id"]);
    expect(moveColumn(keys, "cost", "id")).toEqual(["cost", "id", "name"]);
    expect(moveColumn(keys, "name", "name")).toEqual(keys);
    expect(moveColumn(keys, "missing", "id")).toEqual(keys);
    expect(moveColumn(keys, "id", "missing")).toEqual(keys);
    expect(keys).toEqual(["id", "name", "cost"]);
  });
  it("keeps metric selection order and movable dimension positions aligned for table and export", () => {
    expect(resolveGridOrder(["day", "clicks", "cost"], ["cost", "day", "clicks"], ["clicks", "cost"])).toEqual([
      "clicks",
      "day",
      "cost",
    ]);
    expect(resolveGridOrder(["day", "clicks", "profit"], ["cost", "day", "clicks"], ["profit", "clicks"])).toEqual([
      "day",
      "profit",
      "clicks",
    ]);
    expect(resolveGridOrder(["day", "clicks"], ["clicks", "day"])).toEqual(["clicks", "day"]);
  });
  it("reorders visible object columns without moving hidden column slots", () => {
    expect(reorderVisibleSlots(["id", "name", "cost", "source"], ["source", "id", "name"])).toEqual([
      "source",
      "id",
      "cost",
      "name",
    ]);
  });
  it("retains hidden and asynchronously loaded custom positions in the complete order", () => {
    const full = completeColumnOrder(["clicks", "cost", "revenue"], ["cost", "custom:margin", "clicks"], ["clicks"]);
    expect(full).toEqual(["cost", "custom:margin", "clicks", "revenue"]);
    expect(reorderVisibleSlots(full, ["revenue", "clicks"])).toEqual(["cost", "custom:margin", "revenue", "clicks"]);
  });
  it("migrates selected order without losing structural or hidden positions", () => {
    expect(
      migrateColumnOrder(
        ["day", "clicks", "cost", "revenue"],
        ["cost", "day", "clicks"],
        ["day", "clicks", "cost"],
        ["day"],
      ),
    ).toEqual(["clicks", "day", "cost", "revenue"]);
    expect(migrateColumnOrder(["day", "clicks", "cost"], [], ["day", "cost", "clicks"], ["day"])).toEqual([
      "day",
      "cost",
      "clicks",
    ]);
  });
  it("reads existing preferences safely without requiring storage", () => {
    expect(loadGridOrder()).toEqual([]);
    vi.stubGlobal("localStorage", { getItem: () => '["cost","day","cost",null,1]' });
    expect(loadGridOrder("report-table")).toEqual(["cost", "day"]);
    vi.stubGlobal("localStorage", { getItem: () => "{}" });
    expect(loadGridOrder("report-table")).toEqual([]);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
    });
    expect(loadGridOrder("report-table")).toEqual([]);
  });
  it("persists full order and allows reset even when storage is denied", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem });
    saveGridOrder("report-table", ["cost", "day"]);
    expect(setItem).toHaveBeenCalledWith("reportgrid.report-table.order.v1", '["cost","day"]');
    saveGridOrder("report-table", []);
    expect(setItem).toHaveBeenLastCalledWith("reportgrid.report-table.order.v1", "[]");
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => saveGridOrder("report-table", [])).not.toThrow();
  });
});
