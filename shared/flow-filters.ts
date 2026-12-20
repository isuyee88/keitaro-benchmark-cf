/**
 * @module shared/flow-filters
 * Flow filter registry, validation, parsing, and serialization shared between editor and click router.
 */
import { INBOUND_PARAMETER_KEYS, SUB_ID_COUNT, isRemovedSubIdKey } from "./inbound-parameters";
export {
  INBOUND_PARAMETER_KEYS,
  parseInboundAliases,
  type InboundAliases,
  type InboundAliasInput,
} from "./inbound-parameters";
import * as ipaddr from "ipaddr.js";
import { IP_CLASS_FILTER_VALUES } from "./ip-reputation";

/** Current persisted flow filter configuration schema version. */
export const FLOW_FILTER_VERSION = 2 as const;
/** Supported time windows for click-limit flow filters. */
export const LIMIT_CLICKS_WINDOWS = ["per_hour", "rolling_24h", "all_time"] as const;

/** Optional i18n label resolver for flow filter errors and labels. */
export type FlowFilterResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function filterMessage(
  t: FlowFilterResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`flowFilters.error.${key}`, fallback, values) : fallback;
}

/** per_hour means the preceding 60 minutes, rather than the current clock hour. */
export type LimitClicksWindow = (typeof LIMIT_CLICKS_WINDOWS)[number];
/** Logical combinator joining flow filter rows. */
export type FilterRelation = "AND" | "OR";
/** Inclusion/exclusion polarity for a flow filter row. */
export type FilterMode = "IS" | "IS_NOT";
/** Supported comparison operators for flow filter rows. */
export type FilterMatch = "exact" | "contains" | "mask" | "regex" | "gt" | "gte" | "lt" | "lte" | "neq";
/** Comparison operators valid for numeric flow filter fields. */
export const NUMERIC_FILTER_MATCHES: readonly FilterMatch[] = Object.freeze(["exact", "neq", "gt", "gte", "lt", "lte"]);
/** Comparison operators valid for text flow filter fields. */
export const TEXT_FILTER_MATCHES: readonly FilterMatch[] = Object.freeze(["exact", "contains", "mask", "regex"]);
/** Maximum character length allowed for regex flow filter patterns. */
export const FLOW_REGEX_MAX_PATTERN_LENGTH = 256;
/** Maximum input string length evaluated against regex flow filters (ReDoS guard). */
export const FLOW_REGEX_MAX_INPUT_LENGTH = 512;

/** Metadata describing a single supported flow filter type. */
export interface FlowFilterDefinition {
  readonly type: string;
  readonly label: string;
  readonly group:
    "Date and time" | "Other" | "Parameters" | "GEO" | "Network" | "Bot" | "Device and browser" | "Sub ID";
  readonly dependency: "clock" | "request" | "geo" | "ua" | "bot_rules" | "uniqueness" | "click_counts" | "provider";
  readonly availability: "supported" | "provider_required";
  readonly unavailableReason?: string;
  readonly control:
    "text" | "number" | "boolean" | "country" | "ip" | "date" | "time" | "weekday" | "count" | "parameter";
  readonly defaultMatch: FilterMatch;
}

function definition(
  type: string,
  label: string,
  group: FlowFilterDefinition["group"],
  dependency: FlowFilterDefinition["dependency"],
  control: FlowFilterDefinition["control"] = "text",
  defaultMatch: FilterMatch = "exact",
): FlowFilterDefinition {
  return Object.freeze({ type, label, group, dependency, control, defaultMatch, availability: "supported" });
}

