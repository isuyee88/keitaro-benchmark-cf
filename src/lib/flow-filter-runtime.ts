import * as ipaddr from "ipaddr.js";
import {
  FLOW_REGEX_MAX_INPUT_LENGTH,
  flowFilterDefinition,
  flowFilterRegexError,
  flowFilterRowError,
  INBOUND_PARAMETER_KEYS,
  parseVisitorRevisitedSpec,
  unsupportedFilterPattern,
  validFilterTimezone,
  type FlowFilterConfig,
  type FlowFilterRow,
  type LimitClicksWindow,
} from "../../shared/flow-filters";
import type { ClickInputValue, NormalizedClickInput } from "./click-input";

export type FlowFilterState = "match" | "no_match" | "unavailable";
export type FlowFilterRowState = FlowFilterState | "ignored";
export interface FlowFilterRowResult {
  type: string;
  state: FlowFilterRowState;
  reason:
    | "unknown_filter"
    | "input_unavailable"
    | "count_unavailable"
    | "invalid_configuration"
    | "unsupported_pattern"
    | "empty_values"
    | null;
}
export interface FlowFilterResult {
  state: FlowFilterState;
  rows: FlowFilterRowResult[];
}

/** 访客最近访问历史（来自签名判重 Cookie：id → 最近访问 unix 秒）。 */
export interface FlowRecentVisits {
  campaigns?: Record<string, number>;
  offers?: Record<string, number>;
}

export interface FlowRegexEnv {
  FLOW_REGEX_ENABLED?: string;
}

export interface FlowFilterDependencies {
  unique?: boolean | null;
  clickCounts?: Partial<Record<LimitClicksWindow, number | null>>;
  /** 最近访问历史；缺失时 visitor_revisited 规则视为 unavailable（安全不命中）。 */
  recentVisits?: FlowRecentVisits;
  /** Campaign timezone; missing uses explicit UTC, never the server's local zone. */
  timezone?: string;
  /** Optional Worker env for FLOW_REGEX_ENABLED kill-switch. */
  env?: FlowRegexEnv;
}

const FLOW_REGEX_CACHE_MAX = 256;
const compiledRegexCache = new Map<string, RegExp>();

export function flowRegexEnabled(env?: FlowRegexEnv): boolean {
  const raw = String(env?.FLOW_REGEX_ENABLED ?? "on")
    .trim()
    .toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0");
}

function getCompiledFilterRegex(pattern: string): RegExp | null {
  const cached = compiledRegexCache.get(pattern);
  if (cached) {
    // Refresh LRU recency
    compiledRegexCache.delete(pattern);
    compiledRegexCache.set(pattern, cached);
    return cached;
  }
  if (flowFilterRegexError(pattern)) return null;
  try {
    const compiled = new RegExp(pattern, "i");
    if (compiledRegexCache.size >= FLOW_REGEX_CACHE_MAX) {
      const oldest = compiledRegexCache.keys().next().value;
      if (oldest !== undefined) compiledRegexCache.delete(oldest);
    }
    compiledRegexCache.set(pattern, compiled);
    return compiled;
  } catch {
    return null;
  }
}

const canonicalKeys = new Set(INBOUND_PARAMETER_KEYS);
const result = (
  type: string,
  state: FlowFilterRowState,
  reason: FlowFilterRowResult["reason"] = null,
): FlowFilterRowResult => ({ type, state, reason });

