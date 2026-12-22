/**
 * @module web/src/pages/Trends
 * Thin page entry and orchestrator for the Trends analytics report.
 */
import { ActionIcon, Button, UnstyledButton } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasConversionMetrics } from "../../../shared/report-capabilities";
import ColumnPicker from "../components/ColumnPicker";
import { rangeBounds } from "../components/DateRange";
import FilterDialog from "../components/FilterDialog";
import PageHeader from "../components/PageHeader";
import QueryErrorNotice from "../components/QueryErrorNotice";
import ReportGrid from "../components/ReportGrid";
import { Icon } from "../components/icons";
import type { ChartSeriesKey } from "../lib/chart-model";
import { useDisplayCurrency } from "../lib/display-currency";
import { fetchTimeSeriesReportPage, reportFiltersToRules, reportRulesToFilters, type Bucket } from "../lib/report";
import { fetchTrendDimensionReport, type TrendDimensionPoint } from "../lib/report-dimension";
import { resolveReportViewState } from "../lib/report-view-state";
import { summarizeTrendRows } from "../lib/trends-summary";
import {
  GROUP_DEFAULT_METRIC,
  GROUP_LIMIT,
  GROUP_METRICS,
  METRICS,
  NON_CONVERSION_GROUP_METRICS,
  type GroupMetricKey,
  type Segment,
  type TrendRow,
} from "./trends/constants";
import { TrendsChartSection } from "./trends/TrendsChartSection";
import { TrendsDateTrigger } from "./trends/TrendsDateTrigger";
import { TrendsFooter } from "./trends/TrendsFooter";
import { TrendsNotices } from "./trends/TrendsNotices";
import { TrendsSecondaryBar } from "./trends/TrendsSecondaryBar";
import { TrendsSummary } from "./trends/TrendsSummary";
import { buildGroupSeries } from "./trends/trendsHelpers";
import { useTrendsColumns } from "./trends/useTrendsColumns";
import { useTrendsUrlState } from "./trends/useTrendsUrlState";

const SEGMENTS: Array<{ key: Segment; bucket: Bucket }> = [
  { key: "Months", bucket: "month" },
  { key: "Weekdays", bucket: "weekday" },
  { key: "Days", bucket: "day" },
  { key: "Hours", bucket: "hour" },
];

type TrendsReport =
  | ({ kind: "plain" } & Awaited<ReturnType<typeof fetchTimeSeriesReportPage>>)
  | ({ kind: "dim" } & Awaited<ReturnType<typeof fetchTrendDimensionReport>>);

/**
 * Trends analytics page supporting time granularity tabs, dimension grouping, filters,
 * chart visualization, sortable/reorderable data grid, pagination, and CSV export.
 */
