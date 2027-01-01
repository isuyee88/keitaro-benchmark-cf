// report-catalog.ts —— #492/#494 报表指标目录（单一来源）。
// Create report 的列设置、Σ 尾行与 CSV 共用这份定义；派生指标全部由服务端行字段
// （GroupedRow：AE 加权点击/唯一 + D1 approved 转化）在浏览器端推导，不引入额外请求。
// 口径标注（scope）：clicks = 原始点击面（AE 加权）；campaign = AE d1 判重（campaign 层唯一）；
// confirmed = D1 approved 转化/收入。unconfirmed（pending）变体与 more 维度无数据面，不臆造。
// 该模块只被懒加载路由（Create report）引用，不进首屏 entry（check:bundle 守护）。
import type { GroupedRow } from "./report";

export type MetricKind = "count" | "money" | "pct" | "decimal3";
export type MetricScope = "clicks" | "campaign" | "confirmed";
export type MetricTotal = "sum" | "ratio" | "none";

export interface ReportMetric {
  key: string;
  /** 英文源文案（i18n 键 report.metric.<key> 可覆盖；口径标注已并入文案）。 */
  label: string;
  scope: MetricScope;
  kind: MetricKind;
  compute: (row: GroupedRow) => number;
  /** True when missing values (`null`/`undefined`) must render as "—" rather than 0. */
  optional?: boolean;
  /** Σ 尾行策略：sum = 逐行求和；ratio = Σ分子/Σ分母（比率类不能直接加总）；none = 不聚合。 */
  total: MetricTotal;
  numerator?: keyof GroupedRow;
  denominator?: keyof GroupedRow;
}

const zero = (value: number) => value || 0;

/** 比率：分母为 0 时按既有 withDerivedMetrics 同界回 0（不伪装 NaN）。 */
function ratio(numerator: (r: GroupedRow) => number, denominator: (r: GroupedRow) => number) {
  return (row: GroupedRow) => {
    const d = denominator(row);
    return d > 0 ? numerator(row) / d : 0;
  };
}