/** UI, validation and runtime share this catalog. A listed enrichment is not an enabled provider. */
export const FLOW_FILTER_CATALOG: readonly FlowFilterDefinition[] = Object.freeze([
  definition("date", "Date between", "Date and time", "clock", "date"),
  definition("day_of_week", "Day of week", "Date and time", "clock", "weekday"),
  definition("time_of_day", "Time of day", "Date and time", "clock", "time"),
  definition("limit_clicks", "Limit clicks", "Other", "click_counts", "count"),
  definition("uniqueness", "Campaign uniqueness", "Other", "uniqueness", "boolean"),
  definition("visitor_revisited", "Visitor revisited", "Other", "uniqueness", "text"),
  definition("bot", "Bot", "Other", "bot_rules", "boolean"),
  definition("sourceid", "Traffic source", "Parameters", "request"),
  definition("parameter", "Parameter", "Parameters", "request", "parameter"),
  definition("keyword", "Keyword", "Parameters", "request"),
  definition("external_id", "External ID", "Parameters", "request"),
  definition("creative_id", "Creative ID", "Parameters", "request"),
  definition("ad_campaign_id", "Ad campaign ID", "Parameters", "request"),
  definition("referrer", "Referrer", "Parameters", "request"),
  definition("empty_referrer", "Empty referrer", "Parameters", "request", "boolean"),
  definition("site", "Site", "Parameters", "request"),
  definition("search_engine", "Search engine", "Parameters", "request"),
  definition("x_requested_with", "X-Requested-With", "Parameters", "request"),
  definition("country", "Country", "GEO", "geo", "country"),
  definition("region", "Region/state", "GEO", "geo"),
  definition("city", "City", "GEO", "geo"),
  definition("continent", "Continent", "GEO", "geo"),
  definition("ip", "IP", "GEO", "request", "ip"),
  definition("ipv6", "IPv6", "GEO", "request", "boolean"),
  definition("isp", "ISP / ASN organization", "GEO", "geo"),
  definition("asn", "ASN", "GEO", "geo"),
  // B 阶段：proxy 由 IP 信誉 provider 提供（VPN/Tor/数据中心，按设置），ip_class 为具体归类。
  definition("proxy", "Proxy", "GEO", "provider", "boolean"),
  definition("ip_class", "IP class", "GEO", "provider"),
  ...[
    ["operator", "Mobile operator", "Carrier identification is not available from the current request metadata."],
    [
      "connection_type",
      "Connection type",
      "Network type enrichment is not configured; device type does not establish network type.",
    ],
  ].map(([type, label, unavailableReason]): FlowFilterDefinition =>
    Object.freeze({
      ...definition(type, label, "GEO", "provider", type === "proxy" ? "boolean" : "text"),
      availability: "provider_required",
      unavailableReason,
    }),
  ),
  // Request-time Cloudflare/network evidence. Decision-derived fields (final Flow/Offer/Landing)
  // are intentionally absent: they do not exist when Flow filters run.
  definition("client_tcp_rtt", "Client TCP RTT", "Network", "request", "number"),
  definition("client_quic_rtt", "Client QUIC RTT", "Network", "request", "number"),
  definition("edge_delivery_rate", "Edge delivery rate", "Network", "request", "number"),
  definition("asn_number", "ASN (numeric)", "Network", "request", "number"),
  definition("as_organization", "AS organization", "Network", "request", "text", "contains"),
  definition("colo", "Cloudflare edge", "Network", "request"),
  definition("http_protocol", "HTTP protocol", "Network", "request"),
  definition("tls_version", "TLS version", "Network", "request"),
  definition("tls_cipher", "TLS cipher", "Network", "request"),
  definition("ip_timezone", "IP timezone", "Network", "request"),
  definition("continent_code", "Continent code", "Network", "request"),
  definition("postal_code", "Postal code", "Network", "request"),
  definition("region_code", "Region code", "Network", "request"),
  definition("is_eu_country", "EU country", "Network", "request", "boolean"),
  definition("request_priority", "Request priority", "Network", "request"),
  definition("client_accept_encoding", "Client accept-encoding", "Network", "request"),
  definition("bot_score", "Bot risk score (computed)", "Bot", "request", "number"),
  definition("bot_management_score", "Bot Management score (raw, low = bot)", "Bot", "request", "number"),
  definition("client_trust_score", "Client trust score", "Bot", "request", "number"),
  definition("verified_bot_category", "Verified bot category", "Bot", "request"),
  definition("ja3_hash", "JA3 hash", "Bot", "request"),
  definition("ja4", "JA4", "Bot", "request"),
  definition("sec_ch_ua", "Client hints (sec-ch-ua)", "Device and browser", "request", "text", "contains"),
  definition("sec_ch_ua_platform", "Client hints platform", "Device and browser", "request"),
  definition("sec_ch_ua_mobile", "Client hints mobile", "Device and browser", "request"),
  definition("device", "Device type", "Device and browser", "ua"),
  definition("device_model", "Device model", "Device and browser", "ua", "text", "contains"),
  definition("os", "OS", "Device and browser", "ua"),
  definition("os_version", "OS version", "Device and browser", "ua"),
  definition("browser", "Browser", "Device and browser", "ua"),
  definition("browser_version", "Browser version", "Device and browser", "ua"),
  definition("user_agent", "UserAgent", "Device and browser", "request"),
  definition("language", "Language", "Device and browser", "request"),
  definition("browser_locale", "Browser locale", "Device and browser", "request"),
  definition("subid", "Sub ID (legacy first slot)", "Sub ID", "request"),
  ...Array.from({ length: SUB_ID_COUNT }, (_, i) =>
    definition(`sub_id_${i + 1}`, `Sub ID ${i + 1}`, "Sub ID", "request"),
  ),
]);

