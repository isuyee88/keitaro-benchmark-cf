/**
 * @module lib/runtime-settings-parsers
 * Zero-dependency section parsers for `src/lib/runtime-settings.ts` (BUNDLE-2b).
 * Mirrors `settings.ts` Zod section semantics without pulling `zod` into Worker A hot paths.
 */
import { BOT_SETTINGS_BYTE_LIMIT, BOT_UA_RULE_LIMIT, validateUaRules } from "../../shared/bot-ua";
import { CUSTOM_METRIC_MAX_LENGTH, HIGHLIGHT_RULES_MAX, formulaError } from "../../shared/custom-metrics";
import { parseFlowFilters } from "../../shared/flow-filters";
import type { IpReputationSettings } from "../../shared/ip-reputation";
import type { MiddlewareRoutingRule, MiddlewareVariant } from "../../shared/middleware-routing";
import { isValidMiddlewareTemplate } from "./redirection-middleware";
import {
  ALIAS_KEYS,
  CONSENT_MODES,
  DEFAULT_ALIAS_VALUES,
  IP_MODES,
  normalizeAliasList,
  type BotSettings,
  type BotUaRule,
  type ConsentMode,
  type ConversionType,
  type IpMode,
  type MainSettings,
  type PostbackAliases,
  type PrivacySettings,
  type RuntimeCustomMetric,
  type SystemSettings,
} from "./settings-defaults";

const LANDING_PATH_RE = /^[A-Za-z0-9/_-]+$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const UA_RULE_ID_RE = /^[A-Za-z0-9:_-]{1,100}$/;
const SETS = {
  uaMatch: new Set(["exact", "prefix", "contains"]),
  proxyClass: new Set(["tor", "vpn", "hosting", "abuse"]),
  ipMode: new Set<string>(IP_MODES),
  consentMode: new Set<string>(CONSENT_MODES),
  evidenceMode: new Set(["shadow", "enforce"]),
  reportDisplay: new Set(["tree", "table"]),
  reportDate: new Set(["click", "conversion"]),
  capacity: new Set(["increase", "decrease", "ignore"]),
  metricFormat: new Set(["number", "money", "percent"]),
  highlightOp: new Set(["<", "<=", ">", ">="]),
  highlightTone: new Set(["neg", "pos"]),
  variantMode: new Set(["hosted_jump", "redirect_302", "landing_page", "action"]),
  actionType: new Set(["show_404", "do_nothing", "show_html", "show_text"]),
};

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const hasNullValue = (obj: Record<string, unknown>): boolean => Object.values(obj).some((v) => v === null);

function readBool(obj: Record<string, unknown>, key: string, def: boolean): boolean | null {
  const v = obj[key];
  return v === undefined ? def : typeof v === "boolean" ? v : null;
}

function readInt(obj: Record<string, unknown>, key: string, min: number, max: number, def: number): number | null {
  const v = obj[key];
  if (v === undefined) return def;
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

function readStr(obj: Record<string, unknown>, key: string, maxLen: number, def: string): string | null {
  const v = obj[key];
  return v === undefined ? def : typeof v === "string" && v.length <= maxLen ? v : null;
}

function readTrimmedStr(
  obj: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  def?: string,
): string | null {
  const v = obj[key];
  if (v === undefined) return def ?? null;
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max ? t : null;
}

function readNullableStr(raw: unknown, maxLen: number, trim = false): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const val = trim ? raw.trim() : raw;
  return val.length <= maxLen ? val : undefined;
}

function readEnum<T extends string>(obj: Record<string, unknown>, key: string, allowed: Set<string>, def: T): T | null {
  const v = obj[key];
  return v === undefined ? def : typeof v === "string" && allowed.has(v) ? (v as T) : null;
}

