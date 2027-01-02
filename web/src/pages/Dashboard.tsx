/**
 * @module web/src/pages/Dashboard
 * Thin page entry and orchestrator for the main Dashboard view.
 */
import { Button, NativeSelect } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import DashboardChart from "../components/DashboardChart";
import DashboardPreferences from "../components/DashboardPreferences";
import KpiCards, { DASHBOARD_KPIS } from "../components/KpiCards";
import QueryErrorNotice from "../components/QueryErrorNotice";
import ReportGrid from "../components/ReportGrid";
import type { ChartSeriesKey } from "../lib/chart-model";
import {
  DASHBOARD_PREFS_KEY,
  parseDashboardPreferences,
  serializeDashboardPreferences,
  type DashboardPreferences as Preferences,
} from "../lib/dashboard-state";
import { L } from "../lib/ui-label";
import { DASHBOARD_WEB_PERF_CHART_METRICS } from "./dashboard/constants";
import { DashboardPanel } from "./dashboard/DashboardPanel";
import { DashboardChartSkeleton, DashboardKpiSkeleton } from "./dashboard/DashboardSkeletons";
import { DashboardToolbar } from "./dashboard/DashboardToolbar";
import { DashboardWebPerfStrip } from "./dashboard/DashboardWebPerfStrip";
import { PlacementStopLossAlert } from "../components/PlacementStopLossAlert";
import { useDashboardQueries } from "./dashboard/useDashboardQueries";

/**
 * Main Dashboard page orchestrating KPI cards, web performance strip, time-series chart,
 * dimension breakdown panels, recent clicks table, and user preferences.
 */
