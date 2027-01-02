/**
 * @module web/lib/report/types
 * Core TypeScript interfaces and payload contracts for frontend report queries,
 * rows, pagination, coverage, and saved report presets.
 */

import type { Bucket, Dim, FilterableDim } from "./dimensions";

/** Single-dimension report row combining AE click metrics and D1 conversion metrics. */
export interface ReportRow {
  /** Dimension display value or fallback label. */
  name: string;
  clicks: number;
  uniques: number;
  cost: number;
  sales: number;
  leads: number;
  rejected: number;
  cpc: number;
  offers: number;
  conversions: number;
  revenue: number;
  payout: number;
  profit: number;
  cr: number;
  epc: number;
  roi: number;
  ttbAvg?: number;
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
  /** Landing page views from progression AE (`#465`). */
  lpViews?: number;
  /** Landing page clicks from progression AE (`#465`) or placement telemetry. */
  lpClicks?: number;
  /** Landing page CTR (`#465` or placement telemetry, 0..100). */
  lpCtr?: number;
  /** Placement telemetry micro-conversion metrics (`placement_stats`). */
  avgDwellMs?: number;
  avgScrollPct?: number;
  scrollOffer1Rate?: number;
  interactiveRate?: number;
  zoomRate?: number;
  behaviorSamples?: number;
  /** Bot click count (`#491`). */
  bots?: number;
  /** Stream-level unique clicks (`#491`). */
  streamUniques?: number;
  /** Global unique clicks (`#491`). */
  globalUniques?: number;
  /** Revenue from approved sales (`#491`). */
  revenueSale?: number;
  /** Revenue from approved leads (`#491`). */
  revenueLead?: number;
  /** Revenue from rejected conversions (`#491`). */
  revenueRejected?: number;
  /** Revenue from trash conversions (`#491`). */
  revenueTrash?: number;
}

/** Minimal row contract for legacy bar charts and simple tables. */
export type DimensionRow = Pick<ReportRow, "name" | "clicks" | "uniques">;

/** Conversion attribution timestamp basis. */
export type ConversionTimeBasis = "conversion" | "click";

/** Map of active filter strings keyed by {@link FilterableDim}. */
export type ReportFilters = Partial<Record<FilterableDim, string>>;

/** Entity-list filter parameters for scoped object reports. */
export interface EntityReportFilter {
  search?: string;
  state?: string;
  group?: string;
  source?: string;
  network?: string;
}

/** Options accepted by frontend report query functions. */
export interface ReportQueryOptions {
  signal?: AbortSignal;
  /** Restrict AE query to a single campaign (`index1`). */
  campaignId?: string;
  /** Merge D1 approved conversions and revenue. */
  metrics?: boolean;
  /** Optional exclusive upper bound ISO-8601 timestamp (`#53`). */
  untilIso?: string;
  /** Exact dimension filters applied to both click and conversion populations. */
  filters?: ReportFilters;
  /** Restrict a Sources dimension report to the current visible object list. */
  entityScope?: string;
  entityFilter?: EntityReportFilter;
  timeBasis?: ConversionTimeBasis;
}

/** Single time-bucketed point in a time series report. */
export interface TimeSeriesPoint extends ReportRow {
  bucket: string;
  conversionMetricsAvailable?: boolean;
}

/** Raw JSON response envelope from `/api/report/over` and `/api/report/networks`. */
export interface RawReportPayload {
  ok: true;
  dim?: Dim;
  since: string;
  bucket?: Bucket | null;
  metrics?: boolean;
  conversion_metrics_available?: boolean;
  currencies?: string[];
  coverage?: { truncated?: boolean; retentionDays?: number };
  rows: Array<Record<string, unknown>>;
}

/** AE 90-day retention truncation metadata (`#662`). */
export interface ReportCoverageResult {
  /** `true` when requested `since` predates the 90-day AE retention window. */
  coverageTruncated: boolean;
  /** AE retention window in days (present when `coverageTruncated` is `true`). */
  coverageRetentionDays?: number;
}

/** Paginated time-series report response with capability and coverage metadata. */
export interface TimeSeriesReportPage {
  rows: TimeSeriesPoint[];
  conversionMetricsAvailable: boolean;
  currencies?: string[];
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
}

/** Multi-dimension grouped report row. */
export interface GroupedRow {
  values: string[];
  clicks: number;
  uniques: number;
  cost: number;
  /** Bot click count (`#105`). */
  bots: number;
  sales: number;
  leads: number;
  rejected: number;
  cpc: number;
  offers: number;
  conversions: number;
  revenue: number;
  payout: number;
  profit: number;
  cr: number;
  epc: number;
  roi: number;
  ttbAvg?: number;
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
  avgDwellMs?: number;
  avgScrollPct?: number;
  scrollOffer1Rate?: number;
  interactiveRate?: number;
  lpCtr?: number;
  zoomRate?: number;
  behaviorSamples?: number;
}

/** Single page of a multi-dimension grouped report (`#36`). */
export interface GroupedReportPage {
  rows: GroupedRow[];
  hasMore: boolean;
  conversionMetricsAvailable: boolean;
  /** Dimension key → `{ rawValue → entityName }` for entity dimensions. */
  labels: Record<string, Record<string, string>>;
  currencies?: string[];
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
  rangeSource?: "d1" | "ae" | "d1+ae";
  rangeCoverageComplete?: boolean;
}

/** Layered historical report page from `GET /api/report/range` (`#1189`). */
export interface RangeReportPage {
  source: "d1" | "ae" | "d1+ae";
  rows: GroupedRow[];
  hasMore: boolean;
  coverageComplete: boolean;
  coverageHours: number;
  coverageRolled: number;
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
}

/** Landing page progression metrics row (`#465`). */
export interface LandingProgressionRow {
  landingId: string;
  lpViews: number;
  lpClicks: number;
  lpCtr: number | null;
}

/** Persisted custom report configuration preset. */
export interface SavedReportPreset {
  id: string;
  name: string;
  dims: string[];
  filters: Record<string, string>;
  range: string | null;
  since: string | null;
  until: string | null;
  timeBasis: "click" | "conversion";
  columns?: string[];
  createdAt: string;
  updatedAt: string;
}

/** Input payload for creating a {@link SavedReportPreset}. */
export interface SaveReportPresetInput {
  name: string;
  dims: string[];
  filters: Record<string, string>;
  range: string | null;
  since: string | null;
  until: string | null;
  timeBasis: "click" | "conversion";
  columns?: string[];
}
