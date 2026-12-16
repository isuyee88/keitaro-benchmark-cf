/**
 * @module web/src/pages/trends/constants
 * Metric definitions, column preferences, and chart option lists for the Trends page.
 */
import ToneValue from "../../components/ToneValue";
import { fmtInt, fmtMetricMoney, fmtPct, type TimeSeriesPoint } from "../../lib/report";
import type { TrendDimensionPoint, TrendMetricRow } from "../../lib/report-dimension";
import { gradeCwvMetric, rumGradeClass } from "../../lib/rum-grade";

/**
 * Time granularity tab keys rendered in the Trends header.
 */
export type Segment = "Months" | "Weekdays" | "Days" | "Hours";

/**
 * All available metric columns for the Trends table and CSV export.
 */
export const METRICS = [
  { key: "clicks", label: "Clicks", render: (r: TrendMetricRow) => fmtInt(r.clicks) },
  // #347 P0：本列数据是 campaign 层判重（AE d1 聚合），旧标签 "UC (global)" 名不副实——
  // global 层为 Phase 2（GLOBAL_UNIQUE_DO）落地前的误标，先修正为实际口径。
  { key: "uniques", label: "UC (campaign)", render: (r: TrendMetricRow) => fmtInt(r.uniques) },
  { key: "conversions", label: "Conv.", render: (r: TrendMetricRow) => fmtInt(r.conversions) },
  { key: "revenue", label: "Revenue", render: (r: TrendMetricRow) => fmtMetricMoney(r.revenue, "revenue") },
  { key: "cost", label: "Cost", render: (r: TrendMetricRow) => fmtMetricMoney(r.cost, "cost") },
  // #676：正 profit/roi 用 tc-prof（绿字+喷涂底+左缘），负值 tc-neg。
  {
    key: "profit",
    label: "Profit/Loss (all)",
    render: (r: TrendMetricRow) => <ToneValue value={r.profit} text={fmtMetricMoney(r.profit, "profit")} prof />,
  },
  { key: "cr", label: "CR", render: (r: TrendMetricRow) => fmtPct(r.cr) },
  { key: "epc", label: "EPC (all)", render: (r: TrendMetricRow) => fmtMetricMoney(r.epc, "epc") },
  {
    key: "roi",
    label: "ROI (all)",
    render: (r: TrendMetricRow) => <ToneValue value={r.roi} text={fmtPct(r.roi)} prof />,
  },
  { key: "payout", label: "Payout", render: (r: TrendMetricRow) => fmtMetricMoney(r.payout, "payout") },
  { key: "sales", label: "Sales", render: (r: TrendMetricRow) => fmtInt(r.sales) },
  { key: "leads", label: "Leads", render: (r: TrendMetricRow) => fmtInt(r.leads) },
  { key: "rejected", label: "Rejected", render: (r: TrendMetricRow) => fmtInt(r.rejected) },
  { key: "cpc", label: "CPC", render: (r: TrendMetricRow) => fmtMetricMoney(r.cpc, "cpc") },
  {
    key: "ttbAvg",
    label: "Worker avg (ms)",
    render: (r: TrendMetricRow) => (r.ttbAvg == null ? "—" : fmtInt(r.ttbAvg)),
  },
  {
    key: "ttfbP75",
    label: "TTFB P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.ttfbP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("ttfbP75", r.ttfbP75))}>{fmtInt(r.ttfbP75)}</span>
      ),
  },
  {
    key: "lcpP75",
    label: "LCP P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.lcpP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("lcpP75", r.lcpP75))}>{fmtInt(r.lcpP75)}</span>
      ),
  },
  {
    key: "clsP75",
    label: "CLS P75",
    render: (r: TrendMetricRow) =>
      r.clsP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("clsP75", r.clsP75))}>{r.clsP75.toFixed(3)}</span>
      ),
  },
  {
    key: "inpP75",
    label: "INP P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.inpP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("inpP75", r.inpP75))}>{fmtInt(r.inpP75)}</span>
      ),
  },
  {
    key: "fcpP75",
    label: "FCP P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.fcpP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("fcpP75", r.fcpP75))}>{fmtInt(r.fcpP75)}</span>
      ),
  },
  {
    key: "rumSamples",
    label: "RUM samples",
    render: (r: TrendMetricRow) => (r.rumSamples == null ? "—" : fmtInt(r.rumSamples)),
  },
] as const;

