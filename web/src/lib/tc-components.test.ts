import { describe, expect, it } from "vitest";
import { createElement } from "react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";

import MetricCell from "../components/MetricCell";
import StatusBadge from "../components/StatusBadge";
import TcDataTable, { columnToggleOptions, nextSortStatus, sortRows } from "../components/TcDataTable";
import { MANTINE_THEME } from "./mantine-theme";

// This repo's unit suite is Node-only (no jsdom); renderToStaticMarkup still executes TcDataTable's
// shared TcMantineProvider, which reads document.documentElement.dataset.theme once during render to
// pick the color scheme ({@link TcMantineProvider}). Provide a minimal stub so the primitive's SSR
// tests can assert rendered row order. The MutationObserver effect never runs under SSR.
//
// esbuild (vitest) compiles TcMantineProvider's JSX with the classic transform (`React.createElement`),
// so expose the react module on the global as the browser would; both stubs are inert if present.
const dshGlobal = globalThis as typeof globalThis & { document?: unknown; React?: unknown };
if (!dshGlobal.document) {
  dshGlobal.document = { documentElement: { dataset: { theme: "" } } } as unknown as Document;
}
if (!dshGlobal.React) {
  dshGlobal.React = React;
}

/** Mantine components require a provider in the tree. */
const withTheme = (node: unknown) =>
  renderToStaticMarkup(createElement(MantineProvider as never, { theme: MANTINE_THEME as never }, node as never));

describe("MetricCell (#676 standard renderer)", () => {
  it("applies pos/neg tone from the numeric value for text, CSV and cell rendering parity", () => {
    expect(renderToStaticMarkup(createElement(MetricCell, { value: 5 }, "5"))).toContain("tc-pos");
    expect(renderToStaticMarkup(createElement(MetricCell, { value: -3 }, "−3"))).toContain("tc-neg");
    expect(renderToStaticMarkup(createElement(MetricCell, { value: 0 }, "0"))).not.toMatch(/tc-(pos|neg)/);
    expect(renderToStaticMarkup(createElement(MetricCell, { value: undefined }, "—"))).not.toMatch(/tc-(pos|neg)/);
  });
});

describe("StatusBadge (#676 standard renderer)", () => {
  it("renders a Badge with a well-known state color and fallback", () => {
    expect(withTheme(createElement(StatusBadge, { state: "active" }))).toContain("green");
    expect(withTheme(createElement(StatusBadge, { state: "succeeded" }))).toContain("green");
    expect(withTheme(createElement(StatusBadge, { state: "retry_pending" }))).toContain("yellow");
    expect(withTheme(createElement(StatusBadge, { state: "waiting" }))).toContain("yellow");
    expect(withTheme(createElement(StatusBadge, { state: "failed" }))).toContain("red");
    expect(withTheme(createElement(StatusBadge, { state: "archived" }))).toContain("gray");
    expect(withTheme(createElement(StatusBadge, { state: "" }))).toContain("blue");
  });
});

describe("sortRows / nextSortStatus (#676 column sorting)", () => {
  const numericRows = [
    { id: "a", n: 3, name: "gamma" },
    { id: "b", n: 1, name: "alpha" },
    { id: "c", n: 2, name: "beta" },
    { id: "d", n: null as null, name: "null-n" },
  ];

  it("sorts numbers numerically, ascending then descending", () => {
    const asc = sortRows(numericRows, { columnAccessor: "n", direction: "asc" });
    expect(asc.map((r) => r.n)).toEqual([1, 2, 3, null]);
    const desc = sortRows(numericRows, { columnAccessor: "n", direction: "desc" });
    expect(desc.map((r) => r.n)).toEqual([3, 2, 1, null]); // nulls stay last
  });

  it("sorts strings with localeCompare and keeps nulls last", () => {
    const asc = sortRows(numericRows, { columnAccessor: "name", direction: "asc" });
    expect(asc.map((r) => r.name)).toEqual(["alpha", "beta", "gamma", "null-n"]);
    const desc = sortRows(numericRows, { columnAccessor: "name", direction: "desc" });
    expect(desc.map((r) => r.name)).toEqual(["null-n", "gamma", "beta", "alpha"]);
  });

  it("returns rows untouched when there is no active sortStatus", () => {
    expect(sortRows(numericRows, null)).toBe(numericRows);
  });

  it("is stable for ties (keeps input order)", () => {
    const rows = [
      { id: "1", g: 1, tag: "first" },
      { id: "2", g: 1, tag: "second" },
      { id: "3", g: 0, tag: "third" },
    ];
    const asc = sortRows(rows, { columnAccessor: "g", direction: "asc" });
    expect(asc.map((r) => r.tag)).toEqual(["third", "first", "second"]); // tie order preserved
  });

  it("cycles a header click asc -> desc -> none -> asc for the same column", () => {
    const none: null = null;
    const asc = nextSortStatus(none, "name"); // click from unsorted: start asc
    expect(asc).toEqual({ columnAccessor: "name", direction: "asc" });
    const desc = nextSortStatus(asc, "name");
    expect(desc).toEqual({ columnAccessor: "name", direction: "desc" });
    const cleared = nextSortStatus(desc, "name");
    expect(cleared).toBeNull();
    const again = nextSortStatus(cleared, "name");
    expect(again).toEqual({ columnAccessor: "name", direction: "asc" });
  });

  it("switching to a new column starts a fresh asc", () => {
    const descOnName = { columnAccessor: "name", direction: "desc" as const };
    const byN = nextSortStatus(descOnName, "n");
    expect(byN).toEqual({ columnAccessor: "n", direction: "asc" });
  });
});

