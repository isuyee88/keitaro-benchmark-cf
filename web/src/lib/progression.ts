import type {
  ProgressionRange,
  ProgressionReason,
  ProgressionReportRequest,
  ProgressionState,
  ProgressionSummary,
} from "../../../shared/progression-report-contract";
import {
  PROGRESSION_MAX_RANGE_MS,
  PROGRESSION_REASONS,
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_SCHEMA,
  PROGRESSION_STATES,
  PROGRESSION_UNAVAILABLE_REASONS,
} from "../../../shared/progression-report-metadata";
import { ApiError, apiFetch } from "./api";
import { formatNumber } from "./display-format";

type Metric = ProgressionSummary["metrics"]["lpViews"];
type MissingInterval = ProgressionSummary["coverage"]["missingIntervals"][number];
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const time = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const id = (value: unknown): value is string => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
const reason = (value: unknown): value is ProgressionReason =>
  PROGRESSION_REASONS.some((candidate) => candidate === value);
const state = (value: unknown): value is ProgressionState =>
  PROGRESSION_STATES.some((candidate) => candidate === value);
const generation = (value: unknown): boolean =>
  typeof value === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(value) && !value.startsWith("probe:");
function range(value: unknown): value is ProgressionRange {
  return (
    exact(value, ["since", "until"]) &&
    time(value.since) &&
    time(value.until) &&
    Date.parse(value.until) > Date.parse(value.since) &&
    Date.parse(value.until) - Date.parse(value.since) <= PROGRESSION_MAX_RANGE_MS
  );
}
function missing(value: unknown): value is MissingInterval {
  return (
    exact(value, ["since", "until", "reason"]) &&
    range({ since: value.since, until: value.until }) &&
    reason(value.reason)
  );
}
function metric(value: unknown): value is Metric {
  return (
    exact(value, ["value", "state", "reason"]) &&
    state(value.state) &&
    (value.reason === null || reason(value.reason)) &&
    (value.value === null || (typeof value.value === "number" && Number.isFinite(value.value) && value.value >= 0))
  );
}

