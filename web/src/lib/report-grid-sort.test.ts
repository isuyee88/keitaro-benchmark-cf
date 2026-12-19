import { describe, expect, it } from "vitest";

import { cellValueCompare, sortedPageRows, sortedRowsBy, type GridColumn } from "../components/ReportGrid";

interface Row {
  id: number;
  name: string;
  value: number | null;
}

const columns: GridColumn<Row>[] = [
  { key: "name", label: "Name", render: (r) => r.name, sortValue: (r) => r.name },
  { key: "value", label: "Value", render: (r) => String(r.value), sortValue: (r) => r.value },
];

const rows: Row[] = [
  { id: 1, name: "b", value: 3 },
  { id: 2, name: "a", value: null },
  { id: 3, name: "c", value: 1 },
];

describe("ReportGrid column sorting helpers (#1148)", () => {
  it("compares numbers numerically and puts null last", () => {
    expect(cellValueCompare(3, 1)).toBeGreaterThan(0);
    expect(cellValueCompare(1, 1)).toBe(0);
    expect(cellValueCompare(null, 1)).toBeGreaterThan(0);
    expect(cellValueCompare(1, null)).toBeLessThan(0);
  });

  it("compares strings with localeCompare", () => {
    expect(cellValueCompare("apple", "banana")).toBeLessThan(0);
    expect(cellValueCompare("banana", "apple")).toBeGreaterThan(0);
  });

  it("sorts ascending and descending by numeric value with nulls always sinking last", () => {
    const asc = sortedRowsBy(rows, { key: "value", dir: "asc" }, columns);
    expect(asc.map((r) => r.name)).toEqual(["c", "b", "a"]);
    const desc = sortedRowsBy(rows, { key: "value", dir: "desc" }, columns);
    expect(desc.map((r) => r.name)).toEqual(["b", "c", "a"]);
  });

  it("sorts descending by string value", () => {
    const sorted = sortedRowsBy(rows, { key: "name", dir: "desc" }, columns);
    expect(sorted.map((r) => r.name)).toEqual(["c", "b", "a"]);
  });

  it("returns the original order when sort is null or the column has no sortValue", () => {
    expect(sortedRowsBy(rows, null, columns)).toBe(rows);
    const noSort: GridColumn<Row>[] = [{ key: "id", label: "ID", render: (r) => String(r.id) }];
    expect(sortedRowsBy(rows, { key: "id", dir: "asc" }, noSort)).toBe(rows);
  });

  it("sorts the full row set before slicing the requested page (#1537)", () => {
    const moreRows: Row[] = [
      { id: 1, name: "e", value: 5 },
      { id: 2, name: "d", value: 4 },
      { id: 3, name: "c", value: 3 },
      { id: 4, name: "b", value: 2 },
      { id: 5, name: "a", value: 1 },
    ];
    const sort = { key: "value", dir: "asc" as const };
    expect(sortedPageRows(moreRows, sort, columns, 1, 2).map((row) => row.name)).toEqual(["c", "d"]);
    expect(sortedPageRows(moreRows, sort, columns, 2, 2).map((row) => row.name)).toEqual(["e"]);
  });
});