/**
 * Union of valid Trends metric column keys.
 */
export type MetricKey = (typeof METRICS)[number]["key"];

/**
 * Plain-text formatters for CSV export (avoiding React node stringification).
 */
export const METRIC_EXPORT_TEXT: Partial<Record<MetricKey, (row: TrendMetricRow) => string>> = {
  cost: (row) => String(row.cost ?? ""),
  revenue: (row) => String(row.revenue ?? ""),
  profit: (row) => fmtMetricMoney(row.profit, "profit"),
  roi: (row) => fmtPct(row.roi),
  ttbAvg: (row) => (row.ttbAvg == null ? "—" : fmtInt(row.ttbAvg)),
  ttfbP75: (row) => (row.ttfbP75 == null ? "—" : fmtInt(row.ttfbP75)),
  lcpP75: (row) => (row.lcpP75 == null ? "—" : fmtInt(row.lcpP75)),
  clsP75: (row) => (row.clsP75 == null ? "—" : row.clsP75.toFixed(3)),
  inpP75: (row) => (row.inpP75 == null ? "—" : fmtInt(row.inpP75)),
  fcpP75: (row) => (row.fcpP75 == null ? "—" : fmtInt(row.fcpP75)),
  rumSamples: (row) => (row.rumSamples == null ? "—" : fmtInt(row.rumSamples)),
};

/**
 * Default visible metric columns for Trends.
 */
export const DEFAULT_METRICS: MetricKey[] = [
  "clicks",
  "uniques",
  "conversions",
  "revenue",
  "cost",
  "profit",
  "cr",
  "epc",
  "roi",
];

/**
 * Column persistence configuration for Trends.
 */
export const COLUMN_PREFERENCES = {
  storageKey: "trends.columns.v1",
  defaultColumns: DEFAULT_METRICS,
  availableColumns: METRICS.map((column) => column.key),
};

/**
 * Metrics selectable when comparing dimension groups in chart mode.
 */
export const GROUP_METRICS = [
  { key: "clicks", label: "Clicks" },
  { key: "uniques", label: "UC (campaign)" },
  { key: "conversions", label: "Conv." },
  { key: "revenue", label: "Revenue" },
  { key: "cost", label: "Cost" },
  { key: "profit", label: "Profit/Loss (all)" },
  { key: "ttbAvg", label: "Worker avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
  { key: "rumSamples", label: "RUM samples" },
] as const;

/**
 * Web performance metrics available in plain (non-grouped) chart mode.
 */
export const PLAIN_CHART_WEB_PERF_METRICS = [
  { key: "ttbAvg", label: "Worker avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
  { key: "rumSamples", label: "RUM samples" },
] as const;

/**
 * Union of valid grouped-chart comparison metric keys.
 */
export type GroupMetricKey = (typeof GROUP_METRICS)[number]["key"];

/** Default comparison metric in grouped chart mode. */
export const GROUP_DEFAULT_METRIC: GroupMetricKey = "clicks";

/** Maximum dimension groups fetched in grouped Trends mode. */
export const GROUP_LIMIT = 10;

/** Metrics available even when conversion attribution is unavailable for a dimension. */
export const NON_CONVERSION_GROUP_METRICS = new Set<string>([
  "clicks",
  "uniques",
  "ttbAvg",
  "ttfbP75",
  "lcpP75",
  "clsP75",
  "inpP75",
  "fcpP75",
  "rumSamples",
]);

/** 表格/CSV/图表共用的行类型：#498 分组模式行是 TrendDimensionPoint，全局时序行是 TimeSeriesPoint。 */
export type TrendRow = TimeSeriesPoint | TrendDimensionPoint;
