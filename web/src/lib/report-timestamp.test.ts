import { describe, expect, it } from "vitest";
import { fmtDateTime } from "./report";
import { logDatePart } from "./log-columns";
import { CLICK_COLUMNS, clicksToCsv, type ClickRow } from "./clicks";
import { CONVERSION_COLUMNS, conversionsToCsv, type ConversionRow } from "./conversions";

const cases = [
  ["2026-11-10 22:58:33", "2026-11-10 22:58:33"],
  ["2026-11-10T22:58:33", "2026-11-10 22:58:33"],
  ["2026-11-10 00:10:01.123456", "2026-11-10 00:10:01"],
  ["2026-11-10T00:10:01.999Z", "2026-11-10 00:10:01"],
  ["2026-11-10T00:10:01+08:00", "2026-11-09 16:10:01"],
  ["2026-12-31T23:30:00-02:00", "2027-01-01 01:30:00"],
  ["2024-02-29T00:00:00Z", "2024-02-29 00:00:00"],
] as const;

describe("#288 shared report timestamp interpretation", () => {
  it.each(cases)("formats %s in UTC and derives matching date parts", (input, expected) => {
    expect(fmtDateTime(input)).toBe(expected);
    expect(logDatePart(input, "year")).toBe(expected.slice(0, 4));
    expect(logDatePart(input, "month")).toBe(expected.slice(5, 7));
    expect(logDatePart(input, "day")).toBe(expected.slice(8, 10));
    expect(logDatePart(input, "hour")).toBe(expected.slice(11, 13));
  });

  it.each([
    "",
    "invalid",
    "2026-02-29T01:00:00Z",
    "2026-02-31 01:00:00",
    "2026-11-10T24:00:00Z",
    "2026-13-10T12:00:00Z",
    "2026-11-10T12:60:00Z",
    "2026-11-10T12:00:60Z",
    "2026-11-10T12:00:00+24:00",
    "2026-11-10",
    "11/10/2026 12:00:00",
  ])("keeps unavailable or invalid timestamp %j unavailable", (input) => {
    expect(fmtDateTime(input)).toBe("—");
    for (const part of ["year", "month", "day", "hour"] as const) expect(logDatePart(input, part)).toBe("—");
  });

  it("keeps Click and Conversion CSV timestamps aligned with their date columns", () => {
    const columns = ["year", "month", "day", "hour"];
    const clickColumns = CLICK_COLUMNS.filter((column) => ["ts", ...columns].includes(column.key));
    const conversionColumns = CONVERSION_COLUMNS.filter((column) => ["createdAt", ...columns].includes(column.key));
    const timestamp = "2026-11-10T00:10:01+08:00";
    expect(clicksToCsv([{ ts: timestamp } as ClickRow], clickColumns).split("\r\n")[1]).toBe(
      "2026-11-09 16:10:01,2026,11,09,16",
    );
    expect(conversionsToCsv([{ createdAt: timestamp } as ConversionRow], conversionColumns).split("\r\n")[1]).toBe(
      "2026-11-09 16:10:01,2026,11,09,16",
    );
  });
});