const catalog = new Map(FLOW_FILTER_CATALOG.map((item) => [item.type, item]));
const typeAliases: Readonly<Record<string, string>> = Object.freeze({
  source: "sourceid",
  source_id: "sourceid",
  sub_id: "subid",
  device_type: "device",
  region_state: "region",
  state: "region",
  useragent: "user_agent",
  language_code: "language",
  mobile_operator: "operator",
  date_between: "date",
  weekday: "day_of_week",
  hour: "time_of_day",
});

/**
 * Normalizes legacy filter type aliases to their canonical filter type key.
 * @param type - Raw filter type name.
 * @returns Canonical filter type key.
 */
export function canonicalFilterType(type: string): string {
  const key = type.toLowerCase();
  return Object.prototype.hasOwnProperty.call(typeAliases, key) ? typeAliases[key] : key;
}

/**
 * Looks up the `FlowFilterDefinition` for a filter type (resolving aliases).
 * @param type - Filter type key or alias.
 * @returns Filter definition or `undefined`.
 */
export function flowFilterDefinition(type: string): FlowFilterDefinition | undefined {
  return catalog.get(canonicalFilterType(type));
}

/** Single rule row in a flow filter configuration. */
export interface FlowFilterRow {
  type: string;
  values: string[];
  mode: FilterMode;
  valueMode: FilterRelation;
  match: FilterMatch;
  parameter?: string;
  window?: LimitClicksWindow;
  timezone?: string;
}

/** Versioned flow filter configuration combining relation and rows. */
export interface FlowFilterConfig {
  version: typeof FLOW_FILTER_VERSION;
  mode: FilterRelation;
  rows: FlowFilterRow[];
}

/** Result returned by `parseFlowFilters`. */
export type FlowFilterParseResult =
  | { ok: true; source: "empty" | "legacy" | "v2"; config: FlowFilterConfig; warnings: string[] }
  | { ok: false; reason: "invalid_configuration"; issues: Array<{ path: string; message: string }> };

/**
 * Checks whether a string is a valid IANA timezone identifier accepted by `Intl.DateTimeFormat`.
 * @param timezone - Candidate timezone string.
 * @returns `true` if valid.
 */
