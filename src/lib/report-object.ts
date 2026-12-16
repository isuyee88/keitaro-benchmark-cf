/**
 * @module report-object
 * Thin barrel re-exporting object-report aggregations, workbench scope/metrics,
 * and dimension trend queries from `src/lib/report-object/*`.
 */

export {
  networkReport,
  overlayCosts,
  queryAllClickGroups,
  queryAllDimensionClicks,
} from "./report-object/aggregations";
export { mergeTrendDimensionRows, queryTrendDimensionPage } from "./report-object/trends-merge";
export {
  queryTrendDimensionConversions,
  TREND_CONV_DIM_COL,
  trendD1FilterClause,
  trendDimensionConversionQuery,
  trendDimensionSeriesQuery,
  trendDimensionTopQuery,
  trendFilterClause,
} from "./report-object/trends-query";
export type { TrendDimensionRow } from "./report-object/types";
export { mergeWorkbenchRum, readWorkbenchMetrics } from "./report-object/workbench-metrics";
export {
  readWorkbenchIds,
  readWorkbenchMembers,
  workbenchHasMembers,
  workbenchReadError,
  workbenchWindow,
} from "./report-object/workbench-scope";
