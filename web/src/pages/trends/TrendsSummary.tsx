/**
 * @module web/src/pages/trends/TrendsSummary
 * Issue #1641 Step 2: compact additive summary row rendered above the Trends chart.
 */
import { useTranslation } from "react-i18next";
import { KpiStatCard, type MetricTrendPolarity } from "../../components/ui-blocks/barrel";
import {
  formatTrendsSummaryValue,
  TRENDS_SUMMARY_METRICS,
  type TrendsSummaryMetricKey,
  type TrendsSummaryModel,
} from "../../lib/trends-summary";

const LABEL_FALLBACKS: Record<TrendsSummaryMetricKey, string> = {
  clicks: "Clicks",
  conversions: "Conv.",
  cost: "Cost",
  revenue: "Revenue",
  profit: "Profit/Loss (all)",
};

const TRENDS_SUMMARY_POLARITY: Record<TrendsSummaryMetricKey, MetricTrendPolarity> = {
  clicks: "neutral",
  conversions: "higher-better",
  cost: "neutral",
  revenue: "higher-better",
  profit: "higher-better",
};

/**
 * Props for {@link TrendsSummary}.
 */
export interface TrendsSummaryProps {
  summary: TrendsSummaryModel;
  /** Grouped rows are capped at the top groups, so the label/hint must not claim range totals. */
  grouped?: boolean;
}

/**
 * Renders additive KPI tiles for the selected Trends range. Non-aggregable metrics (`uniques`,
 * P75 latencies/CLS) are intentionally absent; unavailable conversion metrics render as `—`.
 */
export function TrendsSummary({ summary, grouped = false }: TrendsSummaryProps) {
  const { t } = useTranslation();
  const title = grouped
    ? t("trends.summary.groupedTitle", { defaultValue: "Loaded rows summary" })
    : t("trends.summary.title", { defaultValue: "Selected range summary" });
  const hint = grouped
    ? t("trends.summary.groupedHint", {
        defaultValue: "Grouped rows are capped at the top groups; totals cover loaded rows only.",
      })
    : t("trends.summary.hint", {
        defaultValue: "Additive totals for the selected range; uniques and P75 metrics are not summed.",
      });

  return (
    <section data-testid="trends-summary" aria-label={title} className="mt-3">
      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-[13px] font-medium text-[var(--tc-text)]">{title}</h2>
        <span className="text-xs text-[var(--tc-text-muted)]">{hint}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {TRENDS_SUMMARY_METRICS.map((key) => (
          <KpiStatCard
            key={key}
            size="compact"
            label={t(`trends.metric.${key}`, { defaultValue: LABEL_FALLBACKS[key] })}
            value={formatTrendsSummaryValue(key, summary.metrics[key])}
            polarity={TRENDS_SUMMARY_POLARITY[key]}
            testId={`trends-summary-${key}`}
            valueTestId={`trends-summary-${key}-value`}
          />
        ))}
      </div>
    </section>
  );
}
