import { apiFetch } from "./api";
import { hasConversionMetrics } from "../../../shared/report-capabilities";
import { buildQs, num, pickRumFields, reportCoverage, type Bucket, type Dim, type ReportQueryOptions } from "./report";

/**
 * #498：维度分组趋势（/api/report/over?bucket&dim）。
 * 独立模块：与首屏共享入口（web/src/lib/report.ts，shell 用量）解耦，避免趋势查询/归一逻辑挤占 F05 包体预算。
 */
/** 维度分组趋势行的指标字段集（Trends 表格/图表渲染共用的小型契约；全局时序与维度时序都满足）。 */
export interface TrendMetricRow {
  clicks: number;
  uniques: number;
  conversions: number;
  revenue: number;
  cost: number;
  profit: number;
  cr: number;
  epc: number;
  roi: number;
  payout: number;
  sales: number;
  leads: number;
  rejected: number;
  cpc: number;
  ttbAvg?: number;
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
}

/** #498：维度分组趋势行（/api/report/over?bucket&dim）：dimValue × bucket。 */
export interface TrendDimensionPoint extends TrendMetricRow {
  dimValue: string;
  bucket: string;
  conversionMetricsAvailable?: boolean;
}

export interface TrendDimensionPage {
  rows: TrendDimensionPoint[];
  /** dimension key → { raw value → entity name }（实体维度；非实体维度为空对象）。 */
  labels: Record<string, Record<string, string>>;
  conversionMetricsAvailable: boolean;
  limit: number;
  currencies?: string[];
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
}

/** #498：归一化维度趋势行（缺失指标按 0，不在前端猜口径）。 */
export function normalizeTrendDimensionPoint(r: Record<string, unknown>): TrendDimensionPoint {
  return {
    dimValue: r.dimValue == null ? "" : String(r.dimValue),
    bucket: r.bucket == null ? "" : String(r.bucket),
    clicks: num(r.clicks),
    uniques: num(r.uniques),
    cost: num(r.cost),
    conversions: num(r.conversions),
    sales: num(r.sales),
    leads: num(r.leads),
    rejected: num(r.rejected),
    cpc: num(r.cpc),
    revenue: num(r.revenue),
    payout: num(r.payout),
    profit: num(r.profit),
    cr: num(r.cr),
    epc: num(r.epc),
    roi: num(r.roi),
    ...pickRumFields(r),
  };
}

/** #498：实体维度值 → 名称（labels 缺省回退原始值）。 */
export function trendDimensionLabel(dim: Dim, value: string, labels: Record<string, Record<string, string>>): string {
  return labels[dim]?.[value] ?? value;
}

/** #498：调用 /api/report/over?bucket&dim 取「维度值 × 时间桶」对比序列（默认 Top-10）。 */
export async function fetchTrendDimensionReport(
  dim: Dim,
  bucket: Bucket,
  sinceIso: string,
  opts: ReportQueryOptions & { limit?: number } = {},
): Promise<TrendDimensionPage> {
  const qs = new URLSearchParams(
    buildQs({
      bucket,
      dim,
      since_iso: sinceIso,
      campaign_id: opts.campaignId,
      metrics: opts.metrics ? "1" : undefined,
      until_iso: opts.untilIso,
      limit: opts.limit ? String(opts.limit) : undefined,
      time_basis: opts.timeBasis,
    }),
  );
  for (const [filterDim, value] of Object.entries(opts.filters ?? {})) {
    if (value) qs.set(`filter_${filterDim}`, value);
  }
  const data = await apiFetch<{
    ok: true;
    rows: Array<Record<string, unknown>>;
    labels?: Record<string, Record<string, string>>;
    conversion_metrics_available?: boolean;
    limit?: number;
    currencies?: string[];
    coverage?: { truncated?: boolean; retentionDays?: number };
  }>(`/api/report/over?${qs}`, opts.signal ? { signal: opts.signal } : undefined);
  const conversionMetricsAvailable =
    data.conversion_metrics_available ?? (opts.metrics === true && hasConversionMetrics([dim], opts.filters));
  return {
    rows: (data.rows ?? []).map(normalizeTrendDimensionPoint),
    labels: data.labels ?? {},
    conversionMetricsAvailable,
    limit: data.limit ?? opts.limit ?? 10,
    currencies: data.currencies,
    ...reportCoverage(data),
  };
}
