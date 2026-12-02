import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";

import MetricCell from "../components/MetricCell";
import StatusBadge from "../components/StatusBadge";
import TcDataTable from "../components/TcDataTable";
import { MANTINE_THEME } from "./mantine-theme";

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
    expect(withTheme(createElement(StatusBadge, { state: "archived" }))).toContain("gray");
    expect(withTheme(createElement(StatusBadge, { state: "" }))).toContain("blue");
  });
});

describe("TcDataTable (#676 primitive)", () => {
  it("renders rows and the column headers", () => {
    const columns = [
      { accessor: "id", title: "ID", render: (row: { id: string }) => row.id },
      { accessor: "name", title: "Name", render: (row: { name: string }) => row.name },
    ] as never;
    const rows = [
      { id: "1", name: "Alpha" },
      { id: "2", name: "Beta" },
    ] as never;
    const html = withTheme(
      createElement(
        TcDataTable as never,
        {
          rows,
          columns,
          getKey: (r: { id: string }) => r.id,
          emptyText: "No data",
          testId: "tc-demo",
        } as never,
      ),
    );
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    expect(html).toContain("ID");
  });
});
