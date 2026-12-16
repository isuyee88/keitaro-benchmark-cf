/**
 * @module shared/progression-report-contract
 * Request and response Zod contracts for progression summary reports.
 */
import { z } from "zod";
import { PROGRESSION_SCHEMA } from "./progression-contract";
import {
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_MAX_RANGE_MS,
  PROGRESSION_SAMPLING,
  PROGRESSION_REASONS,
  PROGRESSION_STATES,
  PROGRESSION_UNAVAILABLE_REASONS,
  type ProgressionUnavailableReason,
} from "./progression-report-metadata";
export {
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_MAX_RANGE_MS,
  PROGRESSION_SAMPLING,
} from "./progression-report-metadata";

/** Zod schema for numeric string entity IDs in progression report requests. */
export const progressionReportId = z.string().regex(/^[1-9][0-9]{0,19}$/);
/** Zod schema for ISO-8601 timestamp strings in progression report requests. */
export const progressionReportTime = z.string().refine((value) => {
  const ms = Date.parse(value);
  return (
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(ms) &&
    new Date(ms).toISOString() === value
  );
});
/** Zod schema for progression report entity scope filter. */
export const progressionScopeSchema = z
  .object({ campaignId: progressionReportId, flowId: progressionReportId })
  .strict();
/** Zod schema for progression report start/end time range. */
export const progressionRangeSchema = z
  .object({ since: progressionReportTime, until: progressionReportTime })
  .strict()
  .refine((range) => {
    const duration = Date.parse(range.until) - Date.parse(range.since);
    return duration > 0 && duration <= PROGRESSION_MAX_RANGE_MS;
  });
/** Zod schema for the full progression report query request. */
export const progressionReportRequestSchema = z
  .object({
    campaignId: progressionReportId,
    flowId: progressionReportId,
    since: progressionReportTime,
    until: progressionReportTime,
  })
  .strict()
  .refine((request) => progressionRangeSchema.safeParse({ since: request.since, until: request.until }).success);
/** Inferred progression report scope filter. */
export type ProgressionScope = z.infer<typeof progressionScopeSchema>;
/** Inferred progression report time range. */
export type ProgressionRange = z.infer<typeof progressionRangeSchema>;
/** Inferred progression report request payload. */
export type ProgressionReportRequest = z.infer<typeof progressionReportRequestSchema>;

/** Zod schema for progression availability/fallback reason codes. */
export const progressionReasonSchema = z.enum(PROGRESSION_REASONS);
/** Inferred progression reason code. */
export type ProgressionReason = z.infer<typeof progressionReasonSchema>;
/** Zod schema for progression report availability states. */
export const progressionStateSchema = z.enum(PROGRESSION_STATES);
/** Inferred progression report availability state. */
export type ProgressionState = z.infer<typeof progressionStateSchema>;
const metricSchema = z
  .object({
    value: z.number().nonnegative().nullable(),
    state: progressionStateSchema,
    reason: progressionReasonSchema.nullable(),
  })
  .strict();
const countMetricSchema = metricSchema.refine(
  (metric) => metric.value === null || metric.value <= Number.MAX_SAFE_INTEGER,
);
const missingIntervalSchema = z
  .object({ since: progressionReportTime, until: progressionReportTime, reason: progressionReasonSchema })
  .strict();
const generationSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9:_-]+$/)
  .refine((value) => !value.startsWith("probe:"));

