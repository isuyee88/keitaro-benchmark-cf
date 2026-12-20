/**
 * @module shared/progression-report-validators
 * Pure zero-dependency validation helpers for progression report contracts.
 */
import { PROGRESSION_SCHEMA } from "./progression-contract";
import {
  PROGRESSION_MAX_RANGE_MS,
  PROGRESSION_REASONS,
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_STATES,
  PROGRESSION_UNAVAILABLE_REASONS,
} from "./progression-report-metadata";

export type ParseResult<T> = { success: true; data: T } | { success: false; error: Error };
export type Validator<T> = { safeParse: (raw: unknown) => ParseResult<T>; parse: (raw: unknown) => T };

export type ProgressionReason = (typeof PROGRESSION_REASONS)[number];
export type ProgressionState = (typeof PROGRESSION_STATES)[number];
export interface ProgressionScope {
  campaignId: string;
  flowId: string;
}
export interface ProgressionRange {
  since: string;
  until: string;
}
export interface ProgressionReportRequest extends ProgressionScope, ProgressionRange {}
export interface ProgressionMetric {
  value: number | null;
  state: ProgressionState;
  reason: ProgressionReason | null;
}
export interface ProgressionMissingInterval extends ProgressionRange {
  reason: ProgressionReason;
}
export interface ProgressionSummary {
  version: typeof PROGRESSION_REPORT_VERSION;
  schema: typeof PROGRESSION_SCHEMA;
  basis: "server-response-prepared-v1";
  population: "instrumented-v2";
  scope: ProgressionScope;
  requestedRange: ProgressionRange;
  timeAxis: "analytics-engine-timestamp";
  metrics: {
    lpViews: ProgressionMetric;
    lpClicks: ProgressionMetric;
    lpCtr: ProgressionMetric;
    offerVisits: ProgressionMetric;
  };
  capture: { state: ProgressionState; generation: string | null; evidence: string | null };
  coverage: {
    complete: boolean;
    coveredIntervals: ProgressionRange[];
    missingIntervals: ProgressionMissingInterval[];
  };
  queryState: "not_queried" | "ready" | "unavailable";
  source: "ae" | null;
  sampling: { mode: "adaptive"; weighting: "automatic"; exact: false };
  checkedAt: string;
  dataAsOf: string | null;
  stale: boolean;
}

export function makeValidator<T>(parseFn: (raw: unknown) => T | null, message: string): Validator<T> {
  return {
    safeParse(raw: unknown): ParseResult<T> {
      const data = parseFn(raw);
      return data === null ? { success: false, error: new Error(message) } : { success: true, data };
    },
    parse(raw: unknown): T {
      const data = parseFn(raw);
      if (data === null) throw new Error(message);
      return data;
    },
  };
}

const ID_RE = /^[1-9][0-9]{0,19}$/;
const TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const GEN_RE = /^[A-Za-z0-9:_-]+$/;
const REASON_SET = new Set<string>(PROGRESSION_REASONS);
const STATE_SET = new Set<string>(PROGRESSION_STATES);
const QUERY_STATES = new Set<string>(["not_queried", "ready", "unavailable"]);

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const hasExactKeys = (obj: Record<string, unknown>, keys: ReadonlySet<string>): boolean =>
  Object.keys(obj).every((k) => keys.has(k));
export const isReportId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
export const isReason = (v: unknown): v is ProgressionReason => typeof v === "string" && REASON_SET.has(v);
export const isState = (v: unknown): v is ProgressionState => typeof v === "string" && STATE_SET.has(v);
export const isReportTime = (v: unknown): v is string => {
  if (typeof v !== "string" || !TIME_RE.test(v)) return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v;
};

