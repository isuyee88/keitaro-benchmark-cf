import { afterEach, describe, expect, it } from "vitest";
import { setDisplayCurrency, setDisplayMoneyDecimals } from "./display-currency";
import { setDisplayTimezone } from "./display-timezone";
import { currentFormatLocale, formatDate, formatDateTime, formatNumber } from "./display-format";
import i18n from "./i18n";
import { fmtDateTime, fmtInt, fmtMoney } from "./report";
import zhCN from "../locales/zh-CN.json";
import { formatTimezoneOption } from "../components/TimezoneSelect";

describe("timezone UTC offset label & configurable money decimals", () => {
  afterEach(() => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(2);
  });

  it("prefixes IANA timezone options with their UTC offset", () => {
    expect(formatTimezoneOption("Asia/Shanghai")).toBe("(UTC+8) Asia/Shanghai");
    expect(formatTimezoneOption("UTC")).toBe("(UTC+0) UTC");
  });

  it("formats cost and revenue with configured currency symbol and decimal places (e.g. 0.0004)", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(4);
    expect(fmtMoney(0.0004)).toBe("$0.0004");
    expect(fmtMoney(12.5)).toBe("$12.5000");

    setDisplayCurrency("EUR");
    setDisplayMoneyDecimals(5);
    expect(fmtMoney(0.00045)).toBe("€0.00045");
  });
});

describe("#1549 unified display formatting", () => {
  afterEach(async () => {
    setDisplayTimezone("UTC");
    await i18n.changeLanguage("en-US");
  });

  it("formats timestamps in the Settings → Main report timezone", () => {
    setDisplayTimezone("UTC");
    expect(formatDateTime("2026-12-06T12:00:00.000Z")).toBe("2026-12-06 12:00:00");
    setDisplayTimezone("Asia/Shanghai");
    expect(formatDateTime("2026-12-06T12:00:00.000Z")).toBe("2026-12-06 20:00:00");
    // Explicit UTC contract for callers that must not follow the display timezone.
    expect(formatDateTime("2026-12-06T12:00:00.000Z", { zone: "UTC" })).toBe("2026-12-06 12:00:00");
    setDisplayTimezone("America/Los_Angeles");
    expect(formatDate("2026-12-06T02:30:00.000Z")).toBe("2026-12-05");
  });

  it("never renders invalid or missing timestamps as real dates", () => {
    expect(formatDateTime("")).toBe("");
    expect(formatDateTime(null)).toBe("");
    expect(formatDateTime("not-a-date")).toBe("");
    expect(formatDate("2026-02-30T12:00:00Z")).toBe("");
  });

  it("keeps fmtInt / fmtDateTime on the shared display contract", () => {
    setDisplayTimezone("Asia/Shanghai");
    expect(fmtInt(1234567)).toBe("1,234,567");
    expect(fmtInt(12.6)).toBe("13");
    expect(fmtDateTime("2026-12-06T12:00:00.000Z")).toBe("2026-12-06 20:00:00");
  });

  it("formats numbers by the active i18n locale instead of the host locale", async () => {
    await i18n.changeLanguage("en-US");
    expect(currentFormatLocale()).toBe("en-US");
    expect(formatNumber(1234567.891, { maximumFractionDigits: 2 })).toBe("1,234,567.89");
    expect(fmtInt(1234567)).toBe("1,234,567");

    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    expect(currentFormatLocale()).toBe("zh-CN");
    // zh-CN grouping is identical for integers, but the locale callback must follow the UI.
    expect(formatNumber(1234567.891, { maximumFractionDigits: 2 })).toBe("1,234,567.89");
    expect(formatNumber(0.5, { style: "percent" })).toBe("50%");
    // No locale-less toLocaleString(): the helper is stable even if the host locale changes.
    expect(formatNumber(Number.NaN)).toBe("");
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe("");
  });
});
