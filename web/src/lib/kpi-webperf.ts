/**
 * @module web/lib/kpi-webperf
 * Issue #1641 Step 2: pure model for Dashboard Web Vitals cards. Keeps null/NaN handling,
 * lower-better comparison polarity and CWV grading in one testable place.
 */
import { fmtInt } from "./report";
import { gradeCwvMetric, type CwvMetricKey, type RumGrade } from "./rum-grade";
import type { Summary } from "./stats";

/** Web performance metrics rendered as KpiStatCards on the Dashboard. */
export type WebPerfMetricKey = "ttbAvg" | "ttfbP75" | "lcpP75" | "clsP75";

/** Card-level tone, structurally compatible with `KpiTone`. */
export type WebPerfTone = "positive" | "warning" | "negative" | "neutral";

interface WebPerfMetricDef {
  key: WebPerfMetricKey;
  /** CWV threshold key; `null` for metrics without a CWV grade (TTB avg). */
  cwvKey: CwvMetricKey | null;
  fallbackLabel: string;
}

/** Card order and display fallbacks; labels resolve through `dashboard.webPerf.<key>`. */
export const WEB_PERF_METRICS: readonly WebPerfMetricDef[] = [
  { key: "ttbAvg", cwvKey: null, fallbackLabel: "TTB Avg" },
  { key: "ttfbP75", cwvKey: "ttfbP75", fallbackLabel: "TTFB P75" },
  { key: "lcpP75", cwvKey: "lcpP75", fallbackLabel: "LCP P75" },
  { key: "clsP75", cwvKey: "clsP75", fallbackLabel: "CLS P75" },
];

/** Normalized model for one Web Vitals tile. */
export interface WebPerfCardModel {
  key: WebPerfMetricKey;
  fallbackLabel: string;
  /** Finite metric value, or `null` when missing/invalid. */
  rawValue: number | null;
  /** Formatted display value (`1,234 ms`, `0.123`, or `—`). */
  value: string;
  /** CWV grade for graded metrics; `null` for TTB avg. */
  grade: RumGrade | null;
  /** Relative delta vs compare summary (percentage points), or `null` when unavailable. */
  deltaPercent: number | null;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Format one Web Vitals value; missing and non-finite inputs always render as `—`. */
export function formatWebPerfValue(key: WebPerfMetricKey, raw: number | null | undefined): string {
  const value = finiteOrNull(raw);
  if (value === null) return "—";
  return key === "clsP75" ? value.toFixed(3) : `${fmtInt(value)} ms`;
}

/**
 * Relative delta for a lower-better metric. Zero/negative/missing baselines cannot produce a
 * meaningful percentage, so they omit the delta instead of fabricating one.
 */
export function webPerfDeltaPercent(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  const cur = finiteOrNull(current);
  const prev = finiteOrNull(previous);
  if (cur === null || prev === null || prev <= 0) return null;
  return ((cur - prev) / prev) * 100;
}

/** Maps a CWV grade to the badge/value tone. `unknown` stays neutral. */
export function cwvGradeTone(grade: RumGrade): WebPerfTone {
  if (grade === "ok") return "positive";
  if (grade === "warn") return "warning";
  if (grade === "bad") return "negative";
  return "neutral";
}

/** Builds the four Dashboard Web Vitals cards from the current and optional compare summaries. */
export function buildWebPerfCards(summary: Summary, compareSummary?: Summary | null): WebPerfCardModel[] {
  return WEB_PERF_METRICS.map(({ key, cwvKey, fallbackLabel }) => {
    const rawValue = finiteOrNull(summary[key]);
    return {
      key,
      fallbackLabel,
      rawValue,
      value: formatWebPerfValue(key, rawValue),
      grade: cwvKey ? gradeCwvMetric(cwvKey, rawValue) : null,
      deltaPercent: compareSummary ? webPerfDeltaPercent(rawValue, compareSummary[key]) : null,
    };
  });
}
