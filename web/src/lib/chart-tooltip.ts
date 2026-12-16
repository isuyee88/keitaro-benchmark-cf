import { fmtMetricMoney, fmtPct } from "./report";
import { formatNumber } from "./display-format";

/**
 * 同屏成本精度（A07/#498）：Trends 表格与图表 tooltip 共用同一小数位，
 * 保留 0.0042 这类小额非零 Cost 不显示成 $0.00；Dashboard KPI 保持原精度不受影响。
 *
 * 2026-12-08 起成本精度改由 money-precision 契约统一接管（cost 基础 4 位 + 非零保底），
 * 本常量保留为向后兼容导出，不再是唯一的成本精度来源。
 */
export const REPORT_COST_PRECISION = 4;

/** Invalid/missing samples remain unavailable in the tooltip and zero in the plot. */
export function finiteChartValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const MS_CHART_METRICS = new Set(["ttbAvg", "ttfbP75", "lcpP75", "inpP75", "fcpP75"]);

/** Chart plots receive normalized values; display only the separately retained source values. */
export function formatChartTooltipValue(dataKey: unknown, values?: Readonly<Record<string, unknown>>): string {
  if (typeof dataKey !== "string") return "—";
  const value = finiteChartValue(values?.[dataKey]);
  if (value === null) return "—";
  const metric = dataKey.startsWith("prev_") ? dataKey.slice(5) : dataKey;
  if (metric === "cost" || metric === "revenue" || metric === "profit") return fmtMetricMoney(value, metric);
  if (metric === "roi" || metric === "cr") return fmtPct(value);
  if (metric === "clsP75") return value.toFixed(3);
  if (MS_CHART_METRICS.has(metric)) return `${formatNumber(Math.round(value))} ms`;
  if (metric === "rumSamples") return formatNumber(Math.round(value));
  // Sampling can produce fractional count estimates; fmtInt would discard those values.
  return formatNumber(value, { maximumFractionDigits: 20 });
}