export function validFilterTimezone(timezone: string): boolean {
  if (!timezone || timezone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

/**
 * visitor_revisited 过滤值：`campaign:<id>:<minutes>` 或 `offer:<id>:<minutes>`。
 * 语义：该访客在本签名 Cookie 内最近访问过该 campaign/offer，且距现在 ≤ <minutes> 分钟则命中。
 * 依赖 `recentVisits`（由判重 Cookie 的最近访问历史提供）。
 */
export interface VisitorRevisitedSpec {
  entity: "campaign" | "offer";
  id: string;
  withinSec: number;
}

/**
 * Parses a visitor-revisited lookback specification string.
 * @param value - Raw spec string.
 * @returns Parsed spec or `null` if invalid.
 */
export function parseVisitorRevisitedSpec(value: string): VisitorRevisitedSpec | null {
  const parts = value.trim().split(":");
  if (parts.length !== 3) return null;
  const [entity, idRaw, withinRaw] = parts;
  if (entity !== "campaign" && entity !== "offer") return null;
  const id = idRaw.trim();
  if (!id || id.length > 64) return null;
  const withinMinutes = Number(withinRaw);
  if (!Number.isFinite(withinMinutes) || withinMinutes <= 0 || withinMinutes > 365 * 24 * 60) return null;
  return { entity, id, withinSec: Math.round(withinMinutes * 60) };
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function compareBytes(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Validates an IPv4/IPv6 address, CIDR range, or IP range rule string.
 * @param value - Candidate IP rule.
 * @returns `true` if valid.
 */
export function validFilterIpRule(value: string): boolean {
  if (value.includes("%")) return false;
  try {
    if (value.includes("/")) {
      ipaddr.parseCIDR(value);
      return true;
    }
    if (value.includes("-")) {
      const parts = value.split("-");
      if (parts.length !== 2) return false;
      const [a, b] = parts.map((part) => ipaddr.process(part.trim()));
      return a.kind() === b.kind() && compareBytes(a.toByteArray(), b.toByteArray()) <= 0;
    }
    return ipaddr.isValid(value);
  } catch {
    return false;
  }
}

/** PCRE is intentionally unavailable until a bounded, compatible engine is installed. */
export function unsupportedFilterPattern(value: string): boolean {
  return /^@regexp\b/i.test(value) || /^\/.+\/[a-z]*$/is.test(value);
}

function readQuantifierEnd(pattern: string, start: number): number {
  if (start >= pattern.length) return -1;
  const ch = pattern[start];
  if (ch === "*" || ch === "+" || ch === "?") {
    return pattern[start + 1] === "?" ? start + 2 : start + 1;
  }
  if (ch === "{") {
    const close = pattern.indexOf("}", start + 1);
    if (close !== -1 && /^\{\d+(?:,\d*)?\}$/.test(pattern.slice(start, close + 1))) {
      return pattern[close + 1] === "?" ? close + 2 : close + 1;
    }
  }
  return -1;
}

/**
 * Static ReDoS & safety validator for `match: "regex"`.
 * Enforces pattern length <= 256, rejects nested quantifiers (e.g. `(a+)+`, `(.*)*`),
 * backreferences (`\1`..`\9`, `\k<...>`), lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`),
 * and invalid regex syntax.
 */
export function flowFilterRegexError(pattern: string, t?: FlowFilterResolver): string | null {
  if (!pattern) return filterMessage(t, "regexEmpty", "regex pattern must not be empty");
  if (pattern.length > FLOW_REGEX_MAX_PATTERN_LENGTH) {
    return filterMessage(t, "regexTooLong", `regex pattern exceeds ${FLOW_REGEX_MAX_PATTERN_LENGTH} characters`, {
      max: FLOW_REGEX_MAX_PATTERN_LENGTH,
    });
  }
  const groupStack: Array<{ hasQuantifierInside: boolean }> = [];
  let inCharClass = false;
  let lastAtomWasGroup = false;
  let lastGroupHadQuantifier = false;

  for (let i = 0; i < pattern.length;) {
    const ch = pattern[i];
    if (ch === "\\") {
      if (i + 1 >= pattern.length) return filterMessage(t, "regexInvalid", "invalid regex pattern");
      const next = pattern[i + 1];
      if (!inCharClass && ((next >= "1" && next <= "9") || next === "k")) {
        return filterMessage(t, "regexBackref", "regex backreferences are not allowed");
      }
      lastAtomWasGroup = false;
      lastGroupHadQuantifier = false;
      i += 2;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      i++;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      lastAtomWasGroup = false;
      lastGroupHadQuantifier = false;
      i++;
      continue;
    }
    if (ch === "(") {
      if (pattern[i + 1] === "?") {
        const two = pattern.slice(i, i + 3);
        const three = pattern.slice(i, i + 4);
        if (two === "(?=" || two === "(?!" || three === "(?<=" || three === "(?<!") {
          return filterMessage(t, "regexLookaround", "regex lookarounds are not allowed");
        }
      }
      groupStack.push({ hasQuantifierInside: false });
      lastAtomWasGroup = false;
      lastGroupHadQuantifier = false;
      i++;
      continue;
    }
    if (ch === ")") {
      const popped = groupStack.pop();
      if (!popped) return filterMessage(t, "regexInvalid", "invalid regex pattern");
      lastAtomWasGroup = true;
      lastGroupHadQuantifier = popped.hasQuantifierInside;
      if (groupStack.length > 0 && popped.hasQuantifierInside) {
        groupStack[groupStack.length - 1].hasQuantifierInside = true;
      }
      i++;
      continue;
    }
    const qEnd = readQuantifierEnd(pattern, i);
    if (qEnd !== -1) {
      if (lastAtomWasGroup && lastGroupHadQuantifier) {
        return filterMessage(t, "regexNestedQuantifier", "regex nested quantifiers are not allowed");
      }
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasQuantifierInside = true;
      }
      lastAtomWasGroup = false;
      lastGroupHadQuantifier = false;
      i = qEnd;
      continue;
    }
    lastAtomWasGroup = false;
    lastGroupHadQuantifier = false;
    i++;
  }

  try {
    new RegExp(pattern, "i");
  } catch {
    return filterMessage(t, "regexInvalid", "invalid regex pattern");
  }
  return null;
}

interface RawFlowFilterRow {
  type: string;
  values: string[];
  mode: FilterMode;
  valueMode: FilterRelation;
  match?: FilterMatch;
  parameter?: string;
  window?: LimitClicksWindow;
  timezone?: string;
}

type FlowFilterIssue = { path: string; message: string };

const ROW_TYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ROW_PARAM_RE = /^[A-Za-z0-9_.~-]{1,64}$/;
const VALID_FILTER_MATCHES = new Set<string>(["exact", "contains", "mask", "regex", "gt", "gte", "lt", "lte", "neq"]);
const VALID_LIMIT_WINDOWS = new Set<string>(LIMIT_CLICKS_WINDOWS);
const VALID_V2_KEYS = new Set(["version", "mode", "rows"]);
const VALID_ROW_KEYS = new Set(["type", "values", "mode", "valueMode", "match", "parameter", "window", "timezone"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unknownKeyIssues(obj: Record<string, unknown>, allowed: Set<string>, path: string): FlowFilterIssue[] {
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k));
  if (unknown.length === 0) return [];
  return [{ path, message: `Unrecognized key(s) in object: ${unknown.map((k) => `'${k}'`).join(", ")}` }];
}

const VALID_FILTER_MODES = new Set<string>(["IS", "IS_NOT"]);
const VALID_FILTER_RELATIONS = new Set<string>(["AND", "OR"]);

function checkOptionalSet(
  raw: Record<string, unknown>,
  key: string,
  allowed: Set<string>,
  prefix: string,
  message: string,
  issues: FlowFilterIssue[],
): void {
  const val = raw[key];
  if (val !== undefined && (typeof val !== "string" || !allowed.has(val))) {
    issues.push({ path: `${prefix}.${key}`, message });
  }
}

function validateRowOptionals(raw: Record<string, unknown>, prefix: string, issues: FlowFilterIssue[]): void {
  checkOptionalSet(raw, "mode", VALID_FILTER_MODES, prefix, "Invalid option: expected 'IS' or 'IS_NOT'", issues);
  checkOptionalSet(raw, "valueMode", VALID_FILTER_RELATIONS, prefix, "Invalid option: expected 'AND' or 'OR'", issues);
  checkOptionalSet(raw, "match", VALID_FILTER_MATCHES, prefix, "Invalid match operator", issues);
  checkOptionalSet(raw, "window", VALID_LIMIT_WINDOWS, prefix, "Invalid limit_clicks window", issues);
  if (raw.parameter !== undefined && (typeof raw.parameter !== "string" || !ROW_PARAM_RE.test(raw.parameter))) {
    issues.push({ path: `${prefix}.parameter`, message: "Invalid parameter name" });
  }
  if (raw.timezone !== undefined && (typeof raw.timezone !== "string" || raw.timezone.length > 64)) {
    issues.push({ path: `${prefix}.timezone`, message: "Invalid timezone string" });
  }
}

function validateRawRow(
  raw: unknown,
  index: number,
): { ok: true; value: RawFlowFilterRow } | { ok: false; issues: FlowFilterIssue[] } {
  const prefix = `rows.${index}`;
  if (!isPlainRecord(raw)) {
    return { ok: false, issues: [{ path: prefix, message: "Invalid input: expected object" }] };
  }
  const issues = unknownKeyIssues(raw, VALID_ROW_KEYS, prefix);
  if (typeof raw.type !== "string" || !ROW_TYPE_RE.test(raw.type)) {
    issues.push({ path: `${prefix}.type`, message: "Invalid filter type" });
  }
  if (
    !Array.isArray(raw.values) ||
    raw.values.length > 50 ||
    !raw.values.every((v) => typeof v === "string" && v.length <= 2048)
  ) {
    issues.push({ path: `${prefix}.values`, message: "Invalid filter values array" });
  }
  validateRowOptionals(raw, prefix, issues);
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      type: raw.type as string,
      values: raw.values as string[],
      mode: (raw.mode as FilterMode | undefined) ?? "IS",
      valueMode: (raw.valueMode as FilterRelation | undefined) ?? "OR",
      ...(raw.match !== undefined ? { match: raw.match as FilterMatch } : {}),
      ...(raw.parameter !== undefined ? { parameter: raw.parameter as string } : {}),
      ...(raw.window !== undefined ? { window: raw.window as LimitClicksWindow } : {}),
      ...(raw.timezone !== undefined ? { timezone: raw.timezone as string } : {}),
    },
  };
}

function validateV2FlowFilters(
  object: Record<string, unknown>,
): { ok: true; mode: FilterRelation; rows: RawFlowFilterRow[] } | { ok: false; issues: FlowFilterIssue[] } {
  const issues = unknownKeyIssues(object, VALID_V2_KEYS, "");
  if (object.version !== 2) issues.push({ path: "version", message: "Invalid input: expected 2" });
  if (object.mode !== undefined && object.mode !== "AND" && object.mode !== "OR") {
    issues.push({ path: "mode", message: "Invalid option: expected 'AND' or 'OR'" });
  }
  if (!Array.isArray(object.rows)) {
    issues.push({ path: "rows", message: "Invalid input: expected array" });
    return { ok: false, issues };
  }
  if (object.rows.length > 50) {
    issues.push({ path: "rows", message: "Too big: expected array to have <=50 items" });
  }
  const rows: RawFlowFilterRow[] = [];
  for (let i = 0; i < object.rows.length; i++) {
    const parsedRow = validateRawRow(object.rows[i], i);
    if (!parsedRow.ok) issues.push(...parsedRow.issues);
    else rows.push(parsedRow.value);
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, mode: (object.mode as FilterRelation | undefined) ?? "AND", rows };
}

/**
 * Validates a single `FlowFilterRow` and returns a localized error message or `null`.
 * @param row - Flow filter row.
 * @param t - Optional i18n resolver.
 * @returns Error string or `null` if valid.
 */
export function flowFilterRowError(row: FlowFilterRow, t?: FlowFilterResolver): string | null {
  const definition = flowFilterDefinition(row.type);
  if (!definition) return filterMessage(t, "unknownFilterType", "unknown filter type");
  if (row.type === "parameter" && !row.parameter)
    return filterMessage(t, "parameterRequired", "parameter name is required");
  if (row.parameter && row.type !== "parameter")
    return filterMessage(t, "parameterOnlyForParameter", "parameter is only valid for the Parameter filter");
  if (row.window && row.type !== "limit_clicks")
    return filterMessage(t, "windowOnlyForLimitClicks", "window is only valid for Limit clicks");
  if (row.timezone && !["date", "day_of_week", "time_of_day"].includes(row.type))
    return filterMessage(t, "timezoneRequiresDateTime", "timezone requires a date/time filter");
  if (row.timezone && !validFilterTimezone(row.timezone))
    return filterMessage(t, "invalidTimezone", "invalid IANA timezone");
  if (row.values.some(unsupportedFilterPattern))
    return filterMessage(t, "regexUnsupported", "regular expressions require a compatible bounded engine");
  if (!row.values.length) return null;
  if (definition.control === "number") {
    if (!NUMERIC_FILTER_MATCHES.includes(row.match))
      return filterMessage(t, "numericMatch", "numeric filters support =, ≠, >, ≥, < and ≤");
    if (row.values.some((value) => !Number.isFinite(Number(value))))
      return filterMessage(t, "numericValues", "numeric filter values must be finite numbers");
  } else if (definition.control === "text" || definition.control === "parameter") {
    if (!TEXT_FILTER_MATCHES.includes(row.match))
      return filterMessage(t, "matchUnsupported", "matching method is not supported by this filter");
    if (row.match === "regex") {
      for (const value of row.values) {
        const regexError = flowFilterRegexError(value, t);
        if (regexError) return regexError;
      }
    }
  } else if (row.match !== "exact") {
    return filterMessage(t, "matchUnsupported", "matching method is not supported by this filter");
  }
  if (definition.control === "boolean" && row.values.some((v) => v !== "true" && v !== "false"))
    return filterMessage(t, "booleanValues", "boolean values must be true or false");
  if (row.type === "country" && row.values.some((v) => v !== "@empty" && !/^[A-Za-z]{2}$/.test(v)))
    return filterMessage(t, "countryCode", "country must be a two-letter code");
  if (row.type === "ip_class" && row.values.some((v) => !(IP_CLASS_FILTER_VALUES as readonly string[]).includes(v)))
    return filterMessage(t, "ipClass", `IP class must be one of ${IP_CLASS_FILTER_VALUES.join(", ")}`, {
      values: IP_CLASS_FILTER_VALUES.join(", "),
    });
  if (row.type === "visitor_revisited" && row.values.some((v) => !parseVisitorRevisitedSpec(v)))
    return filterMessage(
      t,
      "visitorRevisited",
      "visitor_revisited values use campaign:<id>:<minutes> or offer:<id>:<minutes>",
    );
  if (row.type === "ip" && row.values.some((v) => !validFilterIpRule(v)))
    return filterMessage(t, "ipValues", "IP values must be addresses, CIDR or ordered full-address intervals");
  if (
    row.type === "date" &&
    row.values.some((v) => {
      const parts = v.split("..");
      return parts.length > 2 || parts.some((p) => !validDate(p)) || (parts.length === 2 && parts[0] > parts[1]);
    })
  )
    return filterMessage(t, "dateValues", "date values must be YYYY-MM-DD or inclusive YYYY-MM-DD..YYYY-MM-DD");
  if (row.type === "day_of_week" && row.values.some((v) => !/^[1-7]$/.test(v)))
    return filterMessage(t, "weekday", "weekday uses ISO Monday=1 through Sunday=7");
  if (
    row.type === "time_of_day" &&
    row.values.some((v) => !/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))
  )
    return filterMessage(t, "timeRange", "time range must be HH:mm-HH:mm");
  if (
    row.type === "limit_clicks" &&
    (row.values.length !== 1 || !/^[1-9]\d{0,15}$/.test(row.values[0]) || !Number.isSafeInteger(Number(row.values[0])))
  )
    return filterMessage(t, "limitClicks", "Limit clicks requires one positive safe integer");
  return null;
}

