// list-rules.test.ts —— F7 #9 黑白名单规则：IP/CIDR、匹配语义、模式优先级、fail-open。
import { describe, it, expect } from "vitest";

import {
  ipMatches,
  isBlocked,
  isValidIpPattern,
  listModeOf,
  matchesRule,
  parseListRules,
  ruleError,
  safeBlockRedirect,
  type ListContext,
  type ListRule,
} from "./list-rules";

const ctx = (over: Partial<ListContext> = {}): ListContext => ({
  ip: "1.2.3.4",
  country: "US",
  ua: "Mozilla/5.0",
  referrer: "https://google.com/search",
  ...over,
});

const rule = (type: ListRule["type"], value: string): ListRule => ({ type, value });

describe("IP 规则解析与匹配", () => {
  it.each([
    ["1.2.3.4", true],
    ["1.2.3.0/24", true],
    ["0.0.0.0/0", true],
    ["255.255.255.255/32", true],
    ["1.2.3", false],
    ["256.1.1.1", false],
    ["1.2.3.4/33", false],
    ["1.2.3.4/-1", false],
    ["1.2.3.4/24/1", false],
    ["::1", false],
    ["", false],
  ])("isValidIpPattern(%s) → %s", (value, expected) => {
    expect(isValidIpPattern(value)).toBe(expected);
  });

  it("单址按字符串精确匹配，CIDR 按掩码匹配", () => {
    expect(ipMatches("1.2.3.4", "1.2.3.4")).toBe(true);
    expect(ipMatches("1.2.3.5", "1.2.3.4")).toBe(false);
    expect(ipMatches("1.2.3.200", "1.2.3.0/24")).toBe(true);
    expect(ipMatches("1.2.4.1", "1.2.3.0/24")).toBe(false);
    expect(ipMatches("1.2.3.4", "1.2.3.4/32")).toBe(true);
    expect(ipMatches("1.2.3.5", "1.2.3.4/32")).toBe(false);
    expect(ipMatches("8.8.8.8", "0.0.0.0/0")).toBe(true);
  });

  it("客户端 IP 非 IPv4 时一律不命中（不误拦）", () => {
    expect(ipMatches("2001:db8::1", "1.2.3.0/24")).toBe(false);
    expect(ipMatches("", "1.2.3.4")).toBe(false);
  });
});

describe("规则校验", () => {
  it("类型/空值/长度/国家码", () => {
    expect(ruleError(rule("ip", "1.2.3.0/24"))).toBeNull();
    expect(ruleError(rule("country", "cn"))).toBeNull();
    expect(ruleError(rule("ua", "AnyValue"))).toBeNull();
    expect(ruleError(rule("referrer", "spam.example"))).toBeNull();
    expect(ruleError({ type: "domain" as never, value: "x" })).toContain("unknown");
    expect(ruleError(rule("ua", "   "))).toContain("required");
    expect(ruleError(rule("ua", "x".repeat(257)))).toContain("256");
    expect(ruleError(rule("country", "USA"))).toContain("alpha-2");
    // #980 A3：真实 ISO-3166 校验——占位/伪码拒绝，合法码（含 XK）放行
    expect(ruleError(rule("country", "ZZ"))).toContain("alpha-2");
    expect(ruleError(rule("country", "XX"))).toContain("alpha-2");
    expect(ruleError(rule("country", "XK"))).toBeNull();
    expect(ruleError(rule("country", "BL"))).toBeNull();
    expect(ruleError(rule("ip", "not-an-ip"))).toContain("IPv4");
  });
});

describe("parseListRules fail-open", () => {
  it("空/损坏/非数组 → []；混合数组只保留合法项", () => {
    expect(parseListRules(null)).toEqual([]);
    expect(parseListRules("")).toEqual([]);
    expect(parseListRules("not-json")).toEqual([]);
    expect(parseListRules('{"type":"ip","value":"1.2.3.4"}')).toEqual([]);
    expect(
      parseListRules(
        JSON.stringify([rule("ip", "1.2.3.4"), { type: "ip", value: "bad" }, { type: "ua" }, rule("country", "CN")]),
      ),
    ).toEqual([rule("ip", "1.2.3.4"), rule("country", "CN")]);
  });

  it("listModeOf 只认 whitelist，其余回退 blacklist", () => {
    expect(listModeOf("whitelist")).toBe("whitelist");
    expect(listModeOf("blacklist")).toBe("blacklist");
    expect(listModeOf(null)).toBe("blacklist");
    expect(listModeOf("WHITELIST")).toBe("blacklist");
  });
});

describe("matchesRule", () => {
  it("国家大小写不敏感；UA/来源为大小写不敏感子串", () => {
    expect(matchesRule(rule("country", "us"), ctx({ country: "US" }))).toBe(true);
    expect(matchesRule(rule("country", "CN"), ctx())).toBe(false);
    expect(matchesRule(rule("ua", "googlebot"), ctx({ ua: "Mozilla/5.0 Googlebot/2.1" }))).toBe(true);
    expect(matchesRule(rule("referrer", "spam.example"), ctx({ referrer: "https://SPAM.example/x" }))).toBe(true);
    expect(matchesRule(rule("referrer", "spam.example"), ctx({ referrer: "" }))).toBe(false);
  });
});