function readTrimmedStrArray(raw: unknown, maxItems: number, maxLen: number, def: string[]): string[] | null {
  if (raw === undefined) return [...def];
  if (!Array.isArray(raw) || raw.length > maxItems) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const t = item.trim();
    if (t.length < 1 || t.length > maxLen) return null;
    out.push(t);
  }
  return out;
}

export function validIanaZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function parseAliasesObj(raw: unknown): Record<string, string> | null {
  if (raw === undefined) return { ...DEFAULT_ALIAS_VALUES };
  if (!isRecord(raw)) return null;
  const out: Record<string, string> = {};
  for (const key of ALIAS_KEYS) {
    const val = readStr(raw, key, 500, "");
    if (val === null) return null;
    out[key] = normalizeAliasList(val);
  }
  return out;
}

function readNullableActionType(raw: unknown): MiddlewareVariant["actionType"] | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" && SETS.actionType.has(raw) ? (raw as MiddlewareVariant["actionType"]) : undefined;
}

function parseMiddlewareVariant(raw: unknown): MiddlewareVariant | null {
  if (!isRecord(raw)) return null;
  const id = readStr(raw, "id", 64, "v1");
  const name = readTrimmedStr(raw, "name", 0, 100, "Variant");
  const weight = readInt(raw, "weight", 0, 10000, 100);
  const mode = readEnum<MiddlewareVariant["mode"]>(raw, "mode", SETS.variantMode, "hosted_jump");
  const landingId = readNullableStr(raw.landingId, 64, true);
  const html = readNullableStr(raw.html, 524_288);
  const actionType = readNullableActionType(raw.actionType);
  const actionPayload = readNullableStr(raw.actionPayload, 65_536);
  if (!id || name === null || weight === null || mode === null) return null;
  if (landingId === undefined || html === undefined || actionType === undefined || actionPayload === undefined)
    return null;
  return { id, name, weight, mode, landingId, html, actionType, actionPayload };
}

function parseMiddlewareRule(item: unknown): MiddlewareRoutingRule | null {
  if (!isRecord(item) || !Array.isArray(item.variants) || item.variants.length < 1 || item.variants.length > 20)
    return null;
  const id = readStr(item, "id", 64, "r1");
  const name = readTrimmedStr(item, "name", 0, 120, "Rule");
  const enabled = readBool(item, "enabled", true);
  const filters = readStr(item, "filters", 32_768, "");
  if (!id || name === null || enabled === null || filters === null) return null;
  if (filters !== "" && !parseFlowFilters(filters).ok) return null;
  const variants: MiddlewareVariant[] = [];
  for (const v of item.variants) {
    const parsed = parseMiddlewareVariant(v);
    if (!parsed) return null;
    variants.push(parsed);
  }
  return { id, name, enabled, filters, variants };
}

function parseMiddlewareRules(raw: unknown): MiddlewareRoutingRule[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 30) return null;
  const out: MiddlewareRoutingRule[] = [];
  for (const item of raw) {
    const rule = parseMiddlewareRule(item);
    if (!rule) return null;
    out.push(rule);
  }
  return out;
}

