import { describe, expect, it } from "vitest";
import { defaultVisibleColumns, ENTITY_UI } from "./entity-ui";
import { entityConfig } from "./entities";

describe("object list selectable report columns", () => {
  it.each(["campaigns", "offers", "landings", "sources", "networks"] as const)(
    "%s exposes all supported report metrics without changing defaults",
    (name) => {
      const columns = ENTITY_UI[name].columns;
      for (const metric of [
        "clicks",
        "uniques",
        "conversions",
        "cost",
        "revenue",
        "payout",
        "profit",
        "cr",
        "epc",
        "roi",
        "sales",
        "leads",
        "rejected",
        "cpc",
      ]) {
        expect(
          columns.some((column) => column.metric === metric),
          `${name}: ${metric}`,
        ).toBe(true);
      }
      expect(defaultVisibleColumns(name)).not.toContain("uniques");
      expect(defaultVisibleColumns(name)).not.toContain("reportPayout");
      expect(columns.find((column) => column.metric === "payout")?.key).toBe("reportPayout");
      expect(entityConfig(name).fields.some((field) => field.key === "reportPayout")).toBe(false);
      expect(new Set(columns.map((column) => column.key)).size).toBe(columns.length);
    },
  );

  it("preserves the current sales and network defaults", () => {
    for (const name of ["offers", "sources", "networks"] as const) {
      expect(ENTITY_UI[name].columns.find((column) => column.key === "sales")?.metric).toBe("sales");
      expect(defaultVisibleColumns(name)).toEqual(expect.arrayContaining(["sales", "leads", "rejected"]));
    }
    expect(defaultVisibleColumns("sources")).toEqual(expect.arrayContaining(["roi", "epc", "cpc"]));
    expect(defaultVisibleColumns("networks")).toContain("offers");
  });

  it("keeps entities without a reporting dimension free of invented metrics", () => {
    for (const name of ["domains", "groups", "flows"] as const) {
      expect(ENTITY_UI[name].columns.filter((column) => column.metric)).toEqual([]);
    }
  });
});