export default function Dashboard() {
  const { t } = useTranslation();
  const [chartMetric, setChartMetric] = useState<ChartSeriesKey | "all">("all");
  const [dateOpen, setDateOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferenceState, setPreferenceState] = useState(() => {
    try {
      return { value: parseDashboardPreferences(localStorage.getItem(DASHBOARD_PREFS_KEY)), error: "" };
    } catch (error) {
      return {
        value: parseDashboardPreferences(null),
        error: t("dashboard.prefsReadError", {
          message: error instanceof Error ? error.message : String(error),
          defaultValue: `Dashboard settings storage could not be read: ${error instanceof Error ? error.message : String(error)}`,
        }),
      };
    }
  });
  const preferences = preferenceState.value;

  const applyPreferences = (draft: Preferences): boolean => {
    try {
      const serialized = serializeDashboardPreferences(draft);
      localStorage.setItem(DASHBOARD_PREFS_KEY, serialized);
      setPreferenceState({ value: parseDashboardPreferences(serialized), error: "" });
      return true;
    } catch (error) {
      setPreferenceState((current) => ({
        ...current,
        error: t("dashboard.prefsWriteError", {
          message: error instanceof Error ? error.message : String(error),
          defaultValue: `Dashboard settings could not be saved to storage: ${error instanceof Error ? error.message : String(error)}`,
        }),
      }));
      return false;
    }
  };

  const q = useDashboardQueries(preferences);
  const {
    summaryState,
    compareSummaryState,
    seriesState,
    compareSeriesState,
    recentState,
    bootstrapQuery,
    bootstrapData,
    bootstrapError,
    fallbackEnabled,
  } = q;

  const hiddenKpis = DASHBOARD_KPIS.filter((metric) => !preferences.metrics.some((key) => key === metric.key)).map(
    (metric) => metric.key,
  );

  return (
    <section>
      <DashboardToolbar
        campaignId={q.campaignId}
        campaignOptions={q.campaignOptions}
        dateValue={q.dateValue}
        range={q.range}
        dateOpen={dateOpen}
        setDateOpen={setDateOpen}
        compare={q.compare}
        compareFactor={q.compareFactor}
        dashFetching={q.dashFetching}
        refreshPending={q.refreshPending}
        onUpdateQuery={q.updateQuery}
        onRefresh={q.refresh}
        onOpenPreferences={() => setPreferencesOpen(true)}
      />

      <PlacementStopLossAlert campaignId={q.campaignId} />

      {!preferencesOpen && preferenceState.error && (
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          {preferenceState.error}
        </p>
      )}
      {q.campaignsError && (
        <div data-testid="dashboard-campaigns-error">
          <QueryErrorNotice
            scope="list"
            error={q.campaignsError}
            fetching={q.campaignsQuery.isFetching || bootstrapQuery.isFetching}
            onRetry={q.retryCampaigns}
          />
        </div>
      )}
      {preferences.metrics.length === 0 ? (
        <div className="tc-panel flex flex-wrap items-center justify-between gap-2 p-3 text-sm text-[var(--tc-muted)]">
          <span>{t("dashboard.noMetrics", { defaultValue: "No metrics selected." })}</span>
          <Button type="button" variant="default" onClick={() => setPreferencesOpen(true)}>
            {t("dashboard.configure", { defaultValue: "Configure dashboard" })}
          </Button>
        </div>
      ) : summaryState.isError ? (
        <div data-testid="dashboard-summary-error">
          <QueryErrorNotice
            scope="metrics"
            error={summaryState.error}
            fetching={q.summaryQuery.isFetching || bootstrapQuery.isFetching}
            onRetry={q.retrySummary}
          />
        </div>
      ) : summaryState.isPending || !summaryState.data ? (
        <DashboardKpiSkeleton
          count={preferences.metrics.length}
          label={t("dashboard.loadingMetrics", { defaultValue: "Loading metrics…" })}
        />
      ) : (
        <>
          {/* #1541：移动端不再强制 640px 内滚——KpiCards 自身 flex-wrap，320/375/390 全部 KPI 直接可见。 */}
          <KpiCards summary={summaryState.data} hidden={hiddenKpis} deltas={q.deltas} seriesPoints={q.points} />
          <DashboardWebPerfStrip
            summary={summaryState.data}
            compareSummary={q.compare !== "off" ? compareSummaryState.data : undefined}
          />
        </>
      )}
      {q.compare !== "off" && compareSummaryState.isError && (
        <div data-testid="dashboard-comparison-summary-error">
          <QueryErrorNotice
            scope="metrics"
            error={compareSummaryState.error}
            fetching={q.compareSummaryQuery.isFetching || bootstrapQuery.isFetching}
            onRetry={q.retryCompareSummary}
          />
        </div>
      )}

      <div className="mt-[40px]">
        {seriesState.isError ? (
          <div data-testid="dashboard-chart-error">
            <QueryErrorNotice
              scope="report"
              error={seriesState.error}
              fetching={q.seriesQuery.isFetching || bootstrapQuery.isFetching}
              onRetry={q.retrySeries}
            />
          </div>
        ) : seriesState.isPending ? (
          <DashboardChartSkeleton label={t("dashboard.loadingChart", { defaultValue: "Loading chart…" })} />
        ) : (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
              <label className="flex items-center gap-2 text-xs text-[var(--tc-muted)]">
                {t("dashboard.chartMetric", { defaultValue: "Chart metric" })}
                <NativeSelect
                  aria-label={t("dashboard.chartMetric", { defaultValue: "Chart metric" })}
                  data-testid="dashboard-chart-metric"
                  value={chartMetric}
                  onChange={(e) => setChartMetric(e.target.value as ChartSeriesKey | "all")}
                  data={[
                    {
                      value: "all",
                      label: t("dashboard.chartMetricOverview", { defaultValue: "Overview (all KPIs)" }),
                    },
                    ...DASHBOARD_WEB_PERF_CHART_METRICS.map((m) => ({
                      value: m.key,
                      label: t(`trends.metric.${m.key}`, { defaultValue: m.label }),
                    })),
                  ]}
                />
              </label>
            </div>
            <DashboardChart
              points={q.points}
              bucket={q.bucket}
              sinceIso={q.since}
              untilIso={q.until}
              selectedMetric={chartMetric}
              compareSinceIso={q.compareSinceIso ?? undefined}
              compareUntilIso={q.since}
              comparePoints={
                q.compare === "off" || compareSeriesState.isPending || compareSeriesState.isError
                  ? undefined
                  : q.comparePoints
              }
            />
          </div>
        )}
        {q.compare !== "off" && compareSeriesState.error && (
          <div data-testid="dashboard-comparison-series-error">
            <QueryErrorNotice
              scope="report"
              error={compareSeriesState.error}
              fetching={q.compareSeriesQuery.isFetching || bootstrapQuery.isFetching}
              onRetry={q.retryCompareSeries}
            />
          </div>
        )}
      </div>

      <div className="mt-[14px] grid grid-cols-1 gap-4 lg:grid-cols-2">
        {q.selectedPanels.map((panel) => (
          <DashboardPanel
            key={panel.key}
            dim={panel.key}
            title={L(panel.label)}
            testIdTitle={panel.label}
            since={q.since}
            until={q.until}
            campaignId={q.campaignId}
            selectedColumns={preferences.panelColumns}
            bootstrapPending={bootstrapQuery.isPending}
            bootstrapError={bootstrapError}
            bootstrapSection={bootstrapData?.panels[panel.key]}
            bootstrapFetching={bootstrapQuery.isFetching}
            onBootstrapRetry={() => bootstrapQuery.refetch()}
            fallbackEnabled={fallbackEnabled}
          />
        ))}
        {q.selectedPanels.length === 0 && (
          <p className="tc-panel p-3 text-sm text-[var(--tc-muted)]">
            {t("dashboard.noPanels", { defaultValue: "No top blocks selected." })}
          </p>
        )}
      </div>

      <section className="tc-panel mt-4">
        {/* #549：标题用语义正文色（原 --tc-muted 在 soft 的 --tc-surface-muted #f0f0f3 上仅 4.32:1）。 */}
        <h2 className="flex h-[36.7px] items-center border-b border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-3 text-[13px] text-[var(--tc-text)]">
          {t("dashboard.recentClicks", { defaultValue: "Recent Clicks" })}
        </h2>
        {q.recentColumns.length === 0 ? (
          <p className="p-3 text-sm text-[var(--tc-muted)]">
            {t("dashboard.recentNoColumns", { defaultValue: "No recent click columns selected." })}
          </p>
        ) : recentState.isError ? (
          <div data-testid="dashboard-recent-error">
            <QueryErrorNotice
              scope="report"
              error={recentState.error}
              fetching={q.recentQuery.isFetching || bootstrapQuery.isFetching}
              onRetry={q.retryRecent}
            />
          </div>
        ) : recentState.isPending || !recentState.data ? (
          <p role="status" className="p-3 text-sm text-[var(--tc-muted)]">
            {t("dashboard.recentLoading", { defaultValue: "Loading recent clicks…" })}
          </p>
        ) : (
          <ReportGrid
            rows={recentState.data.rows}
            getKey={(r) => r.clickId}
            testId="recent-clicks"
            columns={q.recentColumns.map((column) => ({ ...column, label: L(column.label) }))}
          />
        )}
      </section>
      {preferencesOpen && (
        <DashboardPreferences
          value={preferences}
          error={preferenceState.error}
          onApply={applyPreferences}
          onClose={() => setPreferencesOpen(false)}
        />
      )}
    </section>
  );
}