export function parseMainSettingsSection(raw: unknown, fallback: MainSettings): MainSettings {
  if (!isRecord(raw)) return fallback;
  const landingPath = readTrimmedStr(raw, "landingPath", 1, 200, "lander");
  const currency = readTrimmedStr(raw, "currency", 3, 3, "USD");
  const reportTimezone = readTrimmedStr(raw, "reportTimezone", 1, 64, "Asia/Shanghai");
  const mwUrl = readTrimmedStr(raw, "redirectionMiddlewareUrl", 0, 2048, "");
  if (!landingPath || !LANDING_PATH_RE.test(landingPath) || !currency || !CURRENCY_RE.test(currency)) return fallback;
  if (!reportTimezone || !validIanaZone(reportTimezone) || mwUrl === null || !isValidMiddlewareTemplate(mwUrl))
    return fallback;
  const fields = {
    moneyDecimals: readInt(raw, "moneyDecimals", 0, 6, 2),
    s2sTimeoutSeconds: readInt(raw, "s2sTimeoutSeconds", 1, 600, 5),
    attributionWindowMinutes: readInt(raw, "attributionWindowMinutes", 1, 129600, 10080),
    autosave: readBool(raw, "autosave", false),
    adminByIp: readBool(raw, "adminByIp", true),
    trackingCookies: readBool(raw, "trackingCookies", true),
    phpLandings: readBool(raw, "phpLandings", true),
    ignorePrefetch: readBool(raw, "ignorePrefetch", true),
    middlewareAllowedHosts: readStr(raw, "middlewareAllowedHosts", 4000, ""),
    middlewareRoutingRules: parseMiddlewareRules(raw.middlewareRoutingRules),
    aliases: parseAliasesObj(raw.aliases),
  };
  if (hasNullValue(fields)) return fallback;
  return {
    landingPath,
    currency,
    reportTimezone,
    redirectionMiddlewareUrl: mwUrl,
    ...(fields as Omit<MainSettings, "landingPath" | "currency" | "reportTimezone" | "redirectionMiddlewareUrl">),
  };
}

function readRequiredStr(obj: Record<string, unknown>, key: string, min: number, max: number): string | null {
  const v = obj[key];
  return typeof v === "string" && v.length >= min && v.length <= max ? v : null;
}

function parseUaRule(item: unknown): BotUaRule | null {
  if (!isRecord(item)) return null;
  const fields = {
    id: typeof item.id === "string" && UA_RULE_ID_RE.test(item.id) ? item.id : null,
    pattern: readRequiredStr(item, "pattern", 1, 256),
    match: typeof item.match === "string" && SETS.uaMatch.has(item.match) ? (item.match as BotUaRule["match"]) : null,
    enabled: typeof item.enabled === "boolean" ? item.enabled : null,
    category: readRequiredStr(item, "category", 0, 100),
    source: readRequiredStr(item, "source", 0, 160),
    comment: readRequiredStr(item, "comment", 0, 500),
  };
  return hasNullValue(fields) ? null : (fields as BotUaRule);
}

function parseUaRulesList(raw: unknown): BotUaRule[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > BOT_UA_RULE_LIMIT) return null;
  const rules: BotUaRule[] = [];
  for (const item of raw) {
    const rule = parseUaRule(item);
    if (!rule) return null;
    rules.push(rule);
  }
  return validateUaRules(rules) ? null : rules;
}

export function parseBotSettingsSection(raw: unknown, fallback: BotSettings): BotSettings {
  if (!isRecord(raw)) return fallback;
  const fields = {
    enableUserAgentList: readBool(raw, "enableUserAgentList", true),
    enableIpList: readBool(raw, "enableIpList", true),
    emptyUaAsBot: readBool(raw, "emptyUaAsBot", false),
    skipBotCost: readBool(raw, "skipBotCost", false),
    extraIpList: readStr(raw, "extraIpList", 20000, ""),
    extraSignatures: readStr(raw, "extraSignatures", 20000, ""),
    uaRules: parseUaRulesList(raw.uaRules),
    enableDatacenterAsnList: readBool(raw, "enableDatacenterAsnList", false),
    customAsnList: readStr(raw, "customAsnList", 20000, ""),
    enableTrustedBotList: readBool(raw, "enableTrustedBotList", false),
    trustedAsnList: readStr(raw, "trustedAsnList", 20000, ""),
    trustedIpList: readStr(raw, "trustedIpList", 20000, ""),
    evidenceMode: readEnum<BotSettings["evidenceMode"]>(raw, "evidenceMode", SETS.evidenceMode, "shadow"),
    evidenceThreshold: readInt(raw, "evidenceThreshold", 1, 100, 70),
  };
  if (hasNullValue(fields)) return fallback;
  const result = fields as BotSettings;
  return new TextEncoder().encode(JSON.stringify(result)).length > BOT_SETTINGS_BYTE_LIMIT ? fallback : result;
}

