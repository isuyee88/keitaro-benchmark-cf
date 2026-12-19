/**
 * @module web/src/pages/dashboard/DashboardWebPerfStrip
 * Core Web Vitals and worker latency summary strip rendered below Dashboard KPI cards.
 */
import { useTranslation } from "react-i18next";
import { KpiStatCard } from "../../components/ui-blocks/barrel";
import { buildWebPerfCards, cwvGradeTone } from "../../lib/kpi-webperf";
import { rumGradeClass, rumGradeLabel } from "../../lib/rum-grade";
import type { Summary } from "../../lib/stats";

/**
 * Props for {@link DashboardWebPerfStrip}.
 */
export interface DashboardWebPerfStripProps {
  summary: Summary;
  /** Compare-range summary; when absent (comparison off/loading/error) tiles omit deltas. */
  compareSummary?: Summary;
}

/**
 * Displays Worker avg, TTFB P75, LCP P75, and CLS P75 as KpiStatCards with CWV text grade badges,
 * null/NaN-safe `—` values, lower-better delta polarity, and no delta when compare data is missing.
 */
export function DashboardWebPerfStrip({ summary, compareSummary }: DashboardWebPerfStripProps) {
  const { t } = useTranslation();
  const cards = buildWebPerfCards(summary, compareSummary);
  const title = t("dashboard.webPerf.title", { defaultValue: "Web Performance" });
  const lowerIsBetter = t("dashboard.webPerf.lowerIsBetter", { defaultValue: "Lower is better" });

  return (
    <section data-testid="dashboard-web-perf-strip" aria-label={title} className="mt-2.5">
      <h2 className="mb-1.5 text-[13px] font-medium text-[var(--tc-muted)]">{title}</h2>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {cards.map((card) => {
          const grade = card.grade && card.grade !== "unknown" ? card.grade : null;
          const badge = grade
            ? {
                label: t(`dashboard.webPerf.grade.${grade}`, { defaultValue: rumGradeLabel(grade) }),
                tone: cwvGradeTone(grade),
              }
            : null;
          return (
            <KpiStatCard
              key={card.key}
              testId={`web-perf-${card.key}`}
              valueTestId={`web-perf-${card.key}-value`}
              deltaTestId={`web-perf-${card.key}-delta`}
              label={t(`dashboard.webPerf.${card.key}`, { defaultValue: card.fallbackLabel })}
              value={card.value}
              valueClassName={grade ? rumGradeClass(grade) : undefined}
              badge={badge}
              hint={lowerIsBetter}
              deltaPercent={card.deltaPercent}
              polarity="lower-better"
            />
          );
        })}
      </div>
    </section>
  );
}
