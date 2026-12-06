// lists.test.ts —— Campaign 名单编辑器模型：解析、序列化、前端校验（F7 #9）。
import { describe, it, expect } from "vitest";

import {
  campaignListsInvalid,
  invalidRules,
  isValidIpPattern,
  parseRules,
  redirectError,
  ruleError,
  serializeRules,
} from "./lists";

describe("parseRules", () => {
  it("空/损坏/非数组 → []，未知类型丢弃", () => {
    expect(parseRules("")).toEqual([]);
    expect(parseRules(null)).toEqual([]);
    expect(parseRules("{}")).toEqual([]);
    expect(parseRules("not-json")).toEqual([]);
    expect(
      parseRules(
        JSON.stringify([
          { type: "ip", value: "1.2.3.4" },
          { type: "domain", value: "x" },
        ]),
      ),
    ).toEqual([{ type: "ip", value: "1.2.3.4" }]);
  });
});

describe("serializeRules", () => {
  it("trim 并丢弃空值；空名单输出空串", () => {
    expect(serializeRules([])).toBe("");
    expect(serializeRules([{ type: "ip", value: "  " }])).toBe("");
    expect(serializeRules([{ type: "country", value: " US " }])).toBe('[{"type":"country","value":"US"}]');
    expect(
      serializeRules([
        { type: "ua", value: "bot" },
        { type: "ip", value: "" },
      ]),
    ).toBe('[{"type":"ua","value":"bot"}]');
  });

  it("serialize → parse 往返一致", () => {
    const rules = [
      { type: "ip" as const, value: "1.2.3.0/24" },
      { type: "referrer" as const, value: "spam.example" },
    ];
    expect(parseRules(serializeRules(rules))).toEqual(rules);
  });
});

describe("规则校验", () => {
  it("IP 模式", () => {
    expect(isValidIpPattern("1.2.3.4")).toBe(true);
    expect(isValidIpPattern("1.2.3.0/24")).toBe(true);
    expect(isValidIpPattern("0.0.0.0/0")).toBe(true);
    expect(isValidIpPattern("1.2.3.4/33")).toBe(false);
    expect(isValidIpPattern("1.2.3")).toBe(false);
    expect(isValidIpPattern("999.1.1.1")).toBe(false);
    expect(isValidIpPattern("::1")).toBe(false);
  });

  it("ruleError 与后端同口径", () => {
    expect(ruleError({ type: "ip", value: "1.2.3.0/24" })).toBeNull();
    expect(ruleError({ type: "country", value: "us" })).toBeNull();
    expect(ruleError({ type: "country", value: "USA" })).toContain("2-letter");
    expect(ruleError({ type: "country", value: "ZZ" })).toContain("2-letter");
    expect(ruleError({ type: "country", value: "XK" })).toBeNull();
    expect(ruleError({ type: "ua", value: "" })).toContain("required");
    expect(ruleError({ type: "ua", value: "x".repeat(257) })).toContain("256");
    expect(ruleError({ type: "ip", value: "nope" })).toContain("IPv4");
  });

  it("invalidRules 忽略空行，只统计有值且非法的行", () => {
    expect(
      invalidRules([
        { type: "ip", value: "" },
        { type: "ip", value: "1.2.3.0/24" },
        { type: "country", value: "USA" },
      ]),
    ).toBe(1);
  });

  it("redirectError 与后端同口径：只认可解析的 http(s) URL，限长 2048", () => {
    expect(redirectError("")).toBeNull();
    expect(redirectError("https://blocked.example/x")).toBeNull();
    expect(redirectError("http://blocked.example")).toBeNull();
    expect(redirectError("javascript:alert(1)")).toContain("http(s)");
    expect(redirectError("https://")).toContain("http(s)");
    expect(redirectError("https:// /x")).toContain("http(s)");
    expect(redirectError("https://x.example/" + "a".repeat(2048))).toContain("2048");
  });

  it("campaignListsInvalid 覆盖两张名单与跳转，供父层跨 tab 判定", () => {
    expect(campaignListsInvalid("", "", "")).toBe(false);
    expect(campaignListsInvalid('[{"type":"ip","value":"1.2.3.0/24"}]', "", "")).toBe(false);
    expect(campaignListsInvalid("not-json", "", "")).toBe(false); // 损坏数据不作为阻塞项
    expect(campaignListsInvalid('[{"type":"ip","value":"bad"}]', "", "")).toBe(true);
    expect(campaignListsInvalid("", '[{"type":"country","value":"USA"}]', "")).toBe(true);
    expect(campaignListsInvalid("", "", "ftp://x")).toBe(true);
  });
});
