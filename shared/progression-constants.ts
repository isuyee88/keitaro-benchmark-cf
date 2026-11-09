/** Slot and dataset identities shared without importing runtime validation. */
export const PROGRESSION_SCHEMA = "progression.v1";
export const PROGRESSION_DATASETS = {
  production: "keitaro_progression_events",
  preview: "keitaro_progression_events_preview",
} as const;
export const PROGRESSION_PROBE_PREFIX = "probe:";
