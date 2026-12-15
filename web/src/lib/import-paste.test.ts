import { describe, expect, it } from "vitest";
import { IMPORT_SAMPLE_TEXT, importTextNeedsHeaderError, parseImportText, PASTE_DEFAULT_HEADERS } from "./import-paste";
import { toImportRows, validateRows } from "./import-conversions";

describe("paste import format", () => {
  it("parses the visible sample with headers and maps all required columns", () => {
    const parsed = parseImportText(IMPORT_SAMPLE_TEXT);
    expect(parsed.headerless).toBe(false);
    expect(parsed.headers).toEqual(["conversion_id", "click_id", "status", "revenue", "payout", "cost", "currency"]);
    expect(parsed.data).toHaveLength(3);
    expect(parsed.mapping).toMatchObject({ conversionId: 0, clickId: 1, status: 2, revenue: 3, payout: 4 });
    expect(importTextNeedsHeaderError(parsed)).toBeNull();
    expect(validateRows(toImportRows(parsed.data, parsed.mapping))).toEqual([]);
  });

  it("supports Excel Tab paste and semicolon CSV with Sub ID headers", () => {
    const tab = parseImportText(
      "Conversion ID\tSub ID\tStatus\tRevenue\tPayout\tCurrency\nc1\tclick-1\tsale\t12.5\t9\tUSD",
    );
    expect(tab.delimiter).toBe("\t");
    expect(tab.mapping).toMatchObject({ conversionId: 0, clickId: 1 });
    expect(tab.data[0]).toEqual(["c1", "click-1", "sale", "12.5", "9", "USD"]);

    const semicolon = parseImportText("conversion_id;subid;amount;currency\nc2;click-2;8,50;EUR");
    expect(semicolon.delimiter).toBe(";");
    expect(semicolon.mapping).toMatchObject({ conversionId: 0, clickId: 1, revenue: 2, currency: 3 });
  });

  it("falls back to the documented headerless column order", () => {
    const parsed = parseImportText("c1,click-1,sale,12.5,9,USD\nc2,click-2,sale,5,5,EUR");
    expect(parsed.headerless).toBe(true);
    expect(parsed.headers).toEqual([...PASTE_DEFAULT_HEADERS]);
    expect(parsed.data).toHaveLength(2);
    expect(importTextNeedsHeaderError(parsed)).toBeNull();
  });

  it("reports empty input and header-only data instead of silently importing nothing", () => {
    expect(() => parseImportText("   \n")).toThrow("Paste at least one row");
    const headerOnly = parseImportText("conversion_id,click_id\n");
    expect(importTextNeedsHeaderError(headerOnly)).toContain("at least one data row");
    const missingRequired = parseImportText("status,revenue\nsale,10");
    expect(importTextNeedsHeaderError(missingRequired)).toContain("Conversion ID and Click ID");
  });
});