export const REPORT_METRICS: readonly ReportMetric[] = [
  { key: "clicks", label: "Clicks", scope: "clicks", kind: "count", total: "sum", compute: (r) => zero(r.clicks) },
  {
    key: "uniques",
    label: "UC (campaign)",
    scope: "campaign",
    kind: "count",
    total: "sum",
    compute: (r) => zero(r.uniques),
  },
  {
    key: "conversions",
    label: "Conv.",
    scope: "confirmed",
    kind: "count",
    total: "sum",
    compute: (r) => zero(r.conversions),
  },
  { key: "sales", label: "Sales", scope: "confirmed", kind: "count", total: "sum", compute: (r) => zero(r.sales) },
  { key: "leads", label: "Leads", scope: "confirmed", kind: "count", total: "sum", compute: (r) => zero(r.leads) },
  {
    key: "rejected",
    label: "Rejected",
    scope: "confirmed",
    kind: "count",
    total: "sum",
    compute: (r) => zero(r.rejected),
  },
  { key: "bots", label: "Bots", scope: "clicks", kind: "count", total: "sum", compute: (r) => zero(r.bots) },
  {
    key: "cpc",
    label: "CPC",
    scope: "clicks",
    kind: "money",
    total: "ratio",
    numerator: "cost",
    denominator: "clicks",
    compute: ratio(
      (r) => r.cost,
      (r) => r.clicks,
    ),
  },
  { key: "cost", label: "Cost", scope: "clicks", kind: "money", total: "sum", compute: (r) => zero(r.cost) },
  {
    key: "revenue",
    label: "Revenue (confirmed)",
    scope: "confirmed",
    kind: "money",
    total: "sum",
    compute: (r) => zero(r.revenue),
  },
  { key: "payout", label: "Payout", scope: "confirmed", kind: "money", total: "sum", compute: (r) => zero(r.payout) },
  {
    key: "profit",
    label: "Profit/Loss (confirmed)",
    scope: "confirmed",
    kind: "money",
    total: "sum",
    compute: (r) => zero(r.profit),
  },
  {
    key: "roi",
    label: "ROI (confirmed)",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "profit",
    denominator: "cost",
    compute: ratio(
      (r) => r.profit,
      (r) => r.cost,
    ),
  },
  {
    key: "cr",
    label: "CR",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "conversions",
    denominator: "clicks",
    compute: ratio(
      (r) => r.conversions,
      (r) => r.clicks,
    ),
  },
  {
    key: "epc",
    label: "EPC (confirmed)",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "revenue",
    denominator: "clicks",
    compute: ratio(
      (r) => r.revenue,
      (r) => r.clicks,
    ),
  },
  {
    key: "ucCampaignRate",
    label: "UC / Clicks (campaign)",
    scope: "campaign",
    kind: "pct",
    total: "ratio",
    numerator: "uniques",
    denominator: "clicks",
    compute: ratio(
      (r) => r.uniques,
      (r) => r.clicks,
    ),
  },
  {
    key: "crSales",
    label: "CR (sales)",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "sales",
    denominator: "clicks",
    compute: ratio(
      (r) => r.sales,
      (r) => r.clicks,
    ),
  },
  {
    key: "crLeads",
    label: "CR (leads)",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "leads",
    denominator: "clicks",
    compute: ratio(
      (r) => r.leads,
      (r) => r.clicks,
    ),
  },
  {
    key: "crRejected",
    label: "CR (rejected)",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "rejected",
    denominator: "clicks",
    compute: ratio(
      (r) => r.rejected,
      (r) => r.clicks,
    ),
  },
  {
    key: "botShare",
    label: "Bot share",
    scope: "clicks",
    kind: "pct",
    total: "ratio",
    numerator: "bots",
    denominator: "clicks",
    compute: ratio(
      (r) => r.bots,
      (r) => r.clicks,
    ),
  },
  {
    key: "cpa",
    label: "CPA (cost / conversion)",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "cost",
    denominator: "conversions",
    compute: ratio(
      (r) => r.cost,
      (r) => r.conversions,
    ),
  },
  {
    key: "cps",
    label: "Cost / sale",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "cost",
    denominator: "sales",
    compute: ratio(
      (r) => r.cost,
      (r) => r.sales,
    ),
  },
  {
    key: "cpl",
    label: "Cost / lead",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "cost",
    denominator: "leads",
    compute: ratio(
      (r) => r.cost,
      (r) => r.leads,
    ),
  },
  {
    key: "cpr",
    label: "Cost / rejected",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "cost",
    denominator: "rejected",
    compute: ratio(
      (r) => r.cost,
      (r) => r.rejected,
    ),
  },
  {
    key: "rpc",
    label: "Revenue / conversion",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "revenue",
    denominator: "conversions",
    compute: ratio(
      (r) => r.revenue,
      (r) => r.conversions,
    ),
  },
  {
    key: "rps",
    label: "Revenue / sale",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "revenue",
    denominator: "sales",
    compute: ratio(
      (r) => r.revenue,
      (r) => r.sales,
    ),
  },
  {
    key: "rpl",
    label: "Revenue / lead",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "revenue",
    denominator: "leads",
    compute: ratio(
      (r) => r.revenue,
      (r) => r.leads,
    ),
  },
  {
    key: "epcPayout",
    label: "EPC (payout)",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "payout",
    denominator: "clicks",
    compute: ratio(
      (r) => r.payout,
      (r) => r.clicks,
    ),
  },
  {
    key: "ppc",
    label: "Profit / click",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "profit",
    denominator: "clicks",
    compute: ratio(
      (r) => r.profit,
      (r) => r.clicks,
    ),
  },
  {
    key: "clicksPerConversion",
    label: "Clicks / conversion",
    scope: "confirmed",
    kind: "count",
    total: "ratio",
    numerator: "clicks",
    denominator: "conversions",
    compute: ratio(
      (r) => r.clicks,
      (r) => r.conversions,
    ),
  },
  {
    key: "saleShare",
    label: "Sale share",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "sales",
    denominator: "conversions",
    compute: ratio(
      (r) => r.sales,
      (r) => r.conversions,
    ),
  },
  {
    key: "leadShare",
    label: "Lead share",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "leads",
    denominator: "conversions",
    compute: ratio(
      (r) => r.leads,
      (r) => r.conversions,
    ),
  },
  {
    key: "rejectedShare",
    label: "Rejected share",
    scope: "confirmed",
    kind: "pct",
    total: "ratio",
    numerator: "rejected",
    denominator: "conversions",
    compute: ratio(
      (r) => r.rejected,
      (r) => r.conversions,
    ),
  },
  {
    key: "payoutPerConversion",
    label: "Payout / conversion",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "payout",
    denominator: "conversions",
    compute: ratio(
      (r) => r.payout,
      (r) => r.conversions,
    ),
  },
  {
    key: "profitPerSale",
    label: "Profit / sale",
    scope: "confirmed",
    kind: "money",
    total: "ratio",
    numerator: "profit",
    denominator: "sales",
    compute: ratio(
      (r) => r.profit,
      (r) => r.sales,
    ),
  },
  {
    key: "ttbAvg",
    label: "Worker avg (ms)",
    scope: "clicks",
    kind: "count",
    total: "none",
    optional: true,
    compute: (r) => zero(r.ttbAvg ?? 0),
  },
  {
    key: "ttfbP75",
    label: "TTFB P75 (ms)",
    scope: "clicks",
    kind: "count",
    total: "none",
    optional: true,
    compute: (r) => zero(r.ttfbP75 ?? 0),
  },
  {
    key: "lcpP75",
    label: "LCP P75 (ms)",
    scope: "clicks",
    kind: "count",
    total: "none",
    optional: true,
    compute: (r) => zero(r.lcpP75 ?? 0),
  },
  {
    key: "clsP75",
    label: "CLS P75",
    scope: "clicks",
    kind: "decimal3",
    total: "none",
    optional: true,
    compute: (r) => zero(r.clsP75 ?? 0),
  },
  {
    key: "inpP75",
    label: "INP P75 (ms)",
    scope: "clicks",
    kind: "count",
    total: "none",
    optional: true,
    compute: (r) => zero(r.inpP75 ?? 0),
  },
  {
    key: "fcpP75",
    label: "FCP P75 (ms)",
    scope: "clicks",
    kind: "count",
    total: "none",
    optional: true,
    compute: (r) => zero(r.fcpP75 ?? 0),
  },
  {
    key: "rumSamples",
    label: "RUM samples",
    scope: "clicks",
    kind: "count",
    total: "sum",
    optional: true,
    compute: (r) => zero(r.rumSamples ?? 0),
  },
  {
    key: "avgDwellMs",
    label: "Avg Dwell (ms)",
    scope: "clicks",
    kind: "count",
    total: "none",
    optional: true,
    compute: (r) => zero(r.avgDwellMs ?? 0),
  },
  {
    key: "avgScrollPct",
    label: "Avg Scroll Depth",
    scope: "clicks",
    kind: "pct",
    total: "none",
    optional: true,
    compute: (r) => zero(r.avgScrollPct ?? 0),
  },
  {
    key: "scrollOffer1Rate",
    label: "Offer #1 Reach",
    scope: "clicks",
    kind: "pct",
    total: "none",
    optional: true,
    compute: (r) => zero(r.scrollOffer1Rate ?? 0),
  },
  {
    key: "interactiveRate",
    label: "Interactive Rate",
    scope: "clicks",
    kind: "pct",
    total: "none",
    optional: true,
    compute: (r) => zero(r.interactiveRate ?? 0),
  },
  {
    key: "lpCtr",
    label: "LP CTR (telemetry)",
    scope: "clicks",
    kind: "pct",
    total: "none",
    optional: true,
    compute: (r) => zero(r.lpCtr ?? 0),
  },
  {
    key: "zoomRate",
    label: "Zoom Rate",
    scope: "clicks",
    kind: "pct",
    total: "none",
    optional: true,
    compute: (r) => zero(r.zoomRate ?? 0),
  },
];

