export { PROGRESSION_SCHEMA } from "./progression-constants";
export const PROGRESSION_REPORT_VERSION = "progression-report.v1";
export const PROGRESSION_MAX_RANGE_MS = 31 * 86_400_000;
export const PROGRESSION_SAMPLING = { mode: "adaptive", weighting: "automatic", exact: false } as const;
export const PROGRESSION_STATES = ["not_enabled", "pending", "available", "partial", "unavailable"] as const;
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
export type ProgressionUnavailableReason = (typeof PROGRESSION_UNAVAILABLE_REASONS)[number];
export const PROGRESSION_REASONS = [
  "capture_not_enabled",
  "awaiting_data",
  "coverage_incomplete",
  ...PROGRESSION_UNAVAILABLE_REASONS,
  "zero_denominator",
] as const;