export function parseIpReputationSection(raw: unknown, fallback: IpReputationSettings): IpReputationSettings {
  if (!isRecord(raw)) return fallback;
  const fields = {
    enabled: readBool(raw, "enabled", fallback.enabled),
    useTrustedLists: readBool(raw, "useTrustedLists", fallback.useTrustedLists),
    observeOnly: readBool(raw, "observeOnly", fallback.observeOnly),
  };
  if (hasNullValue(fields)) return fallback;
  let proxyClasses = [...fallback.proxyClasses];
  if (raw.proxyClasses !== undefined) {
    if (!Array.isArray(raw.proxyClasses) || raw.proxyClasses.length < 1) return fallback;
    if (!raw.proxyClasses.every((c) => typeof c === "string" && SETS.proxyClass.has(c))) return fallback;
    proxyClasses = raw.proxyClasses as IpReputationSettings["proxyClasses"];
  }
  return { ...(fields as Pick<IpReputationSettings, "enabled" | "useTrustedLists" | "observeOnly">), proxyClasses };
}

export function parseSystemSettingsSection(raw: unknown, fallback: SystemSettings): SystemSettings {
  if (!isRecord(raw)) return fallback;
  const fields = {
    auditLogRetentionDays: readInt(raw, "auditLogRetentionDays", 0, 3650, 7),
    lpTokenMinutes: readInt(raw, "lpTokenMinutes", 0, 100000, 1440),
    archiveRetentionDays: readInt(raw, "archiveRetentionDays", 0, 3650, 60),
    reportDisplay: readEnum<SystemSettings["reportDisplay"]>(raw, "reportDisplay", SETS.reportDisplay, "tree"),
    reportConversionDate: readEnum<SystemSettings["reportConversionDate"]>(
      raw,
      "reportConversionDate",
      SETS.reportDate,
      "click",
    ),
    statsEnabled: readBool(raw, "statsEnabled", true),
    statsRetentionDays: readInt(raw, "statsRetentionDays", 0, 3650, 256),
    postbackQueueDelaySeconds: readInt(raw, "postbackQueueDelaySeconds", 0, 900, 10),
    s2sRetryBaseSeconds: readInt(raw, "s2sRetryBaseSeconds", 5, 300, 15),
    reportCacheTtlSeconds: readInt(raw, "reportCacheTtlSeconds", 10, 3600, 120),
    statsCacheTtlSeconds: readInt(raw, "statsCacheTtlSeconds", 10, 1800, 60),
    backfillIntervalMinutes: readInt(raw, "backfillIntervalMinutes", 0, 60, 5),
  };
  return hasNullValue(fields) ? fallback : (fields as SystemSettings);
}

export function parsePrivacySettingsSection(raw: unknown, fallback: PrivacySettings): PrivacySettings {
  if (!isRecord(raw)) return fallback;
  const fields = {
    allowCollectingData: readBool(raw, "allowCollectingData", true),
    ipMode: readEnum<IpMode>(raw, "ipMode", SETS.ipMode, "full"),
    consentMode: readEnum<ConsentMode>(raw, "consentMode", SETS.consentMode, "off"),
    honorGpc: readBool(raw, "honorGpc", false),
  };
  return hasNullValue(fields) ? fallback : (fields as PrivacySettings);
}

export function parsePostbackAliasesSection(raw: unknown, fallback: PostbackAliases): PostbackAliases {
  if (!isRecord(raw)) return fallback;
  const fields = {
    subid: readTrimmedStrArray(raw.subid, 20, 50, fallback.subid),
    status: readTrimmedStrArray(raw.status, 20, 50, fallback.status),
    payout: readTrimmedStrArray(raw.payout, 20, 50, fallback.payout),
    tid: readTrimmedStrArray(raw.tid, 20, 50, fallback.tid),
    date: readTrimmedStrArray(raw.date, 20, 50, fallback.date),
  };
  return hasNullValue(fields) ? fallback : (fields as PostbackAliases);
}

