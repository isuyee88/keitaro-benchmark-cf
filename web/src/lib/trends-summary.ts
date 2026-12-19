/**
 * @module web/lib/trends-summary
 * Issue #1641 Step 2: additive-only summary for the selected Trends range.
 *
 * Only metrics that can be summed across rows are included. `uniques` (deduplicated clicks) and
 * P75 latency/CLS metrics are distribution values, so summing them would overcount or misstate
 * the range; they are intentionally omitted instead of being approximated.
 */
import { fmtInt, fmtMetricMoney } from "./report";
import type { TrendMetricRow } from "./report-dimension";

/** Metrics included in the Trends summary, in display order. */
export const TRENDS_SUMMARY_METRICS = ["clicks", "conversions", "cost", "revenue", "profit"] as const;

/** Key of an additive metric shown in the Trends summary. */
export type TrendsSummaryMetricKey = (typeof TRENDS_SUMMARY_METRICS)[number];

/** Conversion-derived metrics render as `—` when the active dimensions make conversions unavailable. */
const CONVERSION_DERIVED_METRICS = new Set<TrendsSummaryMetricKey>(["conversions", "revenue", "profit"]);

/** Additive totals for the currently loaded Trends rows. */
export interface TrendsSummaryModel {
  rowCount: number;
  conversionsAvailable: boolean;
  /** `null` = no rows, metric unavailable, or no finite samples (never a fabricated `0`). */
  metrics: Record<TrendsSummaryMetricKey, number | null>;
}

function sumMetric(rows: readonly TrendMetricRow[], key: TrendsSummaryMetricKey): number | null {
  let sum = 0;
  let samples = 0;
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      sum += value;
      samples += 1;
    }
  }
  return samples > 0 ? sum : null;
}

/**
 * Sums the additive Trends metrics across loaded rows. Empty input yields `null` totals (rendered
 * as `—`), and conversion-derived metrics stay `null` when conversions are unavailable.
 */
export function summarizeTrendRows(
  rows: readonly TrendMetricRow[],
  options: { conversionsAvailable: boolean },
): TrendsSummaryModel {
  const metrics = {} as Record<TrendsSummaryMetricKey, number | null>;
  for (const key of TRENDS_SUMMARY_METRICS) {
    const unavailable = !options.conversionsAvailable && CONVERSION_DERIVED_METRICS.has(key);
    metrics[key] = unavailable || rows.length === 0 ? null : sumMetric(rows, key);
  }
  return {
    rowCount: rows.length,
    conversionsAvailable: options.conversionsAvailable,
    metrics,
  };
}

/** Formats one summary total with the same precision rules as the Trends table. */
export function formatTrendsSummaryValue(key: TrendsSummaryMetricKey, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  switch (key) {
    case "clicks":
    case "conversions":
      return fmtInt(value);
    case "cost":
      return fmtMetricMoney(value, "cost");
    case "revenue":
      return fmtMetricMoney(value, "revenue");
    case "profit":
      return fmtMetricMoney(value, "profit");
  }
}
