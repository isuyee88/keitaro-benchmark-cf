/**
 * @module shared/progression-constants
 * Analytics Engine dataset names and probe prefixes for progression telemetry.
 */
/** Slot and dataset identities shared without importing runtime validation. */
export const PROGRESSION_SCHEMA = "progression.v1";
/** Analytics Engine dataset identifiers for progression events and probes. */
export const PROGRESSION_DATASETS = {
  production: "keitaro_progression_events",
  preview: "keitaro_progression_events_preview",
} as const;
/** Prefix identifying synthetic progression probe records. */
export const PROGRESSION_PROBE_PREFIX = "probe:";