function normalizedRow(raw: RawFlowFilterRow, legacy: boolean): FlowFilterRow {
  const type = canonicalFilterType(raw.type);
  return {
    ...raw,
    type,
    values: raw.values.map((value) => value.trim()).filter(Boolean),
    match:
      raw.match ?? (legacy && type === "keyword" ? "contains" : (flowFilterDefinition(type)?.defaultMatch ?? "exact")),
    ...(type === "limit_clicks" ? { window: raw.window ?? "rolling_24h" } : {}),
  };
}

/**
 * Parses and validates raw flow filter JSON/object input into a `FlowFilterConfig`.
 * @param input - Raw filter config input.
 * @param t - Optional i18n resolver.
 * @returns Parse result with normalized config or error.
 */
export function parseFlowFilters(input: unknown, t?: FlowFilterResolver): FlowFilterParseResult {
  const err = (key: string, fallback: string, values?: Record<string, unknown>): string =>
    filterMessage(t, key, fallback, values);
  const fail = (path: string, message: string): FlowFilterParseResult => ({
    ok: false,
    reason: "invalid_configuration",
    issues: [{ path, message }],
  });
  const empty = (): FlowFilterParseResult => ({
    ok: true,
    source: "empty",
    config: { version: 2, mode: "AND", rows: [] },
    warnings: [],
  });
  if (input == null || (typeof input === "string" && !input.trim())) return empty();
  let value: unknown = input;
  if (typeof value === "string") {
    if (value.length > 32768) return fail("", err("configTooLong", "filter configuration exceeds 32768 characters"));
    try {
      value = JSON.parse(value);
    } catch {
      return fail("", err("invalidJson", "invalid filter JSON"));
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail("", err("configNotObject", "filter configuration must be an object"));
  try {
    if (JSON.stringify(value).length > 32768)
      return fail("", err("configTooLong", "filter configuration exceeds 32768 characters"));
  } catch {
    return fail("", err("configNotSerializable", "filter configuration must be JSON serializable"));
  }
  const object = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(object, "version")) {
    const parsed = validateV2FlowFilters(object);
    if (!parsed.ok) {
      return {
        ok: false,
        reason: "invalid_configuration",
        issues: parsed.issues,
      };
    }
    // Removed sub_id_11..30 rows are dropped on read so stored Flows stay editable.
    const rows = parsed.rows
      .filter((row) => !isRemovedSubIdKey(canonicalFilterType(row.type)))
      .map((row) => normalizedRow(row, false));
    for (let i = 0; i < rows.length; i++) {
      const error = flowFilterRowError(rows[i], t);
      if (error) return fail(`rows.${i}`, error);
    }
    return { ok: true, source: "v2", config: { version: 2, mode: parsed.mode, rows }, warnings: [] };
  }
  if (Object.keys(object).length > 52) return fail("", err("tooManyLegacy", "too many legacy filters"));
  if (object.__mode !== undefined && object.__mode !== "AND" && object.__mode !== "OR")
    return fail("__mode", err("invalidRelation", "invalid filter relation"));
  if (
    object.__negate !== undefined &&
    (!Array.isArray(object.__negate) ||
      object.__negate.length > 50 ||
      !object.__negate.every((v) => typeof v === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v)))
  )
    return fail("__negate", err("invalidNegations", "invalid negated filter names"));
  const negates = new Set(((object.__negate as string[] | undefined) ?? []).map(canonicalFilterType));
  const rows: FlowFilterRow[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const [key, values] of Object.entries(object)) {
    if (key === "__mode" || key === "__negate") continue;
    if (
      !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) ||
      !Array.isArray(values) ||
      values.length > 50 ||
      !values.every((v) => typeof v === "string" && v.length <= 2048)
    )
      return fail(key, err("legacyShape", "legacy filters require bounded string arrays"));
    const type = canonicalFilterType(key);
    if (isRemovedSubIdKey(type)) continue;
    if (seen.has(type)) continue;
    seen.add(type);
    const normalizedValues = values.map((value) => value.trim()).filter(Boolean);
    const oldVisitor =
      type === "uniqueness" &&
      normalizedValues.includes("false") &&
      normalizedValues.every((value) => value === "true" || value === "false");
    const negate = negates.has(type) || oldVisitor;
    const row = normalizedRow(
      { type, values: oldVisitor ? ["true"] : normalizedValues, mode: negate ? "IS_NOT" : "IS", valueMode: "OR" },
      true,
    );
    rows.push(row);
    if (!flowFilterDefinition(type)) warnings.push(`unknown_filter:${type}`);
    else if (flowFilterRowError(row, t)) warnings.push(`invalid_legacy_filter:${type}`);
  }
  return {
    ok: true,
    source: "legacy",
    config: { version: 2, mode: object.__mode === "OR" ? "OR" : "AND", rows },
    warnings,
  };
}

/**
 * Serializes a `FlowFilterConfig` to JSON for persistence.
 * @param config - Validated flow filter config.
 * @returns JSON string.
 */
export function serializeFlowFilters(config: FlowFilterConfig): string {
  const parsed = parseFlowFilters(config);
  if (!parsed.ok) throw new Error("invalid filter configuration");
  return JSON.stringify(parsed.config);
}