export const REPORT_METRIC_KEYS: readonly string[] = REPORT_METRICS.map((metric) => metric.key);
export const DEFAULT_REPORT_METRIC_KEYS: readonly string[] = ["clicks", "uniques", "conversions", "roi"];

const BY_KEY = new Map(REPORT_METRICS.map((metric) => [metric.key, metric]));

export function reportMetricByKey(key: string): ReportMetric | undefined {
  return BY_KEY.get(key);
}

/** Σ 尾行数值（比率按 Σ分子/Σ分母重算，避免把比率直接加总）；空结果/不支持 = null（显示 —）。 */
export function metricTotalValue(metric: ReportMetric, rows: readonly GroupedRow[]): number | null {
  if (rows.length === 0) return null;
  if (metric.total === "sum") {
    return rows.reduce((acc, row) => acc + metric.compute(row), 0);
  }
  const { numerator, denominator } = metric;
  if (metric.total === "ratio" && numerator && denominator) {
    const num = rows.reduce((acc, row) => acc + (Number(row[numerator]) || 0), 0);
    const den = rows.reduce((acc, row) => acc + (Number(row[denominator]) || 0), 0);
    return den > 0 ? num / den : 0;
  }
  return null;
}

/** 口径标注的短说明（#546/#492：UI 披露估算口径用）。 */
export function metricScopeLabel(key: string): string {
  const metric = reportMetricByKey(key);
  if (!metric) return "";
  if (metric.scope === "confirmed") return "confirmed";
  if (metric.scope === "campaign") return "campaign";
  return "clicks";
}