const SCOPE_KEYS = new Set(["campaignId", "flowId"]);
const RANGE_KEYS = new Set(["since", "until"]);
const REQ_KEYS = new Set(["campaignId", "flowId", "since", "until"]);
const METRIC_KEYS = new Set(["value", "state", "reason"]);
const MISSING_KEYS = new Set(["since", "until", "reason"]);
const METRICS_KEYS = new Set(["lpViews", "lpClicks", "lpCtr", "offerVisits"]);
const CAPTURE_KEYS = new Set(["state", "generation", "evidence"]);
const COVERAGE_KEYS = new Set(["complete", "coveredIntervals", "missingIntervals"]);
const SAMPLING_KEYS = new Set(["mode", "weighting", "exact"]);
const SUMMARY_KEYS = new Set([
  "version",
  "schema",
  "basis",
  "population",
  "scope",
  "requestedRange",
  "timeAxis",
  "metrics",
  "capture",
  "coverage",
  "queryState",
  "source",
  "sampling",
  "checkedAt",
  "dataAsOf",
  "stale",
]);

export function parseScope(raw: unknown): ProgressionScope | null {
  if (!isRecord(raw) || !hasExactKeys(raw, SCOPE_KEYS)) return null;
  return isReportId(raw.campaignId) && isReportId(raw.flowId)
    ? { campaignId: raw.campaignId, flowId: raw.flowId }
    : null;
}

export function parseRange(raw: unknown): ProgressionRange | null {
  if (!isRecord(raw) || !hasExactKeys(raw, RANGE_KEYS)) return null;
  if (!isReportTime(raw.since) || !isReportTime(raw.until)) return null;
  const duration = Date.parse(raw.until) - Date.parse(raw.since);
  return duration > 0 && duration <= PROGRESSION_MAX_RANGE_MS ? { since: raw.since, until: raw.until } : null;
}

export function parseRequest(raw: unknown): ProgressionReportRequest | null {
  if (!isRecord(raw) || !hasExactKeys(raw, REQ_KEYS)) return null;
  const scope = parseScope({ campaignId: raw.campaignId, flowId: raw.flowId });
  const range = parseRange({ since: raw.since, until: raw.until });
  return scope && range ? { ...scope, ...range } : null;
}

function isTokenStr(v: unknown, forbidProbe: boolean): v is string {
  return (
    typeof v === "string" &&
    v.length >= 1 &&
    v.length <= 128 &&
    GEN_RE.test(v) &&
    (!forbidProbe || !v.startsWith("probe:"))
  );
}

function parseMetric(raw: unknown, safeInt: boolean): ProgressionMetric | null {
  if (!isRecord(raw) || !hasExactKeys(raw, METRIC_KEYS)) return null;
  const valOk =
    raw.value === null ||
    (typeof raw.value === "number" &&
      Number.isFinite(raw.value) &&
      raw.value >= 0 &&
      (!safeInt || raw.value <= Number.MAX_SAFE_INTEGER));
  const reasonOk = raw.reason === null || isReason(raw.reason);
  if (!valOk || !isState(raw.state) || !reasonOk) return null;
  return { value: raw.value as number | null, state: raw.state, reason: raw.reason as ProgressionReason | null };
}

function parseMissingInterval(raw: unknown): ProgressionMissingInterval | null {
  if (!isRecord(raw) || !hasExactKeys(raw, MISSING_KEYS)) return null;
  if (!isReportTime(raw.since) || !isReportTime(raw.until) || !isReason(raw.reason)) return null;
  return { since: raw.since, until: raw.until, reason: raw.reason };
}

