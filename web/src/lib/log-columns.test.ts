import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLICK_COLUMNS,
  CLICK_SORTABLE_KEYS,
  DEFAULT_CLICK_COLUMNS,
  loadVisibleColumns,
  saveVisibleColumns,
} from "./clicks";
import {
  CONVERSION_COLUMNS,
  DEFAULT_CONVERSION_COLUMNS,
  loadConversionColumns,
  saveConversionColumns,
} from "./conversions";
import { logDatePart } from "./log-columns";
import { CLICK_SORT_COLUMNS } from "../../../src/lib/clicks";

const expectedLabels = [
  "Event type",
  "Campaign",
  "Campaign group",
  "Landing page group",
  "Offer group",
  "Flow",
  "Site",
  "X-Requested-With",
  "Referrer",
  "Search engine",
  "Keyword",
  "Visitor code",
  "Campaign group ID",
  "Offer group ID",
  "Landing group ID",
  "LP ID",
  "Offer ID",
  "Aff. Network ID",
  "TS ID",
  "Ad Campaign ID",
  "External ID",
  ...Array.from({ length: 10 }, (_, i) => `Sub ID ${i + 1}`),
  "Mobile operator",
  "ISP",
  "Country",
  "Language",
  "User agent",
  "Operational system",
  "OS version",
  "Browser",
  "Browser version",
  "IP 1.2.*.*",
  "IP 1.2.3.*",
  "Cost",
  "Domain",
  "Domain group ID",
  "Domain group",
  "Year",
];

afterEach(() => vi.unstubAllGlobals());

describe("log selector catalogs", () => {
  for (const [name, columns] of [
    ["clicks", CLICK_COLUMNS],
    ["conversions", CONVERSION_COLUMNS],
  ] as const) {
    it(`${name} exposes the complete reference optional catalog with unique keys`, () => {
      expect(columns.map((c) => c.label)).toEqual(expect.arrayContaining(expectedLabels));
      expect(new Set(columns.map((c) => c.key)).size).toBe(columns.length);
    });
  }

  it("keeps defaults separate from the full catalog", () => {
    expect(DEFAULT_CLICK_COLUMNS).toHaveLength(19);
    expect(DEFAULT_CONVERSION_COLUMNS).toHaveLength(10);
    expect(CLICK_COLUMNS.length).toBeGreaterThan(DEFAULT_CLICK_COLUMNS.length);
    expect(CONVERSION_COLUMNS.length).toBeGreaterThan(DEFAULT_CONVERSION_COLUMNS.length);
  });

  it("only enables click sorting for server-supported columns", () => {
    expect(CLICK_SORTABLE_KEYS).toContain("referrer");
    expect(CLICK_SORTABLE_KEYS).toContain("cost");
    expect(CLICK_SORTABLE_KEYS).not.toContain("year");
    expect(CLICK_SORTABLE_KEYS).not.toContain("subId10");
    expect(CLICK_SORTABLE_KEYS).toEqual(expect.arrayContaining(["subId1", "subId2", "subId3", "subId4", "subId5"]));
    expect(CLICK_COLUMNS.some((column) => String(column.key) === "subId11")).toBe(false);
    expect([...CLICK_SORTABLE_KEYS].sort()).toEqual(
      Object.keys(CLICK_SORT_COLUMNS)
        .filter((key) => key !== "subId")
        .sort(),
    );
  });

  it("persists newly exposed selections and ignores stale keys", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const clickKeys = CLICK_COLUMNS.filter((c) => ["year", "referrer", "subId10"].includes(c.key)).map((c) => c.key);
    const conversionKeys = CONVERSION_COLUMNS.filter((c) => ["year", "subId10"].includes(c.key)).map((c) => c.key);
    expect(clickKeys).toHaveLength(3);
    expect(conversionKeys).toHaveLength(2);
    saveVisibleColumns(clickKeys);
    saveConversionColumns(conversionKeys);
    expect(loadVisibleColumns()).toEqual(clickKeys);
    expect(loadConversionColumns()).toEqual(conversionKeys);
    for (const [key, value] of values) values.set(key, JSON.stringify([...JSON.parse(value), "removed-column"]));
    expect(loadVisibleColumns()).toEqual(clickKeys);
    expect(loadConversionColumns()).toEqual(conversionKeys);
  });

  it("does not present uncollected dimensions as real values", () => {
    for (const columns of [CLICK_COLUMNS, CONVERSION_COLUMNS]) {
      for (const key of ["ipMask16", "osVersion"]) {
        const column = columns.find((c) => c.key === key)!;
        expect(column.missing).toBe(true);
        expect(column.value({} as never)).toBe("—");
      }
    }
  });

  it("migrates obsolete Subid selections to click identity without aliasing business Sub IDs", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify(["subId5", "subId", "createdAt", "ts", "clickId", "subId1", "subId5"]),
    });
    expect(loadVisibleColumns()).toEqual(["subId5", "clickId", "ts", "subId1"]);
    expect(loadConversionColumns()).toEqual(["subId5", "clickId", "createdAt", "subId1"]);
    for (const columns of [CLICK_COLUMNS, CONVERSION_COLUMNS]) {
      expect(columns.some((column) => String(column.key) === "subId")).toBe(false);
      const identity = columns.find((column) => column.key === "clickId")!;
      expect(identity.label).toBe("Click UUID");
      expect(identity.value({ clickId: "original-click", subId: "tracking-parameter" } as never)).toBe(
        "original-click",
      );
    }
    expect(DEFAULT_CONVERSION_COLUMNS).toContain("clickId");
  });

  it("derives UTC date parts and handles unavailable timestamps", () => {
    expect(logDatePart("2026-12-31T23:30:00-02:00", "year")).toBe("2027");
    expect(logDatePart("2026-12-31T23:30:00-02:00", "month")).toBe("01");
    expect(logDatePart("2026-12-31T23:30:00-02:00", "day")).toBe("01");
    expect(logDatePart("2026-12-31T23:30:00-02:00", "hour")).toBe("01");
    expect(logDatePart("", "year")).toBe("—");
    expect(logDatePart("invalid", "year")).toBe("—");
  });
});
