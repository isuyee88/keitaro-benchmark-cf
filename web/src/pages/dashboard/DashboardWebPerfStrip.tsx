/**
 * @module web/src/pages/dashboard/DashboardWebPerfStrip
 * Core Web Vitals and worker latency summary strip rendered below Dashboard KPI cards.
 */
import { useTranslation } from "react-i18next";
import { fmtInt } from "../../lib/report";
import { gradeCwvMetric, rumGradeClass } from "../../lib/rum-grade";
import type { Summary } from "../../lib/stats";

/**
 * Props for {@link DashboardWebPerfStrip}.
 */
export interface DashboardWebPerfStripProps {
  summary: Summary;
}

/**
 * Displays Worker avg, TTFB P75, LCP P75, and CLS P75 metrics with CWV grading.
 */
export function DashboardWebPerfStrip({ summary }: DashboardWebPerfStripProps) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="dashboard-web-perf-strip"
      className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-3 py-2 text-xs"
    >
      <span className="font-medium text-[var(--tc-muted)]">
        {t("dashboard.webPerf.title", { defaultValue: "Web Performance" })}
      </span>
      <span className="inline-flex items-center gap-1.5" data-testid="web-perf-ttbAvg">
        <span className="text-[var(--tc-muted)]">{t("dashboard.webPerf.ttbAvg", { defaultValue: "TTB Avg" })}</span>
        <span className="font-medium tabular-nums">
          {summary.ttbAvg == null ? "—" : `${fmtInt(summary.ttbAvg)} ms`}
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5" data-testid="web-perf-ttfbP75">
        <span className="text-[var(--tc-muted)]">{t("dashboard.webPerf.ttfbP75", { defaultValue: "TTFB P75" })}</span>
        <span
          className={`font-medium tabular-nums ${
            summary.ttfbP75 == null ? "" : rumGradeClass(gradeCwvMetric("ttfbP75", summary.ttfbP75))
          }`}
        >
          {summary.ttfbP75 == null ? "—" : `${fmtInt(summary.ttfbP75)} ms`}
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5" data-testid="web-perf-lcpP75">
        <span className="text-[var(--tc-muted)]">{t("dashboard.webPerf.lcpP75", { defaultValue: "LCP P75" })}</span>
        <span
          className={`font-medium tabular-nums ${
            summary.lcpP75 == null ? "" : rumGradeClass(gradeCwvMetric("lcpP75", summary.lcpP75))
          }`}
        >
          {summary.lcpP75 == null ? "—" : `${fmtInt(summary.lcpP75)} ms`}
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5" data-testid="web-perf-clsP75">
        <span className="text-[var(--tc-muted)]">{t("dashboard.webPerf.clsP75", { defaultValue: "CLS P75" })}</span>
        <span
          className={`font-medium tabular-nums ${
            summary.clsP75 == null ? "" : rumGradeClass(gradeCwvMetric("clsP75", summary.clsP75))
          }`}
        >
          {summary.clsP75 == null ? "—" : summary.clsP75.toFixed(3)}
        </span>
      </span>
    </div>
  );
}
