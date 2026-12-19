/**
 * @module web/lib/report
 * Thin barrel re-exporting frontend report dimensions, types, normalizers,
 * filters, date ranges, formatters, and API queries from `web/src/lib/report/*`.
 */

export {
  BUCKETS,
  DIM_LABEL,
  DIMS,
  ENTITY_DIMENSION_KEYS,
  FILTERABLE_DIMS,
  GROUPING_DIMS,
  groupingDimLabel,
  isBucket,
  isDim,
  isGroupingDim,
  RUM_DIM_LABEL,
  RUM_DIMS,
  TIME_DIM_LABEL,
  TIME_DIMS,
  type Bucket,
  type Dim,
  type FilterableDim,
  type GroupingDim,
  type RumDim,
  type TimeDim,
} from "./report/dimensions";
export { reportFiltersToRules, reportRulesToFilters } from "./report/filters";
export { bucketLabel, fmtDateTime, fmtInt, fmtMetricMoney, fmtMoney, fmtPct, rangeLabel } from "./report/formatters";
export {
  buildQs,
  decodeLandingProgression,
  normalizeDimensionReportRows,
  normalizeReportRow,
  normalizeTimeSeriesReportPage,
  num,
  pickRumFields,
  reportCoverage,
} from "./report/normalize";
export {
  deleteReportPreset,
  fetchDimensionReport,
  fetchLandingProgression,
  fetchNetworkReport,
  fetchSavedReports,
  fetchTimeSeriesReport,
  fetchTimeSeriesReportPage,
  saveReportPreset,
} from "./report/queries";
export {
  AE_RETENTION_WINDOW_MS,
  fetchGroupedReport,
  fetchGroupedReportPages,
  fetchRangeReport,
  isOverAeRetentionWindow,
} from "./report/queries-grouped";
export {
  dayKeyRange,
  dayKeyRangeTz,
  presetRange,
  rangeHours,
  RANGES,
  sinceFromHours,
  startOfLocalDay,
  startOfLocalDayTz,
  type RangeKey,
} from "./report/ranges";
export type {
  ConversionTimeBasis,
  DimensionRow,
  EntityReportFilter,
  GroupedReportPage,
  GroupedRow,
  LandingProgressionRow,
  RangeReportPage,
  RawReportPayload,
  ReportCoverageResult,
  ReportFilters,
  ReportQueryOptions,
  ReportRow,
  SavedReportPreset,
  SaveReportPresetInput,
  TimeSeriesPoint,
  TimeSeriesReportPage,
} from "./report/types";