function parseConversionTypeItem(raw: unknown): ConversionType | null {
  if (!isRecord(raw)) return null;
  const fields = {
    id: readTrimmedStr(raw, "id", 1, 64),
    name: readTrimmedStr(raw, "name", 1, 100),
    values: readTrimmedStrArray(raw.values, 30, 50, []),
    includeInConversions: readBool(raw, "includeInConversions", true),
    includeInRevenue: readBool(raw, "includeInRevenue", true),
    sendPostback: readBool(raw, "sendPostback", false),
    nextStatuses: readTrimmedStrArray(raw.nextStatuses, 20, 64, []),
    trackingSnippet: readStr(raw, "trackingSnippet", 4000, ""),
  };
  if (hasNullValue(fields)) return null;
  if (raw.offerCapacity !== undefined) {
    if (typeof raw.offerCapacity !== "string" || !SETS.capacity.has(raw.offerCapacity)) return null;
    return { ...(fields as ConversionType), offerCapacity: raw.offerCapacity as ConversionType["offerCapacity"] };
  }
  return fields as ConversionType;
}

export function parseConversionTypesSection(raw: unknown, fallback: ConversionType[]): ConversionType[] {
  if (!isRecord(raw) || !Array.isArray(raw.items) || raw.items.length > 50) return fallback;
  const out: ConversionType[] = [];
  for (const item of raw.items) {
    const parsed = parseConversionTypeItem(item);
    if (!parsed) return fallback;
    out.push(parsed);
  }
  return out;
}

function parseHighlightRule(h: unknown): RuntimeCustomMetric["highlighting"][number] | null {
  if (!isRecord(h) || typeof h.op !== "string" || !SETS.highlightOp.has(h.op)) return null;
  if (typeof h.threshold !== "number" || !Number.isFinite(h.threshold)) return null;
  if (typeof h.tone !== "string" || !SETS.highlightTone.has(h.tone)) return null;
  return {
    op: h.op as RuntimeCustomMetric["highlighting"][number]["op"],
    threshold: h.threshold,
    tone: h.tone as "neg" | "pos",
  };
}

function parseCustomMetricItem(raw: unknown): RuntimeCustomMetric | null {
  if (!isRecord(raw)) return null;
  const id = readTrimmedStr(raw, "id", 1, 64);
  const name = readTrimmedStr(raw, "name", 1, 100);
  const formula = readTrimmedStr(raw, "formula", 1, CUSTOM_METRIC_MAX_LENGTH);
  const format = readEnum<RuntimeCustomMetric["format"]>(raw, "format", SETS.metricFormat, "number");
  const decimals = readInt(raw, "decimals", 0, 6, 2);
  if (!id || !name || !formula || format === null || decimals === null || formulaError(formula)) return null;
  const highlighting: RuntimeCustomMetric["highlighting"] = [];
  if (raw.highlighting !== undefined) {
    if (!Array.isArray(raw.highlighting) || raw.highlighting.length > HIGHLIGHT_RULES_MAX) return null;
    for (const h of raw.highlighting) {
      const rule = parseHighlightRule(h);
      if (!rule) return null;
      highlighting.push(rule);
    }
  }
  return { id, name, formula, format, decimals, highlighting };
}

export function parseCustomMetricsSection(raw: unknown, fallback: RuntimeCustomMetric[]): RuntimeCustomMetric[] {
  if (!isRecord(raw) || !Array.isArray(raw.items) || raw.items.length > 50) return fallback;
  const out: RuntimeCustomMetric[] = [];
  for (const item of raw.items) {
    const parsed = parseCustomMetricItem(item);
    if (!parsed) return fallback;
    out.push(parsed);
  }
  return out;
}