describe("TcDataTable (#676 primitive)", () => {
  const columns = [
    { accessor: "id", title: "ID", render: (row: { id: string }) => row.id },
    { accessor: "name", title: "Name", render: (row: { name: string }) => row.name },
  ] as never;

  const renderTable = (rows: unknown, props: Record<string, unknown> = {}) =>
    withTheme(
      createElement(
        TcDataTable as never,
        {
          rows,
          columns,
          getKey: (r: { id: string }) => r.id,
          emptyText: "No data",
          testId: "tc-demo",
          ...props,
        } as never,
      ),
    );

  it("renders rows and the column headers", () => {
    const rows = [
      { id: "1", name: "Alpha" },
      { id: "2", name: "Beta" },
    ] as never;
    const html = renderTable(rows, {});
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    expect(html).toContain("ID");
  });

  it("renders sortable headers and a sort icon on every accessor column", () => {
    const rows = [{ id: "1", name: "Alpha" }] as never;
    const html = renderTable(rows, {});
    // Headers are clickable (sortable) and carry the unsorted indicator by default.
    expect(html).toContain('data-sort-icon="unsorted"');
  });

  it("re-sorts records ascending then descending from initialSort (row order in the render)", () => {
    const rows = [
      { id: "3", name: "Charlie" },
      { id: "1", name: "Alpha" },
      { id: "2", name: "Beta" },
    ] as never;

    const asc = renderTable(rows, { initialSort: { key: "name", dir: "asc" } });
    expect(asc.indexOf("Alpha")).toBeLessThan(asc.indexOf("Beta"));
    expect(asc.indexOf("Beta")).toBeLessThan(asc.indexOf("Charlie"));

    const desc = renderTable(rows, { initialSort: { key: "name", dir: "desc" } });
    expect(desc.indexOf("Charlie")).toBeLessThan(desc.indexOf("Beta"));
    expect(desc.indexOf("Beta")).toBeLessThan(desc.indexOf("Alpha"));
  });

  it("forwards getRowAttributes to each rendered <tr> (e.g. per-row data-testid)", () => {
    const rows = [
      { id: "1", name: "Alpha" },
      { id: "2", name: "Beta" },
    ] as never;
    const html = renderTable(rows, {
      getRowAttributes: (row: { id: string }) => ({ "data-testid": `ipdb-row-${row.id}` }),
    });
    expect(html).toContain('data-testid="ipdb-row-1"');
    expect(html).toContain('data-testid="ipdb-row-2"');
  });

  it("does not render a sort arrow for pseudo-operation columns (accessor starting with __)", () => {
    const rows = [{ id: "1" }] as never;
    const html = renderTable(rows, {
      columns: [{ accessor: "__actions", title: "Actions", render: () => "edit" }] as never,
    });
    expect(html).toContain("Actions");
    expect(html).not.toMatch(/data-sort-icon=/);
  });

  it("supports optional resizable columns with a persisted store key (smoke: renders, no crash)", () => {
    const rows = [{ id: "1", name: "Alpha" }] as never;
    const html = renderTable(rows, { resizableColumns: true, storeColumnsKey: "users.columns.v1" });
    expect(html).toContain("Alpha");
    expect(html).toContain("Name");
  });

  it("renders the column-visibility toggle when columnToggleKey is set (自定义列入口)", () => {
    const rows = [{ id: "1", name: "Alpha" }] as never;
    const html = renderTable(rows, { columnToggleKey: "users.columns-visible.v1" });
    expect(html).toContain('data-testid="tc-demo-columns-toggle"');
  });
});

describe("TcDataTable 列菜单（#1545 F-COMP-01）", () => {
  it("未显式设置 toggleable 的列默认出现在勾选菜单；只有 toggleable:false 排除", () => {
    const toggles = [
      { accessor: "id", toggled: true },
      { accessor: "name", toggled: true, toggleable: undefined },
      { accessor: "hiddenInternal", toggled: true, toggleable: false },
    ] as never;
    expect(columnToggleOptions(toggles).map((toggle: { accessor: string }) => toggle.accessor)).toEqual(["id", "name"]);
  });
});
