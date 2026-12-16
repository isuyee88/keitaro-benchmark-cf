import type { MetricAst } from "./custom-metrics";
import { RUM_METRIC_KEYS } from "./rum-contract";

/**
 * Only these dimensions are captured in the D1 conversion snapshot (0077+ expanded).
 * Must stay 1:1 with `CONVERSION_DIM_COL` in `src/lib/report-metrics.ts` (consumed by both `/group` and Trends `/over`).
 */
export const CONVERSION_DIMENSIONS = new Set([
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "country",
  "device",
  "os",
  "browser",
  "subId1",
  "subId2",
  "subId3",
  "subId4",
  "subId5",
]);
// #492 时间分组维度：按 created_at 桶聚合转化，与归因维度的转化可用性等价（D1 侧有同格式桶表达式）。
const TIME_CONVERSION_DIMENSIONS = new Set(["year", "month", "week", "weekday", "day", "hour"]);
const CONVERSION_METRICS = new Set(["conversions", "revenue", "payout", "profit", "cr", "epc", "roi"]);

export const RUM_ONLY_DIMENSIONS = new Set(["rumHost", "rumPath"]);
export const RUM_SHARED_DIMENSIONS = new Set(["campaignId", "landingId", "country", "device", "browser"]);
export const RUM_METRIC_SET = new Set<string>(["ttfbP50", ...RUM_METRIC_KEYS]);

export function isRumOnlyQuery(
  dimensions: readonly string[] = [],
  filters: Readonly<Record<string, string | undefined>> = {},
): boolean {
  return (
    dimensions.some((dim) => RUM_ONLY_DIMENSIONS.has(dim)) ||
    Object.entries(filters).some(([dim, value]) => Boolean(value) && RUM_ONLY_DIMENSIONS.has(dim))
  );
}

export function hasConversionMetrics(
  dimensions: readonly string[] = [],
  filters: Readonly<Record<string, string | undefined>> = {},
): boolean {
  return (
    dimensions.every((dim) => CONVERSION_DIMENSIONS.has(dim) || TIME_CONVERSION_DIMENSIONS.has(dim)) &&
    Object.entries(filters).every(([dim, value]) => !value || CONVERSION_DIMENSIONS.has(dim))
  );
}

function formulaNeedsConversions(ast: MetricAst): boolean {
  if (ast.kind === "num") return false;
  if (ast.kind === "ref") return CONVERSION_METRICS.has(ast.name);
  if (ast.kind === "neg") return formulaNeedsConversions(ast.operand);
  return formulaNeedsConversions(ast.left) || formulaNeedsConversions(ast.right);
}

function formulaUsesOnlyRumMetrics(ast: MetricAst): boolean {
  if (ast.kind === "num") return true;
  if (ast.kind === "ref") return RUM_METRIC_SET.has(ast.name);
  if (ast.kind === "neg") return formulaUsesOnlyRumMetrics(ast.operand);
  return formulaUsesOnlyRumMetrics(ast.left) && formulaUsesOnlyRumMetrics(ast.right);
}

/** One display rule for table cells, totals, and CSV; never evaluate unavailable formulas. */
export function displayReportMetric<T>(
  key: string,
  conversionsAvailable: boolean,
  render: () => T,
  customAst?: MetricAst | null,
  opts?: { rumOnly?: boolean },
): T | string {
  return isReportMetricAvailable(key, conversionsAvailable, customAst, opts) ? render() : "—";
}

export function isReportMetricAvailable(
  key: string,
  conversionsAvailable: boolean,
  customAst?: MetricAst | null,
  opts?: { rumOnly?: boolean },
): boolean {
  if (opts?.rumOnly) {
    if (key.startsWith("custom:")) {
      return Boolean(customAst) && formulaUsesOnlyRumMetrics(customAst!);
    }
    return RUM_METRIC_SET.has(key);
  }
  const requiresConversions = key.startsWith("custom:")
    ? !customAst || formulaNeedsConversions(customAst)
    : CONVERSION_METRICS.has(key);
  return conversionsAvailable || !requiresConversions;
}

export const CONVERSION_METRICS_NOTICE =
  "Conversion and financial metrics are unavailable for this report's dimensions or data source. These values and dependent custom metrics are shown as —; click metrics remain available.";