/** Business report contract. Synthetic diagnostics never satisfy capture authority. */
export const progressionSummarySchema = z
  .object({
    version: z.literal(PROGRESSION_REPORT_VERSION),
    schema: z.literal(PROGRESSION_SCHEMA),
    basis: z.literal("server-response-prepared-v1"),
    population: z.literal("instrumented-v2"),
    scope: progressionScopeSchema,
    requestedRange: progressionRangeSchema,
    timeAxis: z.literal("analytics-engine-timestamp"),
    metrics: z
      .object({
        lpViews: countMetricSchema,
        lpClicks: countMetricSchema,
        lpCtr: metricSchema,
        offerVisits: countMetricSchema,
      })
      .strict(),
    capture: z
      .object({
        state: progressionStateSchema,
        generation: generationSchema.nullable(),
        evidence: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[A-Za-z0-9:_-]+$/)
          .nullable(),
      })
      .strict(),
    coverage: z
      .object({
        complete: z.boolean(),
        coveredIntervals: z.array(progressionRangeSchema).max(64),
        missingIntervals: z.array(missingIntervalSchema).max(64),
      })
      .strict(),
    queryState: z.enum(["not_queried", "ready", "unavailable"]),
    source: z.literal("ae").nullable(),
    sampling: z
      .object({ mode: z.literal("adaptive"), weighting: z.literal("automatic"), exact: z.literal(false) })
      .strict(),
    checkedAt: progressionReportTime,
    dataAsOf: progressionReportTime.nullable(),
    stale: z.boolean(),
  })
  .strict()
  .refine((summary) => {
    const { capture, metrics, coverage, requestedRange } = summary;
    if (Date.parse(requestedRange.until) > Date.parse(summary.checkedAt)) return false;
    if (summary.dataAsOf !== null && Date.parse(summary.dataAsOf) > Date.parse(summary.checkedAt)) return false;
    const partitions = [...coverage.coveredIntervals, ...coverage.missingIntervals].sort((a, b) =>
      a.since.localeCompare(b.since),
    );
    if (
      !partitions.length ||
      partitions[0].since !== requestedRange.since ||
      partitions.at(-1)!.until !== requestedRange.until
    )
      return false;
    if (
      partitions.some(
        (interval, i) =>
          Date.parse(interval.since) >= Date.parse(interval.until) ||
          (i > 0 && partitions[i - 1].until !== interval.since),
      )
    )
      return false;
    if (coverage.complete !== (coverage.missingIntervals.length === 0)) return false;
    if (Object.values(metrics).some((metric) => metric.state !== capture.state)) return false;
    if (
      summary.queryState === "ready"
        ? summary.source !== "ae" || summary.dataAsOf === null
        : summary.source !== null || summary.dataAsOf !== null
    )
      return false;
    if (capture.state === "available") {
      if (
        !coverage.complete ||
        capture.generation === null ||
        capture.evidence === null ||
        summary.queryState !== "ready"
      )
        return false;
      if (
        [metrics.lpViews, metrics.lpClicks, metrics.offerVisits].some(
          (metric) => metric.value === null || metric.reason !== null,
        )
      )
        return false;
      const views = metrics.lpViews.value!,
        clicks = metrics.lpClicks.value!,
        offers = metrics.offerVisits.value!;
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
    if (
      Object.values(metrics).some(
        (metric) => metric.value !== null || metric.reason === null || metric.reason === "zero_denominator",
      )
    )
      return false;
    if (capture.state === "not_enabled")
      return (
        capture.generation === null &&
        capture.evidence === null &&
        summary.queryState === "not_queried" &&
        coverage.coveredIntervals.length === 0 &&
        Object.values(metrics).every((metric) => metric.reason === "capture_not_enabled") &&
        coverage.missingIntervals.every((interval) => interval.reason === "capture_not_enabled")
      );
    if (capture.state === "unavailable")
      return (
        summary.queryState === "unavailable" &&
        Object.values(metrics).every((metric) =>
          PROGRESSION_UNAVAILABLE_REASONS.some((reason) => reason === metric.reason),
        )
      );
    if (capture.generation === null || capture.evidence === null) return false;
    if (capture.state === "pending")
      return (
        coverage.complete &&
        (summary.queryState === "not_queried" || summary.queryState === "ready") &&
        Object.values(metrics).every((metric) => metric.reason === "awaiting_data")
      );
    return (
      !coverage.complete &&
      coverage.coveredIntervals.length > 0 &&
      Object.values(metrics).every((metric) => metric.reason === "coverage_incomplete")
    );
  });
/** Inferred progression report summary payload. */
export type ProgressionSummary = z.infer<typeof progressionSummarySchema>;
/** Zod schema for the progression report API response envelope. */
export const progressionResponseSchema = z.object({ ok: z.literal(true), summary: progressionSummarySchema }).strict();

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
