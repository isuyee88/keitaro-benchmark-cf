/**
 * @module web/src/components/ui-blocks/kpiStat
 * Issue #1641 Step 2: KPI/Stats card value formatting, delta polarity and null/NaN fallbacks.
 *
 * Metric polarity matters: for latency (TTFB/LCP/INP/FCP) and CLS, a decrease is an improvement,
 * so "up" must not be coloured green by default. Dashboard tiles pass `neutral` (muted deltas)
 * while Web Vitals cards pass `lower-better` and CWV grades.
 */
import { formatNumber, type FormatLocale } from "../../lib/display-format";

/** Whether a higher metric value is a better outcome, a lower value is better, or neither. */
export type MetricTrendPolarity = "higher-better" | "lower-better" | "neutral";

/** Normalized delta presentation: rendered text plus outcome semantics (null = neutral/unknown). */
export interface KpiDeltaEvaluation {
  deltaText: string | null;
  isPositiveOutcome: boolean | null;
}

/** Options for {@link formatKpiStatValue}. */
export interface KpiStatValueOptions {
  unit?: string;
  fallback?: string;
  decimals?: number;
  locale?: FormatLocale;
}

/** Apply decimals, locale grouping and unit to a finite numeric value. */
function formatNumeric(value: number, options: KpiStatValueOptions): string {
  const formatted =
    typeof options.decimals === "number"
      ? value.toFixed(options.decimals)
      : formatNumber(value, {}, options.locale ?? "en-US");
  return options.unit ? `${formatted}${options.unit}` : formatted;
}

/**
 * Safely format a KPI value. Missing, empty and non-finite inputs render as `fallback` (never
 * `NaN`/`Infinity`); numeric strings keep their raw text unless `decimals` is requested.
 */
export function formatKpiStatValue(
  rawValue: number | string | null | undefined,
  options: KpiStatValueOptions = {},
): string {
  const fallback = options.fallback ?? "—";
  if (rawValue === null || rawValue === undefined || rawValue === "") return fallback;
  if (typeof rawValue === "number") {
    return Number.isFinite(rawValue) ? formatNumeric(rawValue, options) : fallback;
  }
  if (rawValue.trim() === "") return fallback;
  if (typeof options.decimals === "number") {
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed)) return formatNumeric(parsed, options);
  }
  return options.unit ? `${rawValue}${options.unit}` : rawValue;
}

/**
 * Evaluate a percentage delta against metric polarity. Unknown/non-finite deltas produce no text;
 * zero deltas produce `0.0%` with a neutral outcome.
 */
export function evaluateKpiDelta(
  deltaPercent: number | null | undefined,
  polarity: MetricTrendPolarity = "higher-better",
): KpiDeltaEvaluation {
  if (deltaPercent === null || deltaPercent === undefined || !Number.isFinite(deltaPercent)) {
    return { deltaText: null, isPositiveOutcome: null };
  }

  const sign = deltaPercent > 0 ? "+" : "";
  const deltaText = `${sign}${deltaPercent.toFixed(1)}%`;
  if (polarity === "neutral" || deltaPercent === 0) {
    return { deltaText, isPositiveOutcome: null };
  }

  return {
    deltaText,
    isPositiveOutcome: polarity === "higher-better" ? deltaPercent > 0 : deltaPercent < 0,
  };
}
