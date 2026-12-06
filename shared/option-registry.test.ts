// option-registry.test.ts —— #980：共享选项注册表骨架（币种 / 时区 / 国家 / 回调状态）。
import { describe, expect, it } from "vitest";
import {
  CURRENCY_CODES,
  CURRENCIES,
  isValidCurrencyCode,
  isValidIanaTimeZone,
  ianaTimeZoneIds,
  CURRENCY_PATTERN,
  COUNTRY_CODES,
  POSTBACK_STATUSES,
} from "./option-registry";

describe("option-registry (#980)", () => {
  it("币种注册表：含主要投放币种且三字母大写、无重复", () => {
    expect(CURRENCY_CODES).toContain("USD");
    expect(CURRENCY_CODES).toContain("CAD");
    expect(CURRENCY_CODES).toContain("EUR");
    expect(CURRENCY_CODES).toContain("GBP");
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCY_CODES.length);
    for (const code of CURRENCY_CODES) expect(CURRENCY_PATTERN.test(code)).toBe(true);
  });

  it("CURRENCIES 提供 code+name 且按名排序", () => {
    expect(CURRENCIES.length).toBeGreaterThan(0);
    expect(CURRENCIES.every((c) => c.code && typeof c.name === "string")).toBe(true);
    const usd = CURRENCIES.find((c) => c.code === "USD");
    expect(usd?.name).toBeTruthy();
    for (let i = 1; i < CURRENCIES.length; i++)
      expect(CURRENCIES[i - 1].name.localeCompare(CURRENCIES[i].name, "en") <= 0).toBe(true);
  });

  it("isValidCurrencyCode：接受注册表码、拒绝伪币种/小写/超长", () => {
    expect(isValidCurrencyCode("USD")).toBe(true);
    expect(isValidCurrencyCode("AAA")).toBe(false);
    expect(isValidCurrencyCode("usd")).toBe(false);
    expect(isValidCurrencyCode("USDD")).toBe(false);
    expect(isValidCurrencyCode(1)).toBe(false);
    expect(isValidCurrencyCode(null)).toBe(false);
  });

  it("时区：返回全量 IANA 且含两侧常用投放时区", () => {
    const zones = ianaTimeZoneIds();
    expect(zones).toContain("Asia/Shanghai");
    expect(zones).toContain("America/New_York");
    expect(new Set(zones).size).toBe(zones.length);
  });

  it("isValidIanaTimeZone：合法区名 true、伪区名 false、空 false", () => {
    expect(isValidIanaTimeZone("America/New_York")).toBe(true);
    expect(isValidIanaTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidIanaTimeZone("")).toBe(false);
    expect(isValidIanaTimeZone(1)).toBe(false);
  });

  it("复用既有国家与回调状态资产", () => {
    expect(COUNTRY_CODES).toContain("US");
    expect(COUNTRY_CODES).not.toContain("ZZ");
    expect(Array.isArray(POSTBACK_STATUSES)).toBe(true);
    expect(POSTBACK_STATUSES.length).toBeGreaterThan(0);
  });
});
