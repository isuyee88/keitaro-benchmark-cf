/**
 * @module shared/progression-report-contract
 * Zero-dependency request and response contracts for progression summary reports.
 */
import { PROGRESSION_SCHEMA } from "./progression-contract";
import {
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_SAMPLING,
  type ProgressionUnavailableReason,
} from "./progression-report-metadata";
import {
  hasExactKeys,
  isReason,
  isRecord,
  isReportId,
  isReportTime,
  isState,
  makeValidator,
  parseRange,
  parseRequest,
  parseScope,
  parseSummary,
  type ProgressionRange,
  type ProgressionReason,
  type ProgressionReportRequest,
  type ProgressionScope,
  type ProgressionState,
  type ProgressionSummary,
} from "./progression-report-validators";

export {
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_MAX_RANGE_MS,
  PROGRESSION_SAMPLING,
} from "./progression-report-metadata";
export type {
  ProgressionScope,
  ProgressionRange,
  ProgressionReportRequest,
  ProgressionReason,
  ProgressionState,
  ProgressionSummary,
};

/** Validator for numeric string entity IDs in progression report requests. */
export const progressionReportId = makeValidator<string>(
  (raw) => (isReportId(raw) ? raw : null),
  "Invalid progression report id",
);
/** Validator for ISO-8601 timestamp strings in progression report requests. */
export const progressionReportTime = makeValidator<string>(
  (raw) => (isReportTime(raw) ? raw : null),
  "Invalid progression report time",
);
/** Validator for progression report entity scope filter. */
export const progressionScopeSchema = makeValidator<ProgressionScope>(parseScope, "Invalid progression scope");
/** Validator for progression report start/end time range. */
export const progressionRangeSchema = makeValidator<ProgressionRange>(parseRange, "Invalid progression range");
/** Validator for the full progression report query request. */
export const progressionReportRequestSchema = makeValidator<ProgressionReportRequest>(
  parseRequest,
  "Invalid progression report request",
);
/** Validator for progression availability/fallback reason codes. */
export const progressionReasonSchema = makeValidator<ProgressionReason>(
  (raw) => (isReason(raw) ? raw : null),
  "Invalid progression reason",
);
/** Validator for progression report availability states. */
export const progressionStateSchema = makeValidator<ProgressionState>(
  (raw) => (isState(raw) ? raw : null),
  "Invalid progression state",
);
/** Business report contract. Synthetic diagnostics never satisfy capture authority. */
export const progressionSummarySchema = makeValidator<ProgressionSummary>(parseSummary, "Invalid progression summary");

const RESPONSE_KEYS = new Set(["ok", "summary"]);
/** Validator for the progression report API response envelope. */
export const progressionResponseSchema = makeValidator<{ ok: true; summary: ProgressionSummary }>((raw) => {
  if (!isRecord(raw) || !hasExactKeys(raw, RESPONSE_KEYS) || raw.ok !== true) return null;
  const summary = parseSummary(raw.summary);
  return summary ? { ok: true, summary } : null;
}, "Invalid progression response");

/** Only current trusted capability: no producer/control authority has been enabled. */
export function disabledProgressionSummary(
  request: ProgressionReportRequest,
  checkedAt: string,
  reason: "capture_not_enabled" | ProgressionUnavailableReason = "capture_not_enabled",
): ProgressionSummary {
  const state = reason === "capture_not_enabled" ? "not_enabled" : "unavailable";
  const metric = () => ({ value: null, state, reason }) as const;
  return {
    version: PROGRESSION_REPORT_VERSION,
    schema: PROGRESSION_SCHEMA,
    basis: "server-response-prepared-v1",
    population: "instrumented-v2",
    scope: { campaignId: request.campaignId, flowId: request.flowId },
    requestedRange: { since: request.since, until: request.until },
    timeAxis: "analytics-engine-timestamp",
    metrics: { lpViews: metric(), lpClicks: metric(), lpCtr: metric(), offerVisits: metric() },
    capture: { state, generation: null, evidence: null },
    coverage: {
      complete: false,
      coveredIntervals: [],
      missingIntervals: [{ since: request.since, until: request.until, reason }],
    },
    queryState: state === "not_enabled" ? "not_queried" : "unavailable",
    source: null,
    sampling: { ...PROGRESSION_SAMPLING },
    checkedAt,
    dataAsOf: null,
    stale: false,
  };
}