function parseArray<T>(raw: unknown, maxLen: number, parseItem: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw) || raw.length > maxLen) return null;
  const out: T[] = [];
  for (const item of raw) {
    const parsed = parseItem(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function checkSummaryPartitions(summary: ProgressionSummary): boolean {
  const { coverage, requestedRange } = summary;
  const partitions = [...coverage.coveredIntervals, ...coverage.missingIntervals].sort((a, b) =>
    a.since.localeCompare(b.since),
  );
  if (
    !partitions.length ||
    partitions[0].since !== requestedRange.since ||
    partitions.at(-1)!.until !== requestedRange.until
  ) {
    return false;
  }
  if (
    partitions.some(
      (interval, i) =>
        Date.parse(interval.since) >= Date.parse(interval.until) ||
        (i > 0 && partitions[i - 1].until !== interval.since),
    )
  ) {
    return false;
  }
  return coverage.complete === (coverage.missingIntervals.length === 0);
}

function checkAvailableState(summary: ProgressionSummary): boolean {
  const { capture, metrics, coverage } = summary;
  if (
    !coverage.complete ||
    capture.generation === null ||
    capture.evidence === null ||
    summary.queryState !== "ready"
  ) {
    return false;
  }
  if ([metrics.lpViews, metrics.lpClicks, metrics.offerVisits].some((m) => m.value === null || m.reason !== null)) {
    return false;
  }
  const views = metrics.lpViews.value!;
  const clicks = metrics.lpClicks.value!;
  const offers = metrics.offerVisits.value!;
  if (clicks > offers + Math.max(1e-8, offers * Number.EPSILON * 8) || (offers === 0 && clicks !== 0)) return false;
  if (views === 0) return metrics.lpCtr.value === null && metrics.lpCtr.reason === "zero_denominator";
  const ratio = (100 * clicks) / views;
  return (
    Number.isFinite(ratio) &&
    metrics.lpCtr.reason === null &&
    metrics.lpCtr.value !== null &&
    Math.abs(metrics.lpCtr.value - ratio) <= Math.max(1e-8, ratio * Number.EPSILON * 8)
  );
}

function checkNotEnabledState(
  summary: ProgressionSummary,
  values: ProgressionSummary["metrics"][keyof ProgressionSummary["metrics"]][],
): boolean {
  const { capture, coverage } = summary;
  return (
    capture.generation === null &&
    capture.evidence === null &&
    summary.queryState === "not_queried" &&
    coverage.coveredIntervals.length === 0 &&
    values.every((m) => m.reason === "capture_not_enabled") &&
    coverage.missingIntervals.every((i) => i.reason === "capture_not_enabled")
  );
}

function checkPendingOrPartialState(
  summary: ProgressionSummary,
  values: ProgressionSummary["metrics"][keyof ProgressionSummary["metrics"]][],
): boolean {
  const { capture, coverage } = summary;
  if (capture.generation === null || capture.evidence === null) return false;
  if (capture.state === "pending") {
    return (
      coverage.complete &&
      (summary.queryState === "not_queried" || summary.queryState === "ready") &&
      values.every((m) => m.reason === "awaiting_data")
    );
  }
  return (
    !coverage.complete &&
    coverage.coveredIntervals.length > 0 &&
    values.every((m) => m.reason === "coverage_incomplete")
  );
}

function checkNonAvailableState(summary: ProgressionSummary): boolean {
  const values = Object.values(summary.metrics);
  if (values.some((m) => m.value !== null || m.reason === null || m.reason === "zero_denominator")) return false;
  if (summary.capture.state === "not_enabled") return checkNotEnabledState(summary, values);
  if (summary.capture.state === "unavailable") {
    return (
      summary.queryState === "unavailable" &&
      values.every((m) => PROGRESSION_UNAVAILABLE_REASONS.some((r) => r === m.reason))
    );
  }
  return checkPendingOrPartialState(summary, values);
}

function checkSummaryInvariants(summary: ProgressionSummary): boolean {
  if (Date.parse(summary.requestedRange.until) > Date.parse(summary.checkedAt)) return false;
  if (summary.dataAsOf !== null && Date.parse(summary.dataAsOf) > Date.parse(summary.checkedAt)) return false;
  if (!checkSummaryPartitions(summary)) return false;
  if (Object.values(summary.metrics).some((m) => m.state !== summary.capture.state)) return false;
  const queryOk =
    summary.queryState === "ready"
      ? summary.source === "ae" && summary.dataAsOf !== null
      : summary.source === null && summary.dataAsOf === null;
  if (!queryOk) return false;
  return summary.capture.state === "available" ? checkAvailableState(summary) : checkNonAvailableState(summary);
}

function hasSummaryLiterals(raw: Record<string, unknown>): boolean {
  return (
    raw.version === PROGRESSION_REPORT_VERSION &&
    raw.schema === PROGRESSION_SCHEMA &&
    raw.basis === "server-response-prepared-v1" &&
    raw.population === "instrumented-v2" &&
    raw.timeAxis === "analytics-engine-timestamp"
  );
}

function hasSummaryQueryMeta(raw: Record<string, unknown>): boolean {
  return (
    typeof raw.queryState === "string" &&
    QUERY_STATES.has(raw.queryState) &&
    (raw.source === null || raw.source === "ae") &&
    isReportTime(raw.checkedAt) &&
    (raw.dataAsOf === null || isReportTime(raw.dataAsOf)) &&
    typeof raw.stale === "boolean"
  );
}

function hasSummarySampling(raw: unknown): boolean {
  return (
    isRecord(raw) &&
    hasExactKeys(raw, SAMPLING_KEYS) &&
    raw.mode === "adaptive" &&
    raw.weighting === "automatic" &&
    raw.exact === false
  );
}

function parseSummaryHeader(raw: Record<string, unknown>): boolean {
  return hasSummaryLiterals(raw) && hasSummaryQueryMeta(raw) && hasSummarySampling(raw.sampling);
}

function parseSummaryMetrics(raw: unknown): ProgressionSummary["metrics"] | null {
  if (!isRecord(raw) || !hasExactKeys(raw, METRICS_KEYS)) return null;
  const lpViews = parseMetric(raw.lpViews, true);
  const lpClicks = parseMetric(raw.lpClicks, true);
  const lpCtr = parseMetric(raw.lpCtr, false);
  const offerVisits = parseMetric(raw.offerVisits, true);
  return lpViews && lpClicks && lpCtr && offerVisits ? { lpViews, lpClicks, lpCtr, offerVisits } : null;
}

function parseSummaryCapture(raw: unknown): ProgressionSummary["capture"] | null {
  if (!isRecord(raw) || !hasExactKeys(raw, CAPTURE_KEYS) || !isState(raw.state)) return null;
  const genOk = raw.generation === null || isTokenStr(raw.generation, true);
  const evOk = raw.evidence === null || isTokenStr(raw.evidence, false);
  return genOk && evOk
    ? { state: raw.state, generation: raw.generation as string | null, evidence: raw.evidence as string | null }
    : null;
}

function parseSummaryCoverage(raw: unknown): ProgressionSummary["coverage"] | null {
  if (!isRecord(raw) || !hasExactKeys(raw, COVERAGE_KEYS) || typeof raw.complete !== "boolean") return null;
  const coveredIntervals = parseArray(raw.coveredIntervals, 64, parseRange);
  const missingIntervals = parseArray(raw.missingIntervals, 64, parseMissingInterval);
  return coveredIntervals && missingIntervals ? { complete: raw.complete, coveredIntervals, missingIntervals } : null;
}

export function parseSummary(raw: unknown): ProgressionSummary | null {
  if (!isRecord(raw) || !hasExactKeys(raw, SUMMARY_KEYS) || !parseSummaryHeader(raw)) return null;
  const scope = parseScope(raw.scope);
  const requestedRange = parseRange(raw.requestedRange);
  const metrics = parseSummaryMetrics(raw.metrics);
  const capture = parseSummaryCapture(raw.capture);
  const coverage = parseSummaryCoverage(raw.coverage);
  if (!scope || !requestedRange || !metrics || !capture || !coverage) return null;
  const summary: ProgressionSummary = {
    version: PROGRESSION_REPORT_VERSION,
    schema: PROGRESSION_SCHEMA,
    basis: "server-response-prepared-v1",
    population: "instrumented-v2",
    scope,
    requestedRange,
    timeAxis: "analytics-engine-timestamp",
    metrics,
    capture,
    coverage,
    queryState: raw.queryState as ProgressionSummary["queryState"],
    source: raw.source as ProgressionSummary["source"],
    sampling: { mode: "adaptive", weighting: "automatic", exact: false },
    checkedAt: raw.checkedAt as string,
    dataAsOf: raw.dataAsOf as string | null,
    stale: raw.stale as boolean,
  };
  return checkSummaryInvariants(summary) ? summary : null;
}