describe("isBlocked 模式优先级", () => {
  const lists = (over: Partial<Parameters<typeof isBlocked>[0]> = {}) => ({
    listMode: "blacklist" as const,
    blacklist: [] as ListRule[],
    whitelist: [] as ListRule[],
    ...over,
  });

  it("两名单都为空 → 不过滤", () => {
    expect(isBlocked(lists(), ctx())).toBe(false);
  });

  it("黑名单命中 → 拦截；未命中 → 放行", () => {
    const l = lists({ blacklist: [rule("ip", "1.2.3.0/24")] });
    expect(isBlocked(l, ctx())).toBe(true);
    expect(isBlocked(l, ctx({ ip: "9.9.9.9" }))).toBe(false);
  });

  it("白名单非空：不在白名单一律拦截（与 listMode 无关）", () => {
    const l = lists({ listMode: "blacklist", whitelist: [rule("country", "US")] });
    expect(isBlocked(l, ctx({ country: "US" }))).toBe(false);
    expect(isBlocked(l, ctx({ country: "CN" }))).toBe(true);
  });

  it("白名单为空：黑名单命中即拦，list_mode 不参与", () => {
    const l = lists({ listMode: "whitelist", blacklist: [rule("ua", "bot")] });
    expect(isBlocked(l, ctx({ ua: "Mozilla bot" }))).toBe(true);
    expect(isBlocked(l, ctx({ ua: "Mozilla" }))).toBe(false);
  });

  it("形状损坏（非数组/空项）按空规则处理，不抛错", () => {
    const broken = { listMode: "blacklist", blacklist: "oops", whitelist: { a: 1 } } as never;
    expect(isBlocked(broken, ctx())).toBe(false);
    expect(isBlocked(lists({ blacklist: [null as never, rule("country", "CN")] }), ctx({ country: "CN" }))).toBe(true);
  });

  it("双方都命中：blacklist 模式拦截，whitelist 模式放行", () => {
    const base = { blacklist: [rule("ua", "bot")], whitelist: [rule("country", "US")] };
    const c = ctx({ ua: "Mozilla bot", country: "US" });
    expect(isBlocked(lists({ ...base, listMode: "blacklist" }), c)).toBe(true);
    expect(isBlocked(lists({ ...base, listMode: "whitelist" }), c)).toBe(false);
  });

  it("白名单命中 + 黑名单未命中 → 放行", () => {
    const l = lists({ whitelist: [rule("country", "US")], blacklist: [rule("country", "CN")] });
    expect(isBlocked(l, ctx({ country: "US" }))).toBe(false);
  });
});

describe("ip_class rules", () => {
  const lists = (over: Partial<Parameters<typeof isBlocked>[0]> = {}) => ({
    listMode: "blacklist" as const,
    blacklist: [],
    whitelist: [],
    ...over,
  });

  it("blocks the configured class only", () => {
    const l = lists({ blacklist: [rule("ip_class", "vpn")] });
    expect(isBlocked(l, ctx({ ipClass: "vpn" }))).toBe(true);
    expect(isBlocked(l, ctx({ ipClass: "tor" }))).toBe(false);
    expect(isBlocked(l, ctx({ ipClass: "clean" }))).toBe(false);
  });

  it("ignores ip_class rules when classification is unavailable (fail-open)", () => {
    const l = lists({ blacklist: [rule("ip_class", "vpn")] });
    expect(isBlocked(l, ctx({ ipClass: undefined }))).toBe(false);
    const white = lists({ whitelist: [rule("ip_class", "clean")], blacklist: [rule("country", "CN")] });
    // 分类不可用时白名单里的 ip_class 规则被忽略；空白名单语义 → 只看黑名单。
    expect(isBlocked(white, ctx({ country: "US", ipClass: undefined }))).toBe(false);
    expect(isBlocked(white, ctx({ country: "CN", ipClass: undefined }))).toBe(true);
  });

  it("validates the class value", () => {
    expect(ruleError(rule("ip_class", "vpn"))).toBeNull();
    expect(ruleError(rule("ip_class", "unclassified"))).toBeTruthy();
    expect(ruleError(rule("ip_class", "VPN"))).toBeTruthy();
  });
});

describe("safeBlockRedirect", () => {
  it("只放行 http(s) 绝对 URL，其余返回 null", () => {
    expect(safeBlockRedirect("https://blocked.example/x")).toBe("https://blocked.example/x");
    expect(safeBlockRedirect("http://blocked.example")).toBe("http://blocked.example/");
    expect(safeBlockRedirect("  https://blocked.example  ")).toBe("https://blocked.example/");
    expect(safeBlockRedirect("javascript:alert(1)")).toBeNull();
    expect(safeBlockRedirect("ftp://blocked.example")).toBeNull();
    expect(safeBlockRedirect("/relative")).toBeNull();
    expect(safeBlockRedirect("")).toBeNull();
    expect(safeBlockRedirect(null)).toBeNull();
    expect(safeBlockRedirect(42)).toBeNull();
  });
});
