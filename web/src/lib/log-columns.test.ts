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
  "Cost",
  "Domain",
  "Domain group ID",
  "Domain group",
  "Year",
];
afterEach(() => vi.unstubAllGlobals());

describe("log selector catalogs", () => {
  it("shows collected request metadata in both logs without claiming server-side sorting", () => {
    for (const columns of [CLICK_COLUMNS, CONVERSION_COLUMNS]) {
      for (const key of ["secFetchMode", "secFetchDest", "secFetchSite"]) {
        expect(columns.find((column) => column.key === key)).toMatchObject({ key });
        expect(CLICK_SORTABLE_KEYS).not.toContain(key);
      }
    }
  });
  // 点击日志按用户 2026-11-23 / 2026-12-04 指定：不展示 X-Requested-With 及无法从点击事件采集的静态分组/联盟网络列。
  const clickPrunedLabels = new Set([
    "X-Requested-With",
    "Campaign group",
    "Landing page group",
    "Offer group",
    "Campaign group ID",
    "Offer group ID",
    "Landing group ID",
    "Aff. Network ID",
    "Domain group ID",
    "Domain group",
  ]);
  const clickExpectedLabels = expectedLabels.filter((label) => !clickPrunedLabels.has(label));
  for (const [name, columns, labels] of [
    ["clicks", CLICK_COLUMNS, clickExpectedLabels],
    ["conversions", CONVERSION_COLUMNS, expectedLabels],
  ] as const) {
    it(`${name} exposes the complete reference optional catalog with unique keys`, () => {
      expect(columns.map((c) => c.label)).toEqual(expect.arrayContaining([...labels]));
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

  it("marks collected click dimensions as available in both click and conversion logs", () => {
    for (const columns of [CLICK_COLUMNS, CONVERSION_COLUMNS]) {
      for (const key of ["osVersion", "browserVersion", "mobileOperator", "isp", "domain", "visitorCode"]) {
        const column = columns.find((c) => c.key === key)!;
        expect(column.missing).toBe(false);
      }
    }
  });

  it("drops duplicate-IP and unusable click dimensions but keeps them where they carry data", () => {
    const clickKeys = CLICK_COLUMNS.map((c) => String(c.key));
    const conversionKeys = CONVERSION_COLUMNS.map((c) => String(c.key));
    // 用户 2026-11-23：IP 1.2.*.* / IP 1.2.3.* 未采集且与 IP 列重复 → 两类日志都移除。
    for (const key of ["ipMask16", "ipMask24"]) {
      expect(clickKeys).not.toContain(key);
      expect(conversionKeys).not.toContain(key);
    }
    // X-Requested-With 在点击日志恒为 No value（直接点击不发该头）→ 点击日志移除；转化日志保留原始点击值。
    expect(clickKeys).not.toContain("requestedWith");
    expect(conversionKeys).toContain("requestedWith");
    expect(CLICK_COLUMNS.map((c) => c.label)).not.toContain("X-Requested-With");
    expect(CONVERSION_COLUMNS.map((c) => c.label)).toContain("X-Requested-With");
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

  it("derives date parts in the default UTC window and handles unavailable timestamps", () => {
    expect(logDatePart("2026-12-31T23:30:00-02:00", "year")).toBe("2027");
    expect(logDatePart("2026-12-31T23:30:00-02:00", "month")).toBe("01");
    expect(logDatePart("2026-12-31T23:30:00-02:00", "day")).toBe("01");
    expect(logDatePart("2026-12-31T23:30:00-02:00", "hour")).toBe("01");
    expect(logDatePart("", "year")).toBe("—");
    expect(logDatePart("invalid", "year")).toBe("—");
  });

  it("#1538 no log timestamp is labelled UTC while it renders in the displayed timezone", () => {
    for (const columns of [CLICK_COLUMNS, CONVERSION_COLUMNS]) {
      for (const column of columns) expect(column.label).not.toMatch(/\(UTC\)/);
    }
    expect(CONVERSION_COLUMNS.find((column) => column.key === "clickDatetime")?.label).toBe("Click date and time");
    expect(CONVERSION_COLUMNS.find((column) => column.key === "contextCapturedAt")?.label).toBe("Click captured at");
  });
});