export default function Trends() {
  const { t } = useTranslation();
  useDisplayCurrency();
  const { segmentKey, filters, groupDim, timeBasis, dateValue, updateQuery } = useTrendsUrlState();
  const [pageSize, setPageSize] = useState(25);
  const [pageState, setPageState] = useState<{ signature: string; page: number }>({ signature: "", page: 0 });
  const [dateOpen, setDateOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [groupMetric, setGroupMetric] = useState<GroupMetricKey>(GROUP_DEFAULT_METRIC);
  const [chartMetric, setChartMetric] = useState<ChartSeriesKey | "all">("all");
  const [exportNote, setExportNote] = useState<string | null>(null);

  const segment = SEGMENTS.find((s) => s.key.toLowerCase() === segmentKey)?.key ?? "Days";
  const conf = SEGMENTS.find((s) => s.key === segment)!;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { since, until } = useMemo(() => rangeBounds(dateValue, nowMs), [dateValue, nowMs]);

  const stableFilters = Object.fromEntries(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));
  const querySignature = `${segmentKey}|${since}|${until}|${groupDim ?? ""}|${timeBasis}|${JSON.stringify(stableFilters)}`;
  const [prevSignature, setPrevSignature] = useState(querySignature);
  if (prevSignature !== querySignature) {
    setPrevSignature(querySignature);
    setPageState({ signature: querySignature, page: 0 });
  }
  const page = pageState.signature === querySignature ? pageState.page : 0;
  const changePage = (next: number) => setPageState({ signature: querySignature, page: Math.max(0, next) });

  const {
    data: report,
    error,
    isLoading,
    refetch: refetchReport,
    isFetching,
  } = useQuery<TrendsReport>({
    queryKey: ["trends", conf.bucket, since, until, filters]
      .concat(groupDim ? [groupDim] : [])
      .concat(timeBasis === "click" ? [timeBasis] : []),
    queryFn: async ({ signal }) =>
      groupDim
        ? {
            kind: "dim",
            ...(await fetchTrendDimensionReport(groupDim, conf.bucket, since, {
              metrics: true,
              untilIso: until,
              filters,
              timeBasis,
              limit: GROUP_LIMIT,
              signal,
            })),
          }
        : {
            kind: "plain",
            ...(await fetchTimeSeriesReportPage(conf.bucket, since, {
              metrics: true,
              untilIso: until,
              filters,
              timeBasis,
              signal,
            })),
          },
    retry: false,
  });

  const refetch = () => {
    const now = Date.now();
    const next = rangeBounds(dateValue, now);
    if (next.since === since && next.until === until) return refetchReport();
    setNowMs(now);
    return Promise.resolve();
  };

  const trendRows = groupDim && report?.kind === "dim" ? report.rows : null;
  const plainRows = !groupDim && report?.kind === "plain" ? report.rows : null;
  const labels = useMemo(() => (report?.kind === "dim" ? report.labels : {}), [report]);
  const data: TrendRow[] = trendRows ?? plainRows ?? [];
  const maxPageIndex = Math.max(0, Math.ceil(data.length / pageSize) - 1);
  const safePage = Math.min(page, maxPageIndex);
  const conversionsAvailable =
    hasConversionMetrics(groupDim ? [groupDim] : [], filters) && report?.conversionMetricsAvailable !== false;
  const summary = summarizeTrendRows(data, { conversionsAvailable });
  const showSummary = !error && !isLoading && data.length > 0;
  const viewState = resolveReportViewState({
    hasAppliedQuery: true,
    isLoading,
    error,
    rowCount: data.length,
  });
  const showTable = viewState === "empty" || viewState === "ready";
  const hasFilters = Object.keys(filters).length > 0;
  const resetFilters = () => {
    updateQuery({ filters: {} });
    changePage(0);
  };
  const colState = useTrendsColumns({ groupDim, bucket: conf.bucket, labels, conversionsAvailable });
  const groupSeries = useMemo(() => buildGroupSeries(groupDim, trendRows, labels), [groupDim, trendRows, labels]);
  const groupMetricOptions = conversionsAvailable
    ? GROUP_METRICS
    : GROUP_METRICS.filter((m) => NON_CONVERSION_GROUP_METRICS.has(m.key));
  const safeGroupMetric = groupMetricOptions.some((m) => m.key === groupMetric) ? groupMetric : GROUP_DEFAULT_METRIC;

  return (
    <section>
      <PageHeader
        title={t("trends.title", { defaultValue: "Trends" })}
        className="mb-3 flex flex-wrap items-center gap-2"
        titleClassName="!mb-0 mr-2 shrink-0"
        actionsClassName="ml-auto flex flex-wrap items-center justify-end gap-2"
        actions={
          <>
            <TrendsDateTrigger
              dateValue={dateValue}
              dateOpen={dateOpen}
              setDateOpen={setDateOpen}
              onChange={(value) => {
                setNowMs(Date.now());
                updateQuery({ dateValue: value });
              }}
            />
            <Button type="button" variant="default" onClick={() => setFiltersOpen(true)}>
              {t("trends.filters", { defaultValue: "Filters" })}
              {Object.keys(filters).length > 0 ? ` (${Object.keys(filters).length})` : ""}
            </Button>
            <ActionIcon
              type="button"
              variant="default"
              size="input-sm"
              disabled={isFetching}
              aria-label={t("trends.refresh", { defaultValue: "Refresh" })}
              onClick={() => void refetch()}
            >
              <Icon
                name="refresh"
                width={18}
                height={18}
                className={isFetching ? "animate-spin text-[var(--tc-text-muted)]" : "text-[var(--tc-text-muted)]"}
              />
            </ActionIcon>
            <ColumnPicker
              columns={METRICS.map((m) => ({
                key: m.key,
                label: t(`trends.metric.${m.key}`, { defaultValue: m.label }),
              }))}
              visible={colState.visibleKeys}
              onChange={colState.changeColumns}
              onReorder={colState.columns.reorder}
              onToggle={(key) =>
                colState.changeColumns(
                  colState.visible.includes(key)
                    ? colState.visible.filter((k) => k !== key)
                    : [...colState.visible, key],
                )
              }
              onReset={colState.resetColumns}
            />
          </>
        }
      >
        <div
          className="tc-seg max-sm:w-full max-sm:flex-wrap"
          role="group"
          aria-label={t("trends.granularity", { defaultValue: "Time granularity" })}
        >
          {SEGMENTS.map((s) => (
            <UnstyledButton
              key={s.key}
              type="button"
              aria-pressed={segmentKey === s.key.toLowerCase()}
              onClick={() => {
                updateQuery({ segmentKey: s.key.toLowerCase() });
                changePage(0);
              }}
            >
              {t(`trends.segment.${s.key.toLowerCase()}`, { defaultValue: s.key })}
            </UnstyledButton>
          ))}
        </div>
      </PageHeader>

      <TrendsSecondaryBar
        groupDim={groupDim}
        onGroupDimChange={(dim) => updateQuery({ dim })}
        groupMetricOptions={groupMetricOptions}
        safeGroupMetric={safeGroupMetric}
        onGroupMetricChange={setGroupMetric}
        chartMetric={chartMetric}
        onChartMetricChange={setChartMetric}
        timeBasis={timeBasis}
        onTimeBasisChange={(basis) => {
          updateQuery({ timeBasis: basis });
          changePage(0);
        }}
        filters={filters}
        onFiltersChange={(next) => {
          updateQuery({ filters: next });
          changePage(0);
        }}
      />

      {filtersOpen && (
        <FilterDialog
          scope="report"
          excludeKeys={["rumHost", "rumPath"]}
          value={reportFiltersToRules(filters)}
          onClose={() => setFiltersOpen(false)}
          onApply={(rules) => {
            updateQuery({ filters: reportRulesToFilters(rules) });
            changePage(0);
            setFiltersOpen(false);
          }}
        />
      )}

      <QueryErrorNotice scope="report" error={error} fetching={isFetching} onRetry={() => refetch()} />
      <TrendsNotices
        conversionsAvailable={conversionsAvailable}
        currencies={report?.currencies}
        coverageTruncated={report?.coverageTruncated}
        coverageRetentionDays={report?.coverageRetentionDays}
      />
      {showSummary && <TrendsSummary summary={summary} grouped={groupDim !== null} />}
      <TrendsChartSection
        groupDim={groupDim}
        since={since}
        until={until}
        bucket={conf.bucket}
        conversionsAvailable={conversionsAvailable}
        groupSeries={groupSeries}
        safeGroupMetric={safeGroupMetric}
        plainRows={plainRows}
        chartMetric={chartMetric}
      />

      <div className="mt-[25px]">
        {viewState === "loading" ? (
          <p className="py-6 text-sm text-[var(--tc-muted)]">{t("trends.loading", { defaultValue: "Loading…" })}</p>
        ) : showTable ? (
          <ReportGrid
            rows={data}
            page={safePage}
            pageSize={pageSize}
            initialSort={{ key: "day", dir: "desc" }}
            onSortChange={() => changePage(0)}
            getKey={(row) => (groupDim ? `${(row as TrendDimensionPoint).dimValue}\u0000${row.bucket}` : row.bucket)}
            emptyText={hasFilters ? t("report.empty.noMatchInline") : t("common.noData", { defaultValue: "No data" })}
            emptyAction={
              hasFilters
                ? {
                    label: t("filter.reset", { defaultValue: "Reset filters" }),
                    onClick: resetFilters,
                    testId: "trends-empty-reset-filters",
                  }
                : undefined
            }
            testId="trends-table"
            handle
            columnOrder={colState.tableOrder}
            onColumnOrderChange={colState.columns.reorder}
            columns={colState.tableColumns}
          />
        ) : null}
      </div>

      <TrendsFooter
        pageSize={pageSize}
        onPageSize={(n) => {
          setPageSize(n);
          changePage(0);
        }}
        safePage={safePage}
        page={page}
        onChangePage={changePage}
        data={data}
        isFetching={isFetching}
        error={error}
        exportNote={exportNote}
        onExportNote={setExportNote}
        groupDim={groupDim}
        segmentKey={segmentKey}
        bucket={conf.bucket}
        labels={labels}
        shown={colState.shown}
        gridOrder={colState.gridOrder}
        visibleKeys={colState.visibleKeys}
      />
    </section>
  );
}
