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
  DEVICE_TYPES,
  OS_TYPES,
  BROWSER_TYPES,
  IP_CLASS_OPTIONS,
  isDevice,
  isOs,
  isBrowser,
  isIpClassValue,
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

describe("option-registry 维度值域 (#931/#981/#982)", () => {
  it("设备/OS/浏览器/ip_class 值域非空且含 'other' 兜底", () => {
    expect(DEVICE_TYPES).toContain("other");
    expect(OS_TYPES).toContain("other");
    expect(BROWSER_TYPES).toContain("other");
    expect(IP_CLASS_OPTIONS).toContain("tor");
    expect(new Set(IP_CLASS_OPTIONS).size).toBe(IP_CLASS_OPTIONS.length);
  });

  it("维度校验助手：合法成员 true、未知/非串 false", () => {
    expect(isDevice("mobile")).toBe(true);
    expect(isDevice("xr")).toBe(false);
    expect(isOs("ios")).toBe(true);
    expect(isOs("linux")).toBe(true);
    expect(isBrowser("chrome")).toBe(true);
    expect(isBrowser("ie")).toBe(false);
    expect(isIpClassValue("vpn")).toBe(true);
    expect(isIpClassValue("unclassified")).toBe(false);
    expect(isDevice(1)).toBe(false);
    expect(isOs(null)).toBe(false);
  });
});
