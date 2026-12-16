/**
 * @module shared/progression-report-metadata
 * Version, range limits, sampling metadata, and state/reason enums for progression reports.
 */
export { PROGRESSION_SCHEMA } from "./progression-constants";
/** Contract version identifier for progression summary reports. */
export const PROGRESSION_REPORT_VERSION = "progression-report.v1";
/** Maximum query time span (31 days in ms) for progression reports. */
export const PROGRESSION_MAX_RANGE_MS = 31 * 86_400_000;
/** Adaptive sampling metadata reported in progression responses. */
export const PROGRESSION_SAMPLING = { mode: "adaptive", weighting: "automatic", exact: false } as const;
/** Possible availability states for a progression report summary. */
export const PROGRESSION_STATES = ["not_enabled", "pending", "available", "partial", "unavailable"] as const;
/** Reason codes explaining why progression data is unavailable or partial. */
export const PROGRESSION_UNAVAILABLE_REASONS = [
  "coverage_unknown",
  "environment_unknown",
  "binding_missing",
  "scope_unavailable",
  "limiter_unavailable",
  "rate_limited",
  "query_failed",
  "invalid_response",
  "timeout",
] as const;
/** Union of unavailable/partial progression reason codes. */
export type ProgressionUnavailableReason = (typeof PROGRESSION_UNAVAILABLE_REASONS)[number];
/** Complete list of progression status reason codes. */
export const PROGRESSION_REASONS = [
  "capture_not_enabled",
  "awaiting_data",
  "coverage_incomplete",
  ...PROGRESSION_UNAVAILABLE_REASONS,
  "zero_denominator",
] as const;
