/**
 * @module web/src/pages/trends/TrendsSecondaryBar
 * Secondary control bar for Trends: dimension grouping, chart metric selector, time basis, and quick filters.
 */
import { NativeSelect, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import TrendsQuickFilters from "../../components/TrendsQuickFilters";
import type { ChartSeriesKey } from "../../lib/chart-model";
import { DIM_LABEL, DIMS, type ConversionTimeBasis, type Dim, type ReportFilters } from "../../lib/report";
import { PLAIN_CHART_WEB_PERF_METRICS, type GroupMetricKey } from "./constants";

/**
 * Props for {@link TrendsSecondaryBar}.
 */
export interface TrendsSecondaryBarProps {
  groupDim: Dim | null;
  onGroupDimChange: (dim: Dim | null) => void;
  groupMetricOptions: ReadonlyArray<{ key: GroupMetricKey; label: string }>;
  safeGroupMetric: GroupMetricKey;
  onGroupMetricChange: (metric: GroupMetricKey) => void;
  chartMetric: ChartSeriesKey | "all";
  onChartMetricChange: (metric: ChartSeriesKey | "all") => void;
  timeBasis: ConversionTimeBasis;
  onTimeBasisChange: (basis: ConversionTimeBasis) => void;
  filters: ReportFilters;
  onFiltersChange: (filters: ReportFilters) => void;
}

function TimeBasisSegment({
  timeBasis,
  onTimeBasisChange,
}: {
  timeBasis: ConversionTimeBasis;
  onTimeBasisChange: (basis: ConversionTimeBasis) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="tc-seg"
      role="group"
      aria-label={t("trends.timeBasis", { defaultValue: "Time basis" })}
      data-testid="trends-time-basis"
    >
      {(
        [
          { key: "conversion", label: "Conversion time" },
          { key: "click", label: "Click time" },
        ] as const
      ).map((opt) => (
        <UnstyledButton
          key={opt.key}
          type="button"
          aria-pressed={timeBasis === opt.key}
          onClick={() => onTimeBasisChange(opt.key)}
        >
          {opt.key === "conversion"
            ? t("trends.conversionTime", { defaultValue: "Conversion time" })
            : t("trends.clickTime", { defaultValue: "Click time" })}
        </UnstyledButton>
      ))}
    </div>
  );
}

/**
 * Renders the Trends secondary toolbar using Mantine NativeSelect, UnstyledButton, and TrendsQuickFilters.
 */
export function TrendsSecondaryBar({
  groupDim,
  onGroupDimChange,
  groupMetricOptions,
  safeGroupMetric,
  onGroupMetricChange,
  chartMetric,
  onChartMetricChange,
  timeBasis,
  onTimeBasisChange,
  filters,
  onFiltersChange,
}: TrendsSecondaryBarProps) {
  const { t } = useTranslation();
  const dimText = (dim: Dim): string => t(`report.dim.${dim}`, { defaultValue: DIM_LABEL[dim] });

  return (
    <div className="mt-[10px] flex flex-wrap items-center gap-x-2 gap-y-2">
      <label className="flex items-center gap-2 text-sm text-[var(--tc-muted)]">
        {t("trends.groupBy", { defaultValue: "Group by" })}
        <NativeSelect
          aria-label={t("trends.groupBy", { defaultValue: "Group by" })}
          data-testid="trends-group-dim"
          value={groupDim ?? ""}
          onChange={(event) => {
            const value = event.target.value as Dim | "";
            onGroupDimChange(value ? value : null);
          }}
          data={[
            { value: "", label: t("trends.noGrouping", { defaultValue: "No grouping" }) },
            ...DIMS.map((dim) => ({ value: dim, label: dimText(dim) })),
          ]}
        />
      </label>
      {groupDim && (
        <div
          className="tc-seg"
          role="group"
          aria-label={t("trends.compareMetrics", { defaultValue: "Compare metrics" })}
        >
          {groupMetricOptions.map((m) => (
            <UnstyledButton
              key={m.key}
              type="button"
              data-testid="trends-group-metric"
              aria-pressed={safeGroupMetric === m.key}
              onClick={() => onGroupMetricChange(m.key)}
            >
              {t(`trends.metric.${m.key}`, { defaultValue: m.label })}
            </UnstyledButton>
          ))}
        </div>
      )}
      {!groupDim && (
        <label className="flex items-center gap-2 text-sm text-[var(--tc-muted)]">
          {t("trends.chartMetric", { defaultValue: "Chart metric" })}
          <NativeSelect
            aria-label={t("trends.chartMetric", { defaultValue: "Chart metric" })}
            data-testid="trends-chart-metric"
            value={chartMetric}
            onChange={(event) => onChartMetricChange(event.target.value as ChartSeriesKey | "all")}
            data={[
              { value: "all", label: t("trends.chartMetricOverview", { defaultValue: "Overview (all KPIs)" }) },
              ...PLAIN_CHART_WEB_PERF_METRICS.map((m) => ({
                value: m.key,
                label: t(`trends.metric.${m.key}`, { defaultValue: m.label }),
              })),
            ]}
          />
        </label>
      )}
      <TimeBasisSegment timeBasis={timeBasis} onTimeBasisChange={onTimeBasisChange} />
      <TrendsQuickFilters filters={filters} onChange={onFiltersChange} />
    </div>
  );
}