/** Whole-string mask: * matches any span, ? one ASCII digit. No user text is compiled as a RegExp. */
export function filterMaskMatches(value: string, mask: string): boolean {
  const input = value.toLowerCase();
  const pattern = mask.toLowerCase();
  let cursor = 0;
  let p = 0;
  let star = -1;
  let afterStar = 0;
  while (cursor < input.length) {
    if (
      p < pattern.length &&
      (pattern[p] === "?" ? input[cursor] >= "0" && input[cursor] <= "9" : pattern[p] === input[cursor])
    ) {
      p++;
      cursor++;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      afterStar = cursor;
    } else if (star !== -1) {
      p = star + 1;
      cursor = ++afterStar;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

function compareBytes(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function ipMatchParsed(address: ipaddr.IPv4 | ipaddr.IPv6, rule: string): boolean {
  if (rule.includes("/")) {
    const cidr = ipaddr.parseCIDR(rule);
    // Edge inputs normalize mapped IPv6 to IPv4; use the equivalent IPv4 prefix too.
    if (cidr[0] instanceof ipaddr.IPv6 && cidr[0].isIPv4MappedAddress() && cidr[1] >= 96) {
      return address.kind() === "ipv4" && address.match(cidr[0].toIPv4Address(), cidr[1] - 96);
    }
    if (address.kind() !== cidr[0].kind()) return false;
    return address.match(cidr);
  }
  if (rule.includes("-")) {
    const [start, end] = rule.split("-").map((part) => ipaddr.process(part.trim()));
    return (
      address.kind() === start.kind() &&
      address.kind() === end.kind() &&
      compareBytes(address.toByteArray(), start.toByteArray()) >= 0 &&
      compareBytes(address.toByteArray(), end.toByteArray()) <= 0
    );
  }
  const wanted = ipaddr.process(rule);
  return wanted.kind() === address.kind() && compareBytes(address.toByteArray(), wanted.toByteArray()) === 0;
}

function dateParts(now: number, timezone: string): { date: string; day: string; minute: number } | null {
  if (!Number.isFinite(now) || !validFilterTimezone(timezone)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(fields.weekday) + 1;
    return {
      date: `${fields.year}-${fields.month}-${fields.day}`,
      day: String(day),
      minute: Number(fields.hour) * 60 + Number(fields.minute),
    };
  } catch {
    return null;
  }
}

function timeMatch(currentMinute: number, range: string): boolean {
  const [start, end] = range.split("-").map((value) => {
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
  });
  // Start-inclusive/end-exclusive; equal endpoints represent a full day.
  return (
    start === end ||
    (start < end ? currentMinute >= start && currentMinute < end : currentMinute >= start || currentMinute < end)
  );
}

function textMatch(value: string, desired: string, row: FlowFilterRow): boolean {
  if (desired === "@empty") return value === "";
  if (row.match === "mask") return filterMaskMatches(value, desired);
  if (row.match === "contains") return value.toLowerCase().includes(desired.toLowerCase());
  return value.toLowerCase() === desired.toLowerCase();
}

function inputValue(row: FlowFilterRow, input: NormalizedClickInput): ClickInputValue | undefined {
  if (row.type !== "parameter") return input.values[row.type];
  if (!row.parameter) return undefined;
  // The canonical name and its inbound alias both work; configured canonical mappings win.
  if (canonicalKeys.has(row.parameter)) return { state: "available", value: input.canonical[row.parameter] ?? "" };
  return {
    state: "available",
    value: Object.prototype.hasOwnProperty.call(input.parameters, row.parameter) ? input.parameters[row.parameter] : "",
  };
}

/** 分派结果：命中数组，或带原因的不可用（原因严格限定为行结果合法桥码）。 */
type UnavailableReason = Exclude<FlowFilterRowResult["reason"], null>;
type BranchHint = { hits: boolean[] } | { unavailable: UnavailableReason };

function limitHits(row: FlowFilterRow, dependencies: FlowFilterDependencies): BranchHint {
  const limit = Number(row.values[0]);
  const count = dependencies.clickCounts?.[row.window ?? "rolling_24h"];
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0 || count > Number.MAX_SAFE_INTEGER)
    return { unavailable: "count_unavailable" };
  return { hits: [count < limit] };
}

function uniquenessHits(row: FlowFilterRow, dependencies: FlowFilterDependencies): BranchHint {
  if (typeof dependencies.unique !== "boolean") return { unavailable: "input_unavailable" };
  return { hits: row.values.map((value) => String(dependencies.unique) === value) };
}

function visitorHits(
  row: FlowFilterRow,
  input: NormalizedClickInput,
  dependencies: FlowFilterDependencies,
): BranchHint {
  const recent = dependencies.recentVisits;
  if (!recent) return { unavailable: "input_unavailable" };
  const nowSec = Math.floor(input.now / 1000);
  return {
    hits: row.values.map((spec) => {
      const parsed = parseVisitorRevisitedSpec(spec);
      if (!parsed) return false; // 校验层应已拦截格式错误
      const lastSec = parsed.entity === "offer" ? recent.offers?.[parsed.id] : recent.campaigns?.[parsed.id];
      if (typeof lastSec !== "number" || !Number.isFinite(lastSec)) return false;
      const ageSec = nowSec - lastSec;
      return ageSec >= 0 && ageSec <= parsed.withinSec;
    }),
  };
}

function dateHits(row: FlowFilterRow, input: NormalizedClickInput, dependencies: FlowFilterDependencies): BranchHint {
  const parts = dateParts(input.now, row.timezone ?? dependencies.timezone ?? "UTC");
  if (!parts) return { unavailable: "input_unavailable" };
  return {
    hits: row.values.map((value) => {
      if (row.type === "day_of_week") return parts.day === value;
      if (row.type === "time_of_day") return timeMatch(parts.minute, value);
      const [from, until] = value.split("..");
      return until ? parts.date >= from && parts.date <= until : parts.date === from;
    }),
  };
}

function numberHits(row: FlowFilterRow, value: string): BranchHint {
  const actual = Number(value);
  if (!Number.isFinite(actual)) return { unavailable: "input_unavailable" };
  return {
    hits: row.values.map((wanted) => {
      const target = Number(wanted);
      if (!Number.isFinite(target)) return false;
      switch (row.match) {
        case "gt":
          return actual > target;
        case "gte":
          return actual >= target;
        case "lt":
          return actual < target;
        case "lte":
          return actual <= target;
        case "neq":
          return actual !== target;
        default:
          return actual === target;
      }
    }),
  };
}

function ipHits(row: FlowFilterRow, value: string): BranchHint {
  let address: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    address = ipaddr.process(value);
  } catch {
    return { unavailable: "input_unavailable" };
  }
  const hits: boolean[] = [];
  for (const wanted of row.values) {
    try {
      hits.push(ipMatchParsed(address, wanted));
    } catch {
      console.warn({ event: "flow_filter_invalid_ip_rule", rule: wanted });
      return { unavailable: "invalid_configuration" };
    }
  }
  return { hits };
}

function regexHits(row: FlowFilterRow, value: string, dependencies: FlowFilterDependencies): BranchHint {
  if (!flowRegexEnabled(dependencies.env)) return { unavailable: "unsupported_pattern" };
  if (value.length > FLOW_REGEX_MAX_INPUT_LENGTH) return { unavailable: "input_unavailable" };
  const compiledList: Array<RegExp | null> = [];
  for (const wanted of row.values) {
    if (wanted === "@empty") {
      compiledList.push(null);
      continue;
    }
    const compiled = getCompiledFilterRegex(wanted);
    if (!compiled) return { unavailable: "invalid_configuration" };
    compiledList.push(compiled);
  }
  return {
    hits: row.values.map((wanted, idx) =>
      wanted === "@empty" ? value === "" : Boolean(compiledList[idx]?.test(value)),
    ),
  };
}

/** 通用参数列：number / ip / regex / 文本 子分派。 */
function inputHits(
  row: FlowFilterRow,
  definition: ReturnType<typeof flowFilterDefinition>,
  input: NormalizedClickInput,
  dependencies: FlowFilterDependencies,
): BranchHint {
  // evaluateRow 已前置守卫；此处仅满足类型收窄（防御未来直接调用）。
  if (!definition) return { unavailable: "unknown_filter" };
  const value = inputValue(row, input);
  if (!value || value.state === "unavailable") return { unavailable: "input_unavailable" };
  if (definition.control === "number") return numberHits(row, value.value);
  if (row.type === "ip") return ipHits(row, value.value);
  if (row.match === "regex") return regexHits(row, value.value, dependencies);
  return { hits: row.values.map((wanted) => textMatch(value.value, wanted, row)) };
}

function evaluateRow(
  row: FlowFilterRow,
  input: NormalizedClickInput,
  dependencies: FlowFilterDependencies,
): FlowFilterRowResult {
  const definition = flowFilterDefinition(row.type);
  if (!definition) return result(row.type, "unavailable", "unknown_filter");
  if (!row.values.length) return result(row.type, "ignored", "empty_values");
  if (row.values.some(unsupportedFilterPattern)) return result(row.type, "unavailable", "unsupported_pattern");
  if (flowFilterRowError(row)) return result(row.type, "unavailable", "invalid_configuration");
  let hint: BranchHint;
  if (row.type === "limit_clicks") hint = limitHits(row, dependencies);
  else if (row.type === "uniqueness") hint = uniquenessHits(row, dependencies);
  else if (row.type === "visitor_revisited") hint = visitorHits(row, input, dependencies);
  else if (["date", "day_of_week", "time_of_day"].includes(row.type)) hint = dateHits(row, input, dependencies);
  else hint = inputHits(row, definition, input, dependencies);
  if ("unavailable" in hint) return result(row.type, "unavailable", hint.unavailable);
  const hit = row.valueMode === "AND" ? hint.hits.every(Boolean) : hint.hits.some(Boolean);
  return result(row.type, (row.mode === "IS_NOT" ? !hit : hit) ? "match" : "no_match");
}

/** Strong three-state logic; the caller chooses an explicit policy for unavailable results. */
export function evaluateFlowFilters(
  config: FlowFilterConfig,
  input: NormalizedClickInput,
  dependencies: FlowFilterDependencies = {},
): FlowFilterResult {
  const rows = config.rows.map((row) => evaluateRow(row, input, dependencies));
  const active = rows.filter((row) => row.state !== "ignored");
  if (!active.length) return { state: "match", rows };
  if (config.mode === "OR") {
    if (active.some((row) => row.state === "match")) return { state: "match", rows };
    return { state: active.some((row) => row.state === "unavailable") ? "unavailable" : "no_match", rows };
  }
  if (active.some((row) => row.state === "no_match")) return { state: "no_match", rows };
  return { state: active.some((row) => row.state === "unavailable") ? "unavailable" : "match", rows };
}
