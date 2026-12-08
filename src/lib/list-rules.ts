// list-rules.ts —— Campaign 黑白名单规则（F7 #9）。
// 规则以 JSON 数组存 campaigns.blacklist / campaigns.whitelist；点击热路径读 KV 快照。
// 匹配语义：whitelist 非空时先过白名单闸门；双方都命中时由 listMode 决定优先级
// （blacklist=黑名单优先，whitelist=白名单优先）。空/损坏配置一律不过滤（fail-open）。
// IP 规则支持 IPv4 单址与 CIDR；不做 IPv6（显式拒绝，避免静默放行）。

import { COUNTRY_CODES } from "../../shared/countries";

export type ListRuleType = "ip" | "country" | "ua" | "referrer" | "ip_class" | "sub_id_1" | "sub_id_2" | "sub_id_3";

export interface ListRule {
  type: ListRuleType;
  value: string;
}

export const LIST_RULE_TYPES: ListRuleType[] = [
  "ip",
  "country",
  "ua",
  "referrer",
  "ip_class",
  "sub_id_1",
  "sub_id_2",
  "sub_id_3",
];

/** Campaign 名单可用的 IP 分类（unclassified 不可配；功能关闭时该类型规则整体忽略）。 */
export const LIST_IP_CLASS_VALUES = ["clean", "hosting", "abuse", "vpn", "tor"] as const;

export interface ListContext {
  ip: string;
  country: string;
  ua: string;
  referrer: string;
  /** undefined = 分类不可用（功能关闭/索引缺失）→ ip_class 规则 fail-open。 */
  ipClass?: string;
  subId1?: string;
  subId2?: string;
  subId3?: string;
}

export interface CampaignLists {
  listMode: "blacklist" | "whitelist";
  blacklist: ListRule[];
  whitelist: ListRule[];
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

/** IP 规则合法性：IPv4 单址或 a.b.c.d/0..32。 */
export function isValidIpPattern(pattern: string): boolean {
  const [base, bitsRaw, extra] = pattern.split("/");
  if (extra !== undefined) return false;
  if (ipv4ToInt(base) === null) return false;
  if (bitsRaw === undefined) return true;
  if (!/^\d{1,2}$/.test(bitsRaw)) return false;
  const bits = Number(bitsRaw);
  return bits >= 0 && bits <= 32;
}

export function ipMatches(ip: string, pattern: string): boolean {
  const target = ipv4ToInt(ip);
  if (target === null) return false;
  if (!pattern.includes("/")) return ipv4ToInt(pattern) === target;
  const [base, bitsRaw] = pattern.split("/");
  const baseInt = ipv4ToInt(base);
  const bits = Number(bitsRaw);
  if (baseInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = ~((1 << (32 - bits)) - 1) >>> 0;
  return (target & mask) === (baseInt & mask);
}

/** 规则值校验；返回错误文案，null 表示合法。 */
export function ruleError(rule: ListRule): string | null {
  if (!LIST_RULE_TYPES.includes(rule.type)) return "unknown rule type";
  const v = rule.value.trim();
  if (!v) return "value is required";
  if (v.length > 256) return "value max 256 characters";
  if (rule.type === "ip" && !isValidIpPattern(v)) return "IP must be IPv4 or IPv4 CIDR";
  // #980 A3：必须为真实 ISO-3166 alpha-2 国家码（ZZ/XX 等占位不产生于 cf.country，属静默死规则，写入即拒绝）。
  if (rule.type === "country" && !COUNTRY_CODES.includes(v.toUpperCase()))
    return "country must be a valid ISO-3166 alpha-2 code";
  if (rule.type === "ip_class" && !(LIST_IP_CLASS_VALUES as readonly string[]).includes(v))
    return `IP class must be one of ${LIST_IP_CLASS_VALUES.join(", ")}`;
  return null;
}

/** 宽松解析 KV/D1 中的规则 JSON：空/损坏 → []（fail-open）。 */
export function parseListRules(raw: string | null | undefined): ListRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is ListRule =>
        r &&
        typeof r === "object" &&
        typeof r.type === "string" &&
        typeof r.value === "string" &&
        ruleError(r as ListRule) === null,
    );
  } catch {
    return [];
  }
}

export function listModeOf(raw: unknown): "blacklist" | "whitelist" {
  return raw === "whitelist" ? "whitelist" : "blacklist";
}

export function matchesRule(rule: ListRule, ctx: ListContext): boolean {
  if (!rule || typeof rule.value !== "string") return false;
  const v = rule.value.trim();
  switch (rule.type) {
    case "ip":
      return ipMatches(ctx.ip, v);
    case "country":
      return ctx.country.toUpperCase() === v.toUpperCase();
    case "ua":
      return ctx.ua.toLowerCase().includes(v.toLowerCase());
    case "referrer":
      return ctx.referrer.toLowerCase().includes(v.toLowerCase());
    case "ip_class":
      return ctx.ipClass !== undefined && ctx.ipClass === v;
    case "sub_id_1":
      return (ctx.subId1 ?? "").trim() === v;
    case "sub_id_2":
      return (ctx.subId2 ?? "").trim() === v;
    case "sub_id_3":
      return (ctx.subId3 ?? "").trim() === v;
    default:
      return false;
  }
}

/**
 * 命中判定：返回命中的规则（调用方用于 blocked_reason），未命中返回 null。
 * ip_class 规则在分类不可用时整体忽略（fail-open），避免功能关闭后白名单误拦全部流量。
 */
export function matchBlockingRule(lists: CampaignLists, ctx: ListContext): ListRule | null {
  // KV 旧快照/人工写入可能是非数组：形状不对一律视为空名单（fail-open）。
  const usable = (rules: ListRule[]): ListRule[] =>
    ctx.ipClass === undefined ? rules.filter((rule) => rule && rule.type !== "ip_class") : rules;
  const wl = usable(Array.isArray(lists.whitelist) ? lists.whitelist : []);
  const bl = usable(Array.isArray(lists.blacklist) ? lists.blacklist : []);
  if (wl.length === 0 && bl.length === 0) return null;
  const white = wl.find((r) => matchesRule(r, ctx)) ?? null;
  const black = bl.find((r) => matchesRule(r, ctx)) ?? null;
  if (wl.length === 0) return black; // 无白名单：黑名单命中即拦，list_mode 不参与
  if (!white) return { type: "ip_class", value: "" }; // 白名单闸门（未命中任何白名单规则）
  if (black) return lists.listMode !== "whitelist" ? black : null; // 双方命中时按优先级
  return null;
}

/** 命中判定：true = 拦截。ip_class 规则在分类不可用时忽略（fail-open）。 */
export function isBlocked(lists: CampaignLists, ctx: ListContext): boolean {
  return matchBlockingRule(lists, ctx) !== null;
}

/** 拦截跳转：仅允许 http(s)，非法/空返回 null（调用方回 404）。 */
export function safeBlockRedirect(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
