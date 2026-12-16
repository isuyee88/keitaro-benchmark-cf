/**
 * @module web/lib/report/dimensions
 * Dimension keys, grouping dimensions, time buckets, display labels,
 * and type guards mirrored from the backend report whitelist.
 */

/** Standard report dimension keys (entity, sub-ID, and visitor attributes). */
export type Dim =
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "subId"
  | "subId1"
  | "subId2"
  | "subId3"
  | "subId4"
  | "subId5"
  | "country"
  | "device"
  | "os"
  | "browser";

/** Dimensions that reference an entity table and therefore carry an id→name label map. */
export const ENTITY_DIMENSION_KEYS: ReadonlySet<Dim> = new Set<Dim>([
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
]);

/** Ordered list of all standard report dimensions. */
export const DIMS: Dim[] = [
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "subId",
  "subId1",
  "subId2",
  "subId3",
  "subId4",
  "subId5",
  "country",
  "device",
  "os",
  "browser",
];

/** Human-readable display labels for {@link Dim} values. */
export const DIM_LABEL: Record<Dim, string> = {
  campaignId: "Campaign",
  offerId: "Offer",
  flowId: "Flow",
  landingId: "Landing page",
  sourceId: "Source",
  subId: "Sub ID",
  subId1: "Sub ID 1",
  subId2: "Sub ID 2",
  subId3: "Sub ID 3",
  subId4: "Sub ID 4",
  subId5: "Sub ID 5",
  country: "GEO",
  device: "Device",
  os: "OS",
  browser: "Browser",
};

/** Calendar/time grouping dimensions (`#492`). */
export type TimeDim = "year" | "month" | "week" | "weekday" | "day" | "hour";

/** Ordered list of all {@link TimeDim} values. */
export const TIME_DIMS: TimeDim[] = ["year", "month", "week", "weekday", "day", "hour"];

/** Real-User Monitoring (RUM) grouping dimensions. */
export type RumDim = "rumHost" | "rumPath";

/** Ordered list of all {@link RumDim} values. */
export const RUM_DIMS: RumDim[] = ["rumHost", "rumPath"];

/** Dimensions that can be used in report filters. */
export type FilterableDim = Dim | RumDim;

/** Ordered list of all {@link FilterableDim} values. */
export const FILTERABLE_DIMS: FilterableDim[] = [...DIMS, ...RUM_DIMS];

/** Any dimension supported by multi-dimension grouped reports. */
export type GroupingDim = Dim | TimeDim | RumDim;

/** Ordered list of all {@link GroupingDim} values. */
export const GROUPING_DIMS: GroupingDim[] = [...DIMS, ...TIME_DIMS, ...RUM_DIMS];

/**
 * Type guard checking whether a string is a valid {@link GroupingDim}.
 *
 * @param value - Candidate dimension key.
 * @returns `true` if `value` is in {@link GROUPING_DIMS}.
 */
export function isGroupingDim(value: string): value is GroupingDim {
  return (
    (DIMS as string[]).includes(value) ||
    (TIME_DIMS as string[]).includes(value) ||
    (RUM_DIMS as string[]).includes(value)
  );
}

/** Human-readable display labels for {@link TimeDim} values. */
export const TIME_DIM_LABEL: Record<TimeDim, string> = {
  year: "Year",
  month: "Month",
  week: "Week",
  weekday: "Weekday",
  day: "Day",
  hour: "Hour",
};

/** Human-readable display labels for {@link RumDim} values. */
export const RUM_DIM_LABEL: Record<RumDim, string> = {
  rumHost: "RUM Host",
  rumPath: "RUM Path",
};

/**
 * Returns the display label for any {@link GroupingDim}.
 *
 * @param dim - Grouping dimension key.
 * @returns Human-readable label string.
 */
export function groupingDimLabel(dim: GroupingDim): string {
  if (dim in TIME_DIM_LABEL) return TIME_DIM_LABEL[dim as TimeDim];
  if (dim in RUM_DIM_LABEL) return RUM_DIM_LABEL[dim as RumDim];
  return DIM_LABEL[dim as Dim];
}

/**
 * Type guard checking whether a string is a standard {@link Dim}.
 *
 * @param v - Candidate dimension string.
 * @returns `true` if `v` is a valid {@link Dim}.
 */
export function isDim(v: string | null | undefined): v is Dim {
  return !!v && (DIMS as string[]).includes(v);
}

/** Time bucket granularities supported by `/api/report/over`. */
export type Bucket = "hour" | "day" | "month" | "weekday";

/** Selectable time bucket options with display labels. */
export const BUCKETS: Array<{ key: Bucket; label: string }> = [
  { key: "hour", label: "Hours" },
  { key: "day", label: "Days" },
  { key: "month", label: "Months" },
  { key: "weekday", label: "Weekdays" },
];

/**
 * Type guard checking whether a string is a valid {@link Bucket}.
 *
 * @param v - Candidate bucket string.
 * @returns `true` if `v` is one of `"hour" | "day" | "month" | "weekday"`.
 */
export function isBucket(v: string | null | undefined): v is Bucket {
  return v === "hour" || v === "day" || v === "month" || v === "weekday";
}
