import { describe, expect, it } from "vitest";
import { IMPORT_SAMPLE_TEXT, importTextNeedsHeaderError, parseImportText, PASTE_DEFAULT_HEADERS } from "./import-paste";
import { toImportRows, validateRows } from "./import-conversions";

describe("paste import format", () => {
  it("parses the visible sample with headers and maps all required columns", () => {
    const parsed = parseImportText(IMPORT_SAMPLE_TEXT);
    expect(parsed.headerless).toBe(false);
    expect(parsed.headers).toEqual(["click_id", "revenue", "status", "payout", "currency", "conversion_id"]);
    expect(parsed.data).toHaveLength(3);
    expect(parsed.mapping).toMatchObject({
      clickId: 0,
      revenue: 1,
      status: 2,
      payout: 3,
      currency: 4,
      conversionId: 5,
    });
    expect(importTextNeedsHeaderError(parsed)).toBeNull();
    expect(validateRows(toImportRows(parsed.data, parsed.mapping))).toEqual([]);
  });

  it("supports Excel Tab paste and semicolon CSV with Sub ID headers", () => {
    const tab = parseImportText("Sub ID\tRevenue\tStatus\tPayout\tCurrency\nclick-1\t12.5\tsale\t9\tUSD");
    expect(tab.delimiter).toBe("\t");
    expect(tab.mapping).toMatchObject({ clickId: 0, revenue: 1, status: 2, payout: 3, currency: 4 });
    expect(tab.data[0]).toEqual(["click-1", "12.5", "sale", "9", "USD"]);

    const semicolon = parseImportText("subid;amount;currency\nclick-2;8.50;EUR");
    expect(semicolon.delimiter).toBe(";");
    expect(semicolon.mapping).toMatchObject({ clickId: 0, revenue: 1, currency: 2 });
  });

  it("falls back to the documented headerless column order", () => {
    const parsed = parseImportText("click-1,12.5,sale,9,USD\nclick-2,5,sale,5,EUR");
    expect(parsed.headerless).toBe(true);
    expect(parsed.headers).toEqual([...PASTE_DEFAULT_HEADERS]);
    expect(parsed.data).toHaveLength(2);
    expect(parsed.mapping).toMatchObject({ clickId: 0, revenue: 1, status: 2, payout: 3, currency: 4 });
    expect(importTextNeedsHeaderError(parsed)).toBeNull();
  });

  it("reports empty input and header-only data instead of silently importing nothing", () => {
    expect(() => parseImportText("   \n")).toThrow("Paste at least one row");
    const headerOnly = parseImportText("click_id,revenue\n");
    expect(importTextNeedsHeaderError(headerOnly)).toContain("at least one data row");
    const missingRequired = parseImportText("status,revenue\nsale,10");
    expect(importTextNeedsHeaderError(missingRequired)).toContain("Click ID (Sub ID) and Revenue");
  });
});