/** Independent strict wire decoder; avoids importing Zod into the SPA bundle. */
function summary(value: unknown): value is ProgressionSummary {
  if (
    !exact(value, [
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
    ]) ||
    value.version !== PROGRESSION_REPORT_VERSION ||
    value.schema !== PROGRESSION_SCHEMA ||
    value.basis !== "server-response-prepared-v1" ||
    value.population !== "instrumented-v2" ||
    value.timeAxis !== "analytics-engine-timestamp" ||
    !time(value.checkedAt) ||
    (value.dataAsOf !== null && !time(value.dataAsOf)) ||
    typeof value.stale !== "boolean"
  )
    return false;
  if (
    !exact(value.scope, ["campaignId", "flowId"]) ||
    !id(value.scope.campaignId) ||
    !id(value.scope.flowId) ||
    !range(value.requestedRange) ||
    Date.parse(value.requestedRange.until) > Date.parse(value.checkedAt) ||
    (typeof value.dataAsOf === "string" && Date.parse(value.dataAsOf) > Date.parse(value.checkedAt))
  )
    return false;
  if (
    !exact(value.sampling, ["mode", "weighting", "exact"]) ||
    value.sampling.mode !== "adaptive" ||
    value.sampling.weighting !== "automatic" ||
    value.sampling.exact !== false
  )
    return false;
  if (
    !exact(value.capture, ["state", "generation", "evidence"]) ||
    !state(value.capture.state) ||
    (value.capture.generation !== null && !generation(value.capture.generation)) ||
    (value.capture.evidence !== null &&
      (typeof value.capture.evidence !== "string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(value.capture.evidence)))
  )
    return false;
  if (!exact(value.metrics, ["lpViews", "lpClicks", "lpCtr", "offerVisits"])) return false;
  const { lpViews, lpClicks, lpCtr, offerVisits } = value.metrics;
  if (!metric(lpViews) || !metric(lpClicks) || !metric(lpCtr) || !metric(offerVisits)) return false;
  const metrics = [lpViews, lpClicks, lpCtr, offerVisits];
  const captureState = value.capture.state;
  if (
    metrics.some((item) => item.state !== captureState) ||
    [lpViews, lpClicks, offerVisits].some((item) => item.value !== null && item.value > Number.MAX_SAFE_INTEGER)
  )
    return false;
  if (
    !exact(value.coverage, ["complete", "coveredIntervals", "missingIntervals"]) ||
    typeof value.coverage.complete !== "boolean"
  )
    return false;
  const covered = value.coverage.coveredIntervals,
    absent = value.coverage.missingIntervals;
  if (
    !Array.isArray(covered) ||
    covered.length > 64 ||
    !covered.every(range) ||
    !Array.isArray(absent) ||
    absent.length > 64 ||
    !absent.every(missing)
  )
    return false;
  const partitions = [...covered, ...absent].sort((a, b) => a.since.localeCompare(b.since));
  if (
    !partitions.length ||
    partitions[0].since !== value.requestedRange.since ||
    partitions.at(-1)!.until !== value.requestedRange.until ||
    partitions.some((interval, i) => i > 0 && partitions[i - 1].until !== interval.since) ||
    value.coverage.complete !== (absent.length === 0)
  )
    return false;
  if (typeof value.queryState !== "string" || !["ready", "not_queried", "unavailable"].includes(value.queryState))
    return false;
  if (
    value.queryState === "ready"
      ? value.source !== "ae" || value.dataAsOf === null
      : value.source !== null || value.dataAsOf !== null
  )
    return false;
  if (value.capture.state === "available") {
    if (
      !value.coverage.complete ||
      value.capture.generation === null ||
      value.capture.evidence === null ||
      value.queryState !== "ready" ||
      [lpViews, lpClicks, offerVisits].some((item) => item.value === null || item.reason !== null)
    )
      return false;
    const views = lpViews.value!,
      clicks = lpClicks.value!,
      offers = offerVisits.value!;
    if (clicks > offers + Math.max(1e-8, offers * Number.EPSILON * 8) || (offers === 0 && clicks !== 0)) return false;
    if (views === 0) return lpCtr.value === null && lpCtr.reason === "zero_denominator";
    const ratio = (100 * clicks) / views;
    return (
      Number.isFinite(ratio) &&
      lpCtr.reason === null &&
      lpCtr.value !== null &&
      Math.abs(lpCtr.value - ratio) <= Math.max(1e-8, ratio * Number.EPSILON * 8)
    );
  }
  if (metrics.some((item) => item.value !== null || item.reason === null || item.reason === "zero_denominator"))
    return false;
  if (value.capture.state === "not_enabled")
    return (
      value.capture.generation === null &&
      value.capture.evidence === null &&
      value.queryState === "not_queried" &&
      covered.length === 0 &&
      metrics.every((item) => item.reason === "capture_not_enabled") &&
      absent.every((interval) => interval.reason === "capture_not_enabled")
    );
  if (value.capture.state === "unavailable")
    return (
      value.queryState === "unavailable" &&
      metrics.every((item) => PROGRESSION_UNAVAILABLE_REASONS.some((reason) => reason === item.reason))
    );
  if (value.capture.generation === null || value.capture.evidence === null) return false;
  if (value.capture.state === "pending")
    return (
      value.coverage.complete &&
      (value.queryState === "not_queried" || value.queryState === "ready") &&
      metrics.every((item) => item.reason === "awaiting_data")
    );
  return (
    !value.coverage.complete && covered.length > 0 && metrics.every((item) => item.reason === "coverage_incomplete")
  );
}

export function parseProgressionResponse(value: unknown, request: ProgressionReportRequest): ProgressionSummary {
  if (
    !exact(value, ["ok", "summary"]) ||
    value.ok !== true ||
    !summary(value.summary) ||
    value.summary.scope.campaignId !== request.campaignId ||
    value.summary.scope.flowId !== request.flowId ||
    value.summary.requestedRange.since !== request.since ||
    value.summary.requestedRange.until !== request.until
  )
    throw new ApiError("LP/Offer 指标响应无效", 502, "invalid_progression_response");
  return value.summary;
}
export const progressionQueryKey = (request: ProgressionReportRequest) =>
  [
    "flow-progression",
    PROGRESSION_REPORT_VERSION,
    PROGRESSION_SCHEMA,
    request.campaignId,
    request.flowId,
    request.since,
    request.until,
  ] as const;
export function progressionRequestRange(period: "24h" | "7d" | "30d", now = Date.now()): ProgressionRange {
  return {
    since: new Date(now - { "24h": 1, "7d": 7, "30d": 30 }[period] * 86_400_000).toISOString(),
    until: new Date(now).toISOString(),
  };
}
export async function fetchProgressionSummary(
  request: ProgressionReportRequest,
  signal?: AbortSignal,
): Promise<ProgressionSummary> {
  const params = new URLSearchParams({
    campaign_id: request.campaignId,
    flow_id: request.flowId,
    since_iso: request.since,
    until_iso: request.until,
  });
  return parseProgressionResponse(
    await apiFetch<unknown>(`/api/report/progression?${params}`, { cache: "no-store", timeoutMs: 6000, signal }),
    request,
  );
}
export function formatProgressionMetric(value: Metric, percent = false, locale = "en-US"): string {
  return value.state !== "available" || value.value === null || !Number.isFinite(value.value)
    ? "—"
    : formatNumber(value.value, { maximumSignificantDigits: 6 }, locale) + (percent ? "%" : "");
}
export type ProgressionLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

const DEFAULT_STATE_LABELS: Record<ProgressionState, string> = {
  not_enabled: "此 Flow 尚未启用 LP/Offer 事件采集。历史入口点击无法推算这些指标。",
  pending: "采集数据仍在等待可用，请稍后刷新。",
  partial: "请求时段覆盖不完整，无法给出完整指标。",
  unavailable: "LP/Offer 指标暂时不可用。",
  available: "服务器准备响应的采样估计；不代表浏览器加载、唯一访客或入口点击 cohort。",
};

export const progressionStateLabel = (value: ProgressionState, t?: ProgressionLabelResolver): string =>
  t ? t(`flowProgression.state.${value}`, DEFAULT_STATE_LABELS[value] ?? String(value)) : DEFAULT_STATE_LABELS[value];
