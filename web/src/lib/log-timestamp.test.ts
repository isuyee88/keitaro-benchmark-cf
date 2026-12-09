import { describe, expect, it } from "vitest";
import { setDisplayTimezone } from "./display-timezone";
import { logDatePart } from "./log-columns";
import { fmtDateTime } from "./report";

describe("UTC log timestamps", () => {
  it.each([
    ["2026-11-10 22:58:33", "2026-11-10 22:58:33"],
    ["2026-01-01 00:30:00", "2026-01-01 00:30:00"],
    ["2026-11-10 22:58:33.123456789", "2026-11-10 22:58:33"],
    ["2026-11-10T22:58:33", "2026-11-10 22:58:33"],
    ["2026-11-10T22:58:33Z", "2026-11-10 22:58:33"],
    ["2026-11-10T22:58:33.123Z", "2026-11-10 22:58:33"],
    ["2026-12-31T23:30:00-02:00", "2027-01-01 01:30:00"],
    ["2026-01-01T00:30:00+08:00", "2025-12-31 16:30:00"],
    ["2026-11-10T23:58:33.9-00:30", "2026-11-11 00:28:33"],
    ["2024-02-29 12:00:00", "2024-02-29 12:00:00"],
    ["0099-02-01T00:00:00Z", "0099-02-01 00:00:00"],
  ])("keeps the full display and UTC date parts consistent for %s", (timestamp, expected) => {
    expect.soft(fmtDateTime(timestamp)).toBe(expected);
    expect.soft(logDatePart(timestamp, "year")).toBe(expected.slice(0, 4));
    expect.soft(logDatePart(timestamp, "month")).toBe(expected.slice(5, 7));
    expect.soft(logDatePart(timestamp, "day")).toBe(expected.slice(8, 10));
    expect.soft(logDatePart(timestamp, "hour")).toBe(expected.slice(11, 13));
  });

  it.each([
    "",
    " ",
    "invalid",
    "2026-11-10",
    "2026-02-29 12:00:00",
    "2026-02-30T12:00:00Z",
    "2026-04-31T12:00:00+08:00",
    "2026-00-10 12:00:00",
    "2026-13-10 12:00:00",
    "2026-11-00 12:00:00",
    "2026-11-32 12:00:00",
    "2026-11-10T24:00:00Z",
    "2026-11-10T22:60:00Z",
    "2026-11-10T22:58:60Z",
    "2026-11-10T22:58:33+24:00",
    "2026-11-10T22:58:33+08:60",
    "0000-01-01T00:00:00+01:00",
    "9999-12-31T23:30:00-01:00",
  ])("does not display an unavailable or invalid timestamp as a real date: %s", (timestamp) => {
    expect.soft(fmtDateTime(timestamp)).toBe("");
    for (const part of ["year", "month", "day", "hour"] as const) {
      expect.soft(logDatePart(timestamp, part)).toBe("—");
    }
  });
});

describe("fmtDateTime honors the Settings -> Main report timezone", () => {
  it("renders UTC by default and shifts to Asia/Shanghai when selected", () => {
    setDisplayTimezone("UTC");
    expect(fmtDateTime("2026-12-06T12:00:00.000Z")).toBe("2026-12-06 12:00:00");
    setDisplayTimezone("Asia/Shanghai");
    expect(fmtDateTime("2026-12-06T12:00:00.000Z")).toBe("2026-12-06 20:00:00");
    setDisplayTimezone("UTC");
  });
});
