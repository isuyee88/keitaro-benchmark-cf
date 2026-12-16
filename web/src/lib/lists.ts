// lists.ts（web）—— Campaign 黑白名单编辑器的规则模型与前端校验（F7 #9）。
// 规则最终以 JSON 字符串提交到 campaigns.blacklist / whitelist；后端仍是唯一真源校验。
// 本文件只做同口径的前端预校验，让错误在保存前可见。

import { COUNTRY_CODES } from "../../../shared/countries";

export type ListRuleType = "ip" | "country" | "ua" | "referrer" | "ip_class" | "sub_id_1" | "sub_id_2" | "sub_id_3";

export interface ListRule {
  type: ListRuleType;
  value: string;
}

export const LIST_TYPES: Array<{ value: ListRuleType; label: string; placeholder: string }> = [
  { value: "ip", label: "IP / CIDR", placeholder: "1.2.3.4 or 1.2.3.0/24" },
  { value: "country", label: "Country", placeholder: "US" },
  { value: "ua", label: "User agent contains", placeholder: "bot" },
  { value: "referrer", label: "Referrer contains", placeholder: "spam.example" },
  { value: "ip_class", label: "IP class", placeholder: "vpn" },
  { value: "sub_id_1", label: "Sub ID 1 (Zone ID)", placeholder: "1204" },
  { value: "sub_id_2", label: "Sub ID 2", placeholder: "sub2_value" },
  { value: "sub_id_3", label: "Sub ID 3 (Publisher)", placeholder: "1322451" },
];

/** 与后端 LIST_IP_CLASS_VALUES 同口径；unclassified 不可配（不可用=规则整体忽略）。 */
export const LIST_IP_CLASS_VALUES = ["clean", "hosting", "abuse", "vpn", "tor"] as const;

export type ListLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function listError(
  t: ListLabelResolver | undefined,
  key: string,
  english: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`campaignLists.error.${key}`, english, values ?? {}) : english;
}

const LIST_RULE_TYPES = LIST_TYPES.map((t) => t.value);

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

export function isValidIpPattern(pattern: string): boolean {
  const [base, bitsRaw, extra] = pattern.split("/");
  if (extra !== undefined) return false;
  if (ipv4ToInt(base) === null) return false;
  if (bitsRaw === undefined) return true;
  if (!/^\d{1,2}$/.test(bitsRaw)) return false;
  const bits = Number(bitsRaw);
  return bits >= 0 && bits <= 32;
}

/** 规则值校验；返回错误文案，null 表示合法（与后端 list-rules.ruleError 同口径）。 */
export function ruleError(rule: ListRule, t?: ListLabelResolver): string | null {
  if (!LIST_RULE_TYPES.includes(rule.type)) return listError(t, "chooseType", "Choose a rule type");
  const v = rule.value.trim();
  if (!v) return listError(t, "valueRequired", "Value is required");
  if (v.length > 256) return listError(t, "valueMax", "Value max 256 characters");
  if (rule.type === "ip" && !isValidIpPattern(v)) return listError(t, "ip", "Use IPv4 or IPv4 CIDR (a.b.c.d/0-32)");
  if (rule.type === "country" && !COUNTRY_CODES.includes(v.toUpperCase()))
    return listError(t, "country", "Use a valid 2-letter ISO-3166 country code");
  if (rule.type === "ip_class" && !(LIST_IP_CLASS_VALUES as readonly string[]).includes(v))
    return listError(t, "ipClass", `Use one of ${LIST_IP_CLASS_VALUES.join(", ")}`, {
      values: LIST_IP_CLASS_VALUES.join(", "),
    });
  return null;
}

/** 宽松解析已存 JSON：非法项丢弃，避免历史脏数据拖垮编辑器。 */
export function parseRules(raw: unknown): ListRule[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is ListRule =>
        r && typeof r === "object" && LIST_RULE_TYPES.includes(r.type) && typeof r.value === "string",
    );
  } catch {
    return [];
  }
}

export type ListRulesParseResult = { ok: true; rules: ListRule[] } | { ok: false; raw: string; reason: string };

export type ListRepairResolver = (key: string, defaultValue: string) => string;

function repairReason(t: ListRepairResolver | undefined, key: string, fallback: string): string {
  return t ? t(`campaignLists.repair.${key}`, fallback) : fallback;
}

/**
 * #1540/F-FORM-03：结构化读取「区分合法空值与无法还原的存量」。
 * parseRules 的宽松语义保留给 campaignListsInvalid/运行时兼容；编辑器用本函数进入 repair 态，
 * 原样保留文本而不是把未知/损坏规则静默丢掉。
 */
export function parseRulesResult(raw: unknown, t?: ListRepairResolver): ListRulesParseResult {
  const text = typeof raw === "string" ? raw : "";
  if (!text.trim()) return { ok: true, rules: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, raw: text, reason: repairReason(t, "invalidJson", "Saved list JSON is invalid.") };
  }
  if (!Array.isArray(parsed))
    return { ok: false, raw: text, reason: repairReason(t, "notArray", "Saved list JSON must be an array.") };
  const rules: ListRule[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return {
        ok: false,
        raw: text,
        reason: repairReason(t, "unreadable", "Saved list JSON contains entries this editor cannot read."),
      };
    const candidate = entry as Record<string, unknown>;
    if (!LIST_RULE_TYPES.includes(candidate.type as ListRuleType) || typeof candidate.value !== "string")
      return {
        ok: false,
        raw: text,
        reason: repairReason(t, "unknownTypes", "Saved list JSON contains unknown rule types or values."),
      };
    rules.push({ type: candidate.type as ListRuleType, value: candidate.value });
  }
  return { ok: true, rules };
}

/** 序列化：去掉空值并 trim；空名单返回 ""（提交时由 fieldValue 转 null）。 */
export function serializeRules(rules: ListRule[]): string {
  const clean = rules.map((r) => ({ type: r.type, value: r.value.trim() })).filter((r) => r.value !== "");
  return clean.length ? JSON.stringify(clean) : "";
}

export function invalidRules(rules: ListRule[]): number {
  return rules.filter((r) => r.value.trim() !== "" && ruleError(r) !== null).length;
}

/** 拦截跳转 URL 校验：与后端 safeBlockRedirect 同口径（真实 URL 解析 + http(s)）。 */
export function redirectError(value: string, t?: ListLabelResolver): string | null {
  const v = value.trim();
  if (!v) return null;
  if (v.length > 2048) return listError(t, "urlMax", "URL max 2048 characters");
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:"
      ? null
      : listError(t, "urlScheme", "Use an http(s):// URL");
  } catch {
    return listError(t, "urlScheme", "Use an http(s):// URL");
  }
}

/** 父层在任意 tab 都能判定的整组有效性（不依赖 Lists 面板挂载）。 */
export function campaignListsInvalid(blacklist: unknown, whitelist: unknown, blockRedirect: unknown): boolean {
  return (
    invalidRules(parseRules(blacklist)) + invalidRules(parseRules(whitelist)) > 0 ||
    redirectError(typeof blockRedirect === "string" ? blockRedirect : "") !== null
  );
}
