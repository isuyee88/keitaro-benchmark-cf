// rum-grade.ts —— #1547：RUM 达标率按真实比例分级（不恒绿；不以颜色为唯一通道，配合文字标签）。

export type RumGrade = "ok" | "warn" | "bad" | "unknown";

export interface RumGoodRatioThresholds {
  /** 达标：≥ 90% 的样本落在 good 阈值内。 */
  ok: number;
  /** 关注：≥ 75% 但未达标。 */
  warn: number;
}

export const RUM_GOOD_RATIO_THRESHOLDS: RumGoodRatioThresholds = { ok: 0.9, warn: 0.75 };

const GRADE_CLASS: Record<RumGrade, string> = {
  ok: "text-[var(--tc-pos)]",
  warn: "text-[var(--tc-warning-text)]",
  bad: "text-[var(--tc-neg)]",
  unknown: "text-[var(--tc-muted)]",
};

const GRADE_LABEL: Record<RumGrade, string> = {
  ok: "On target",
  warn: "Needs attention",
  bad: "Below target",
  unknown: "No ratio data",
};

export function gradeRumGoodRatio(ratio: number | null): RumGrade {
  if (ratio === null || !Number.isFinite(ratio)) return "unknown";
  if (ratio >= RUM_GOOD_RATIO_THRESHOLDS.ok) return "ok";
  if (ratio >= RUM_GOOD_RATIO_THRESHOLDS.warn) return "warn";
  return "bad";
}

export function rumGradeClass(grade: RumGrade): string {
  return GRADE_CLASS[grade];
}

export function rumGradeLabel(grade: RumGrade): string {
  return GRADE_LABEL[grade];
}

export type CwvMetricKey = "ttfbP75" | "lcpP75" | "clsP75" | "inpP75" | "fcpP75";

const CWV_THRESHOLDS: Record<CwvMetricKey, { good: number; poor: number }> = {
  ttfbP75: { good: 800, poor: 1800 },
  lcpP75: { good: 2500, poor: 4000 },
  clsP75: { good: 0.1, poor: 0.25 },
  inpP75: { good: 200, poor: 500 },
  fcpP75: { good: 1800, poor: 3000 },
};

export function isCwvMetricKey(key: string | undefined): key is CwvMetricKey {
  return key === "ttfbP75" || key === "lcpP75" || key === "clsP75" || key === "inpP75" || key === "fcpP75";
}

export function gradeCwvMetric(key: CwvMetricKey, value: number | null | undefined): RumGrade {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unknown";
  const { good, poor } = CWV_THRESHOLDS[key];
  if (value <= good) return "ok";
  if (value <= poor) return "warn";
  return "bad";
}
