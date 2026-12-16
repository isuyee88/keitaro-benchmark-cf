import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import DimensionValue from "../components/DimensionValue";
import EntityRefLink from "../components/EntityRefLink";
import QueryErrorNotice from "../components/QueryErrorNotice";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { countryCode, countryLabel } from "../../../shared/countries";
import { CONVERSION_METRICS_NOTICE } from "../../../shared/report-capabilities";

import DashboardChart from "../components/DashboardChart";
import DashboardPreferences from "../components/DashboardPreferences";
import DateRange, { rangeBounds } from "../components/DateRange";
import KpiCards, { DASHBOARD_KPIS } from "../components/KpiCards";
import ReportGrid, { type GridColumn } from "../components/ReportGrid";
import { Icon } from "../components/icons";
import { CLICK_COLUMNS, fetchClicks, type ClickPage, type ClickRow } from "../lib/clicks";
import { listAllEntities } from "../lib/entities";
import { fetchDashboardBootstrap, type BootstrapSection, type CampaignOption } from "../lib/dashboard-bootstrap";
import {
  DASHBOARD_COMPARE_FACTORS,
  DASHBOARD_PANEL_COLUMN_OPTIONS,
  DASHBOARD_PANEL_OPTIONS,
  DASHBOARD_PREFS_KEY,
  dashboardBootstrapQueryKey,
  dashboardPanelMetricValue,
  dashboardQueryParams,
  parseDashboardPreferences,
  parseDashboardQuery,
  serializeDashboardPreferences,
  type DashboardPanelColumnKey,
  type DashboardPanelKey,
  type DashboardPreferences as Preferences,
  type DashboardQueryState,
} from "../lib/dashboard-state";
import {
  RANGES,
  fetchDimensionReport,
  fetchTimeSeriesReport,
  fmtInt,
  fmtDateTime,
  rangeHours,
  rangeLabel,
  type Bucket,
  type ReportRow,
  type TimeSeriesPoint,
} from "../lib/report";
import { isoToDateTimeLocal } from "../lib/calendar";
import { L } from "../lib/ui-label";
import { fetchSummary } from "../lib/stats";
import { summaryDeltas } from "../lib/comparison";
import { DASHBOARD_PANEL_VISIBLE_ROWS, dashboardPanelTotals } from "../lib/report-dashboard-panel";
import type { ChartSeriesKey } from "../lib/chart-model";
import { gradeCwvMetric, rumGradeClass } from "../lib/rum-grade";

const DASHBOARD_WEB_PERF_CHART_METRICS = [
  { key: "ttbAvg", label: "Worker avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
] as const;

const RECENT_CLICK_UUID = CLICK_COLUMNS.find((column) => column.key === "clickId")!;
const RECENT_CLICK_IP = CLICK_COLUMNS.find((column) => column.key === "ip")!;
const RECENT_COLUMNS: Array<GridColumn<ClickRow>> = [
  {
    key: "id",
    label: RECENT_CLICK_UUID.label,
    // #463：完整 UUID 长串挤占列宽且不可读；截断显示 + title 保全值（Keitaro 用短 Event id）。
    render: (row) => {
      const full = String(RECENT_CLICK_UUID.value(row));
      return (
        <span className="block max-w-[96px] truncate font-mono text-xs" title={full}>
          {full}
        </span>
      );
    },
    sortValue: (row) => RECENT_CLICK_UUID.value(row),
  },
  { key: "ts", label: "Date and time", render: (row) => fmtDateTime(row.ts), sortValue: (row) => row.ts },
  {
    key: "campaign",
    label: "Campaign",
    // #677：管理首页的 Campaign 引用直达编辑页；标签沿用服务端 labels 回退。
    render: (row) => <EntityRefLink entity="campaigns" id={row.campaignId} label={row.labels?.campaign} />,
    sortValue: (row) => row.labels?.campaign ?? row.campaignId ?? "",
  },
  {
    key: "os",
    label: "OS Logo",
    render: (row) => <DimensionValue kind="os" value={row.os} />,
    sortValue: (row) => row.os,
  },
  {
    key: "browser",
    label: "Browser",
    render: (row) => <DimensionValue kind="browser" value={row.browser} />,
    sortValue: (row) => row.browser,
  },
  {
    key: "ip",
    label: RECENT_CLICK_IP.label,
    render: (row) => <span className="whitespace-nowrap font-mono text-xs">{RECENT_CLICK_IP.value(row)}</span>,
    sortValue: (row) => RECENT_CLICK_IP.value(row),
  },
  {
    key: "dest",
    label: "Destination",
    render: (row) => <EntityRefLink entity="offers" id={row.offerId} label={row.labels?.offer} />,
    sortValue: (row) => row.labels?.offer ?? row.offerId ?? "",
  },
];

function PanelTable({
  dim,
  title,
  testIdTitle,
  rows,
  selectedColumns,
}: {
  dim: DashboardPanelKey;
  title: string;
  testIdTitle: string;
  rows: ReportRow[];
  selectedColumns: DashboardPanelColumnKey[];
}) {
  const { t } = useTranslation();
  const totals = dashboardPanelTotals(dim, selectedColumns, rows);
  const columns: GridColumn<ReportRow>[] = [
    {
      key: "name",
      label: title,
      render: (row) => {
        const code = dim === "country" ? countryCode(row.name) : null;
        const label = dim === "country" ? `${countryLabel(row.name)}${code ? ` (${code})` : ""}` : row.name;
        // #463：半宽容器内 4 列，240px 维度列会把表挤出 3px 横滚；收到 160px。
        return (
          <span title={label} className="block max-w-[160px] truncate">
            {label}
          </span>
        );
      },
      sortValue: (row) => row.name,
    },
    ...DASHBOARD_PANEL_COLUMN_OPTIONS.filter((column) => selectedColumns.includes(column.key)).map((column) => ({
      key: column.key,
      label: L(column.label),
      align: "right" as const,
      render: (row: ReportRow) => {
        const value = dashboardPanelMetricValue(dim, column.key, row);
        return typeof value === "number" ? fmtInt(value) : <span title={CONVERSION_METRICS_NOTICE}>{value}</span>;
      },
      // #1148 排序：面板指标按数值排序（不可用值归 null 沉底）。
      sortValue: (row: ReportRow) => {
        const value = dashboardPanelMetricValue(dim, column.key, row);
        return typeof value === "number" ? value : null;
      },
    })),
  ];
  return (
    <ReportGrid
      testId={`dashboard-${testIdTitle.toLowerCase().replaceAll(" ", "-")}`}
      rows={rows.slice(0, DASHBOARD_PANEL_VISIBLE_ROWS)}
      getKey={(r) => r.name}
      columns={columns}
      // #463：补合计尾行（Keitaro 每表底部有汇总）。只汇总当前展示的前 8 行，
      // 与表格所见一致；F-DASH-16：行数超过 8 行时首列标「Σ（部分）/Σ (partial)」，
      // 避免把可见行合计误读成全量合计；数值列求和，非数值列留空。
      totalsRow={{
        cells: [
          totals.partial
            ? t("report.create.totalsPartial", { defaultValue: "Σ (partial)" })
            : t("report.create.totals", { defaultValue: "Σ" }),
          ...totals.values,
        ],
      }}
    />
  );
}

function DashboardPanel({
  dim,
  title,
  testIdTitle,
  since,
  until,
  campaignId,
  selectedColumns,
  bootstrapPending,
  bootstrapError,
  bootstrapSection,
  bootstrapFetching,
  onBootstrapRetry,
  fallbackEnabled,
}: {
  dim: DashboardPanelKey;
  title: string;
  testIdTitle: string;
  since: string;
  until?: string;
  campaignId: string;
  selectedColumns: DashboardPanelColumnKey[];
  bootstrapPending: boolean;
  bootstrapError?: Error | null;
  bootstrapSection?: BootstrapSection<ReportRow[]>;
  bootstrapFetching: boolean;
  onBootstrapRetry: () => Promise<unknown>;
  fallbackEnabled: boolean;
}) {
  const { t } = useTranslation();
  const shouldFetchStandalone =
    selectedColumns.length > 0 && !bootstrapPending && (fallbackEnabled || (!bootstrapError && !bootstrapSection));
  const q = useQuery({
    queryKey: ["dash", "panel", dim, since, until, campaignId],
    queryFn: () =>
      fetchDimensionReport(dim, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
    enabled: shouldFetchStandalone,
  });
  const isPending =
    selectedColumns.length > 0 &&
    (shouldFetchStandalone ? q.isPending : bootstrapPending || (!bootstrapError && !bootstrapSection));
  const error: unknown = shouldFetchStandalone
    ? q.isError
      ? q.error
      : null
    : bootstrapError
      ? bootstrapError
      : bootstrapSection && !bootstrapSection.ok
        ? bootstrapSection.error
        : null;
  const fetching = shouldFetchStandalone ? q.isFetching : bootstrapFetching;
  const retry = () => (shouldFetchStandalone ? q.refetch() : onBootstrapRetry());
  const rows = shouldFetchStandalone ? (q.data ?? []) : bootstrapSection?.ok ? bootstrapSection.data : [];

  return (
    <section className="tc-panel" data-testid={`panel-${dim}`} aria-labelledby={`panel-heading-${dim}`}>
      {/* F-DASH-24：加载前后都保留稳定 h2 标题，section 用 aria-labelledby 获得可访问名。 */}
      <h2 id={`panel-heading-${dim}`} className="border-b border-[var(--tc-border)] px-3 py-2 text-sm">
        {title}
      </h2>
      {selectedColumns.length === 0 ? (
        <p className="p-3 text-sm text-[var(--tc-muted)]">
          {t("dashboard.noPanelColumns", { defaultValue: "No top block columns selected." })}
        </p>
      ) : error ? (
        <QueryErrorNotice scope="report" error={error} fetching={fetching} onRetry={retry} />
      ) : isPending ? (
        <p role="status" className="p-3 text-sm text-[var(--tc-muted)]">
          {t("dashboard.panel.loadingTitle", { title, defaultValue: `Loading ${title}…` })}
        </p>
      ) : (
        <PanelTable dim={dim} title={title} testIdTitle={testIdTitle} rows={rows} selectedColumns={selectedColumns} />
      )}
    </section>
  );
}

interface ResolvedSection<T> {
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  data?: T;
}

function resolveBootstrapSection<T>(
  enabled: boolean,
  useStandalone: boolean,
  bootstrapPending: boolean,
  bootstrapError: Error | null,
  bootstrapSection: BootstrapSection<T> | undefined,
  standalone: { isPending: boolean; isError: boolean; error: unknown; data?: T },
): ResolvedSection<T> {
  if (!enabled) return { isPending: false, isError: false, error: null };
  if (useStandalone) {
    return {
      isPending: standalone.isPending,
      isError: standalone.isError,
      error:
        standalone.error instanceof Error
          ? standalone.error
          : standalone.error
            ? new Error(String(standalone.error))
            : null,
      data: standalone.data,
    };
  }
  if (bootstrapPending) return { isPending: true, isError: false, error: null };
  if (bootstrapError) return { isPending: false, isError: true, error: bootstrapError };
  if (!bootstrapSection) return { isPending: true, isError: false, error: null };
  if (!bootstrapSection.ok) return { isPending: false, isError: true, error: new Error(bootstrapSection.error) };
  return { isPending: false, isError: false, error: null, data: bootstrapSection.data };
}

export default function Dashboard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // #1537 follow-up / F-DASH-23：Dashboard 下所有查询（bootstrap/standalone 区块/面板/对比/最近点击）
  // 共享 ["dash"] 前缀。任一在途时显示 spin / aria-busy；仅在用户主动 Refresh 后到本轮
  // 请求结束前禁用按钮，避免重复触发，同时不阻断其它查询在途时的手动刷新（如快速切换 Campaign 后立即刷新）。
  const dashFetching = useIsFetching({ queryKey: ["dash"] }) > 0;
  const [chartMetric, setChartMetric] = useState<ChartSeriesKey | "all">("all");
  const [refreshPending, setRefreshPending] = useState(false);
  const refreshSawFetch = useRef(false);
  useEffect(() => {
    if (!refreshPending) return;
    if (dashFetching) {
      refreshSawFetch.current = true;
      return;
    }
    if (refreshSawFetch.current) {
      refreshSawFetch.current = false;
      setRefreshPending(false);
    }
  }, [refreshPending, dashFetching]);
  const [params, setParams] = useSearchParams();
  const querySnapshot = useMemo(() => ({ state: parseDashboardQuery(params), now: Date.now() }), [params]);
  const queryState = querySnapshot.state;
  const [manualClock, setManualClock] = useState<{ snapshot: typeof querySnapshot; now: number } | null>(null);
  const { dateValue, campaignId, compare, compareFactor } = queryState;
  const range = dateValue.kind === "preset" ? dateValue.key : "24h";
  const updateQuery = (patch: Partial<DashboardQueryState>) => {
    // Query-only navigation commits the URL before Router's transition renders new handlers.
    const current = new URLSearchParams(window.location.search);
    const next = dashboardQueryParams(current, { ...parseDashboardQuery(current), ...patch });
    if (patch.dateValue && next.toString() === current.toString() && current.toString() === params.toString()) {
      setManualClock({ snapshot: querySnapshot, now: Date.now() });
    }
    setParams(next);
  };
  // Normalize invalid owned parameters without keeping a second, stale query-state copy.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = dashboardQueryParams(params, queryState);
    if (canonical.toString() !== params.toString()) setParams(canonical, { replace: true });
  }, [params, queryState, setParams]);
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
  const [preferencesOpen, setPreferencesOpen] = useState(false);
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
  const [dateOpen, setDateOpen] = useState(false);
  // Each URL scope captures one instant; explicit reselect/refresh can advance that same scope.
  const scopeNow = manualClock?.snapshot === querySnapshot ? manualClock.now : querySnapshot.now;
  const { since, until } = useMemo(() => rangeBounds(dateValue, scopeNow), [dateValue, scopeNow]);
  const bucket: Bucket =
    dateValue.kind === "custom"
      ? Date.parse(until!) - Date.parse(since) <= 86400_000 * 3
        ? "hour"
        : "day"
      : range === "24h"
        ? "hour"
        : // #232：年窗口按天分桶会产生 ~365 行，图表/表格不可读——年预设配月桶
          //（与 Trends 的 Months 粒度语义一致），其余预设维持既有 day。
          range === "this_year" || range === "last_year"
          ? "month"
          : "day";

  const selectedPanels = DASHBOARD_PANEL_OPTIONS.filter((panel) => preferences.panels.includes(panel.key));
  const recentColumns = RECENT_COLUMNS.filter((column) => preferences.recentColumns.some((key) => key === column.key));
  const needSummary = preferences.metrics.length > 0;
  const needRecent = recentColumns.length > 0;
  const panelDims = useMemo(
    () => (preferences.panelColumns.length > 0 ? selectedPanels.map((panel) => panel.key) : []),
    [preferences.panelColumns.length, selectedPanels],
  );
  const panelDimsKey = panelDims.join(",");

  const compareSinceIso = useMemo(() => {
    if (compare === "off") return null;
    // 对比区间 = [since - window*factor, since)：同长窗口，终点即主区间起点。
    const factor = compare === "custom" ? Math.max(1, compareFactor) : 1;
    // review-gate P2：绝对窗（dayKey/custom，until 非空）窗口长必须取 until-since，
    // 否则 yesterday/this_month/last_month/custom 全部落 fallback 24h——对比窗口与主区间
    // 不等长，「前一时段同长」语义破坏（yesterday 恰 24h 对齐属巧合掩盖）。
    const windowMs = until ? Date.parse(until) - Date.parse(since) : rangeHours(range) * 3600_000;
    return new Date(Date.parse(since) - windowMs * factor).toISOString();
  }, [compare, since, until, range, compareFactor]);

  const bootstrapScopeKey = JSON.stringify([
    since,
    until ?? "",
    campaignId,
    bucket,
    panelDimsKey,
    needSummary,
    needRecent,
    compareSinceIso ?? "",
  ]);
  const [retryFlags, setRetryFlags] = useState<{
    scope: string;
    summary?: boolean;
    series?: boolean;
    campaigns?: boolean;
  }>({ scope: "" });
  const activeRetries = retryFlags.scope === bootstrapScopeKey ? retryFlags : { scope: bootstrapScopeKey };

  const bootstrapQuery = useQuery({
    queryKey: dashboardBootstrapQueryKey({
      since,
      until,
      campaignId,
      bucket,
      panelDimsKey,
      needSummary,
      needRecent,
      compareSinceIso,
    }),
    queryFn: ({ signal }) =>
      fetchDashboardBootstrap({
        sinceIso: since,
        untilIso: until,
        campaignId: campaignId || undefined,
        bucket,
        dims: panelDims,
        includeSummary: needSummary,
        includeRecent: needRecent,
        recentLimit: 10,
        includeCampaigns: !qc.getQueryData(["dash", "campaigns"]),
        compareSinceIso,
        signal,
      }),
    retry: false,
  });

  const bootstrapData = bootstrapQuery.data?.supported ? bootstrapQuery.data : undefined;
  const fallbackEnabled = bootstrapQuery.data?.supported === false;
  const bootstrapError = bootstrapQuery.isError ? (bootstrapQuery.error as Error) : null;
  const campaignsTruncated = Boolean(bootstrapData?.campaigns?.ok && bootstrapData.campaigns.data.truncated);

  useEffect(() => {
    if (bootstrapData?.campaigns?.ok && !bootstrapData.campaigns.data.truncated) {
      qc.setQueryData(["dash", "campaigns"], bootstrapData.campaigns.data.rows);
    }
  }, [bootstrapData, qc]);

  const useStandaloneCompareSummary =
    !!compareSinceIso &&
    !bootstrapQuery.isPending &&
    (fallbackEnabled || (!bootstrapError && !bootstrapData?.compareSummary));
  const compareSummaryQuery = useQuery({
    queryKey: ["dash", "summary", compareSinceIso, since, campaignId],
    queryFn: () => fetchSummary(compareSinceIso!, { untilIso: since, campaignId: campaignId || undefined }),
    retry: false,
    enabled: useStandaloneCompareSummary,
  });

  const useStandaloneCompareSeries =
    !!compareSinceIso &&
    !bootstrapQuery.isPending &&
    (fallbackEnabled || (!bootstrapError && !bootstrapData?.compareSeries));
  const compareSeriesQuery = useQuery({
    queryKey: ["dash", "compare-series", bucket, compareSinceIso, since, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, compareSinceIso!, {
        metrics: true,
        campaignId: campaignId || undefined,
        untilIso: since,
      }),
    retry: false,
    enabled: useStandaloneCompareSeries,
  });

  const cachedCampaigns = qc.getQueryData<CampaignOption[]>(["dash", "campaigns"]);
  const useStandaloneCampaigns =
    Boolean(activeRetries.campaigns) ||
    fallbackEnabled ||
    campaignsTruncated ||
    (!bootstrapQuery.isPending && !bootstrapError && !bootstrapData?.campaigns && !cachedCampaigns);
  const campaignsQuery = useQuery({
    queryKey: ["dash", "campaigns"],
    queryFn: () => listAllEntities("campaigns"),
    retry: false,
    enabled: useStandaloneCampaigns,
  });

  const useStandaloneSummary =
    needSummary &&
    (Boolean(activeRetries.summary) ||
      (!bootstrapQuery.isPending && (fallbackEnabled || (!bootstrapError && !bootstrapData?.summary))));
  const summaryQuery = useQuery({
    queryKey: ["dash", "summary", since, until, campaignId],
    queryFn: () => fetchSummary(since, { untilIso: until, campaignId: campaignId || undefined }),
    retry: false,
    enabled: useStandaloneSummary,
  });

  const useStandaloneSeries =
    Boolean(activeRetries.series) ||
    (!bootstrapQuery.isPending && (fallbackEnabled || (!bootstrapError && !bootstrapData?.series)));
  const seriesQuery = useQuery({
    queryKey: ["dash", "series", bucket, since, until, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
    enabled: useStandaloneSeries,
  });

  const useStandaloneRecent =
    needRecent && !bootstrapQuery.isPending && (fallbackEnabled || (!bootstrapError && !bootstrapData?.recent));
  const recentQuery = useQuery({
    queryKey: ["dash", "recent", since, until, campaignId],
    queryFn: () => fetchClicks({ sinceIso: since, untilIso: until, limit: 10, campaignId: campaignId || undefined }),
    retry: false,
    enabled: useStandaloneRecent,
  });

  const summaryState = resolveBootstrapSection(
    needSummary,
    useStandaloneSummary,
    bootstrapQuery.isPending,
    bootstrapError,
    bootstrapData?.summary,
    summaryQuery,
  );
  const compareSummaryState = resolveBootstrapSection(
    !!compareSinceIso && needSummary,
    useStandaloneCompareSummary,
    bootstrapQuery.isPending,
    bootstrapError,
    bootstrapData?.compareSummary,
    compareSummaryQuery,
  );
  const seriesState = resolveBootstrapSection(
    true,
    useStandaloneSeries,
    bootstrapQuery.isPending,
    bootstrapError,
    bootstrapData?.series
      ? bootstrapData.series.ok
        ? { ok: true, data: bootstrapData.series.data.rows }
        : bootstrapData.series
      : undefined,
    seriesQuery,
  );
  const compareSeriesState = resolveBootstrapSection(
    !!compareSinceIso,
    useStandaloneCompareSeries,
    bootstrapQuery.isPending,
    bootstrapError,
    bootstrapData?.compareSeries
      ? bootstrapData.compareSeries.ok
        ? { ok: true, data: bootstrapData.compareSeries.data.rows }
        : bootstrapData.compareSeries
      : undefined,
    compareSeriesQuery,
  );
  const recentState = resolveBootstrapSection<ClickPage>(
    needRecent,
    useStandaloneRecent,
    bootstrapQuery.isPending,
    bootstrapError,
    bootstrapData?.recent,
    recentQuery,
  );
  const campaignOptions: CampaignOption[] = useStandaloneCampaigns
    ? (campaignsQuery.data ?? []).map((row) => ({ id: String(row.id), name: String(row.name ?? row.id) }))
    : bootstrapData?.campaigns?.ok && !bootstrapData.campaigns.data.truncated
      ? bootstrapData.campaigns.data.rows
      : (cachedCampaigns ?? []);
  const campaignsError = useStandaloneCampaigns
    ? campaignsQuery.isError
      ? campaignsQuery.error
      : null
    : bootstrapData?.campaigns && !bootstrapData.campaigns.ok
      ? new Error(bootstrapData.campaigns.error)
      : null;

  const deltas = useMemo(
    () =>
      summaryDeltas(
        !summaryState.isPending && !summaryState.isError ? summaryState.data : undefined,
        !compareSummaryState.isPending && !compareSummaryState.isError ? compareSummaryState.data : undefined,
      ),
    [summaryState, compareSummaryState],
  );
  const comparePoints: TimeSeriesPoint[] =
    !compareSeriesState.isPending && !compareSeriesState.isError ? (compareSeriesState.data ?? []) : [];

  // F-DASH-13：每个失败区块都给出可恢复的 Retry；bootstrap 整体/分节失败时重取 bootstrap，
  // 独立查询失败时只重取该查询，保留其余已成功区块。
  const retryCampaigns = () => (useStandaloneCampaigns ? campaignsQuery.refetch() : bootstrapQuery.refetch());
  const retrySummary = () => {
    if (bootstrapError) return bootstrapQuery.refetch();
    setRetryFlags((prev) => ({
      ...(prev.scope === bootstrapScopeKey ? prev : { scope: bootstrapScopeKey }),
      summary: true,
    }));
    return summaryQuery.refetch();
  };
  const retrySeries = () => {
    if (bootstrapError) return bootstrapQuery.refetch();
    setRetryFlags((prev) => ({
      ...(prev.scope === bootstrapScopeKey ? prev : { scope: bootstrapScopeKey }),
      series: true,
    }));
    return seriesQuery.refetch();
  };
  const retryCompareSummary = () =>
    useStandaloneCompareSummary ? compareSummaryQuery.refetch() : bootstrapQuery.refetch();
  const retryCompareSeries = () =>
    useStandaloneCompareSeries ? compareSeriesQuery.refetch() : bootstrapQuery.refetch();
  const retryRecent = () => (useStandaloneRecent ? recentQuery.refetch() : bootstrapQuery.refetch());

  const refresh = () => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    refreshSawFetch.current = false;
    setRefreshPending(true);
    const nextNow = Date.now();
    const nextBounds = rangeBounds(dateValue, nextNow);
    if (nextBounds.since === since && nextBounds.until === until) {
      setRetryFlags({ scope: bootstrapScopeKey });
      void qc.invalidateQueries({ queryKey: ["dash"] });
    } else {
      setManualClock({ snapshot: querySnapshot, now: nextNow });
    }
  };

  const points: TimeSeriesPoint[] = !seriesState.isPending && !seriesState.isError ? (seriesState.data ?? []) : [];
  const hiddenKpis = DASHBOARD_KPIS.filter((metric) => !preferences.metrics.some((key) => key === metric.key)).map(
    (metric) => metric.key,
  );

  return (
    <section>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title" style={{ marginBottom: 0 }}>
          {t("dashboard.title", { defaultValue: "Dashboard" })}
        </h1>
        <div className="flex w-full flex-wrap items-center gap-2 xl:w-auto">
          <select
            aria-label={t("dashboard.campaigns", { defaultValue: "Campaigns" })}
            className="tc-select min-w-0 flex-1 sm:w-[220px] sm:flex-none"
            value={campaignId}
            onChange={(e) => updateQuery({ campaignId: e.target.value })}
          >
            <option value="">{t("dashboard.campaigns", { defaultValue: "Campaigns" })}</option>
            {campaignId && !campaignOptions.some((campaign) => campaign.id === campaignId) && (
              <option value={campaignId}>
                {t("dashboard.campaignOption", { id: campaignId, defaultValue: `Campaign ${campaignId}` })}
              </option>
            )}
            {campaignOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.id}
              </option>
            ))}
          </select>
          {/* #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 #47 e2e 锚点。 */}
          {(() => {
            const dateText =
              dateValue.kind === "custom"
                ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
                : rangeLabel(range, RANGES.find((r) => r.key === range)?.label ?? "Today");
            return (
              <div className="relative">
                <button
                  type="button"
                  aria-label={`${t("dashboard.dateRange.label")}: ${dateText}`}
                  className="tc-select flex h-[36px] w-[170px] items-center justify-between px-3 text-left"
                  aria-expanded={dateOpen}
                  onClick={() => setDateOpen((v) => !v)}
                >
                  <span className="truncate">{dateText}</span>
                  <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
                </button>
                {dateOpen && (
                  <DateRange
                    ariaLabel={t("dashboard.dateRange.label")}
                    value={dateValue}
                    onChange={(value) => updateQuery({ dateValue: value })}
                    onClose={() => setDateOpen(false)}
                  />
                )}
              </div>
            );
          })()}
          <select
            aria-label={t("dashboard.compareRange.label")}
            className="tc-select w-[170px]"
            value={compare}
            onChange={(e) => updateQuery({ compare: e.target.value as DashboardQueryState["compare"] })}
          >
            <option value="off">{t("dashboard.compareRange.off")}</option>
            <option value="prev">{t("dashboard.compareRange.prev")}</option>
            <option value="custom">{t("dashboard.compareRange.custom")}</option>
          </select>
          {compare === "custom" && (
            <select
              aria-label={t("dashboard.compareFactor.label")}
              className="tc-select w-[130px]"
              value={compareFactor}
              onChange={(e) => updateQuery({ compareFactor: Number(e.target.value) })}
            >
              {DASHBOARD_COMPARE_FACTORS.map((f) => (
                <option key={f} value={f}>
                  {f === 1
                    ? t("dashboard.compareSameLength", { defaultValue: "Same length" })
                    : t("dashboard.compareLonger", { factor: f, defaultValue: `${f}x longer` })}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            aria-label={t("dashboard.refresh.label")}
            aria-busy={dashFetching}
            className="tc-btn tc-icon-btn"
            data-testid="dashboard-refresh"
            disabled={refreshPending}
            onClick={refresh}
          >
            <Icon
              name="refresh"
              width={18}
              height={18}
              className={dashFetching ? "animate-spin text-[var(--tc-text-muted)]" : "text-[var(--tc-text-muted)]"}
            />
          </button>
          <button
            type="button"
            aria-label={t("dashboard.settings.label")}
            className="tc-btn tc-icon-btn"
            onClick={() => {
              setDateOpen(false);
              setPreferencesOpen(true);
            }}
          >
            <Icon name="gear" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
          </button>
        </div>
      </header>

      {!preferencesOpen && preferenceState.error && (
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          {preferenceState.error}
        </p>
      )}
      {campaignsError && (
        <div data-testid="dashboard-campaigns-error">
          <QueryErrorNotice
            scope="list"
            error={campaignsError}
            fetching={campaignsQuery.isFetching || bootstrapQuery.isFetching}
            onRetry={retryCampaigns}
          />
        </div>
      )}
      {preferences.metrics.length === 0 ? (
        <div className="tc-panel flex flex-wrap items-center justify-between gap-2 p-3 text-sm text-[var(--tc-muted)]">
          <span>{t("dashboard.noMetrics", { defaultValue: "No metrics selected." })}</span>
          <button type="button" className="tc-btn" onClick={() => setPreferencesOpen(true)}>
            {t("dashboard.configure", { defaultValue: "Configure dashboard" })}
          </button>
        </div>
      ) : summaryState.isError ? (
        <div data-testid="dashboard-summary-error">
          <QueryErrorNotice
            scope="metrics"
            error={summaryState.error}
            fetching={summaryQuery.isFetching || bootstrapQuery.isFetching}
            onRetry={retrySummary}
          />
        </div>
      ) : summaryState.isPending || !summaryState.data ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          {t("dashboard.loadingMetrics", { defaultValue: "Loading metrics…" })}
        </p>
      ) : (
        <>
          {/* #1541：移动端不再强制 640px 内滚——KpiCards 自身 flex-wrap，320/375/390 全部 KPI 直接可见。 */}
          <KpiCards summary={summaryState.data} hidden={hiddenKpis} deltas={deltas} />
          <div
            data-testid="dashboard-web-perf-strip"
            className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-3 py-2 text-xs"
          >
            <span className="font-medium text-[var(--tc-muted)]">
              {t("dashboard.webPerf.title", { defaultValue: "Web Performance" })}
            </span>
            <span className="inline-flex items-center gap-1.5" data-testid="web-perf-ttbAvg">
              <span className="text-[var(--tc-muted)]">
                {t("dashboard.webPerf.ttbAvg", { defaultValue: "TTB Avg" })}
              </span>
              <span className="font-medium tabular-nums">
                {summaryState.data.ttbAvg == null ? "—" : `${fmtInt(summaryState.data.ttbAvg)} ms`}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5" data-testid="web-perf-ttfbP75">
              <span className="text-[var(--tc-muted)]">
                {t("dashboard.webPerf.ttfbP75", { defaultValue: "TTFB P75" })}
              </span>
              <span
                className={`font-medium tabular-nums ${
                  summaryState.data.ttfbP75 == null
                    ? ""
                    : rumGradeClass(gradeCwvMetric("ttfbP75", summaryState.data.ttfbP75))
                }`}
              >
                {summaryState.data.ttfbP75 == null ? "—" : `${fmtInt(summaryState.data.ttfbP75)} ms`}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5" data-testid="web-perf-lcpP75">
              <span className="text-[var(--tc-muted)]">
                {t("dashboard.webPerf.lcpP75", { defaultValue: "LCP P75" })}
              </span>
              <span
                className={`font-medium tabular-nums ${
                  summaryState.data.lcpP75 == null
                    ? ""
                    : rumGradeClass(gradeCwvMetric("lcpP75", summaryState.data.lcpP75))
                }`}
              >
                {summaryState.data.lcpP75 == null ? "—" : `${fmtInt(summaryState.data.lcpP75)} ms`}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5" data-testid="web-perf-clsP75">
              <span className="text-[var(--tc-muted)]">
                {t("dashboard.webPerf.clsP75", { defaultValue: "CLS P75" })}
              </span>
              <span
                className={`font-medium tabular-nums ${
                  summaryState.data.clsP75 == null
                    ? ""
                    : rumGradeClass(gradeCwvMetric("clsP75", summaryState.data.clsP75))
                }`}
              >
                {summaryState.data.clsP75 == null ? "—" : summaryState.data.clsP75.toFixed(3)}
              </span>
            </span>
          </div>
        </>
      )}
      {compare !== "off" && compareSummaryState.isError && (
        <div data-testid="dashboard-comparison-summary-error">
          <QueryErrorNotice
            scope="metrics"
            error={compareSummaryState.error}
            fetching={compareSummaryQuery.isFetching || bootstrapQuery.isFetching}
            onRetry={retryCompareSummary}
          />
        </div>
      )}

      <div className="mt-[40px]">
        {seriesState.isError ? (
          <div data-testid="dashboard-chart-error">
            <QueryErrorNotice
              scope="report"
              error={seriesState.error}
              fetching={seriesQuery.isFetching || bootstrapQuery.isFetching}
              onRetry={retrySeries}
            />
          </div>
        ) : seriesState.isPending ? (
          <p role="status" className="text-sm text-[var(--tc-muted)]">
            {t("dashboard.loadingChart", { defaultValue: "Loading chart…" })}
          </p>
        ) : (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
              <label className="flex items-center gap-2 text-xs text-[var(--tc-muted)]">
                {t("dashboard.chartMetric", { defaultValue: "Chart metric" })}
                <select
                  aria-label={t("dashboard.chartMetric", { defaultValue: "Chart metric" })}
                  data-testid="dashboard-chart-metric"
                  className="h-[36px] min-h-[36px] rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2.5 text-sm text-[var(--tc-text)]"
                  value={chartMetric}
                  onChange={(e) => setChartMetric(e.target.value as ChartSeriesKey | "all")}
                >
                  <option value="all">
                    {t("dashboard.chartMetricOverview", { defaultValue: "Overview (all KPIs)" })}
                  </option>
                  {DASHBOARD_WEB_PERF_CHART_METRICS.map((m) => (
                    <option key={m.key} value={m.key}>
                      {t(`trends.metric.${m.key}`, { defaultValue: m.label })}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <DashboardChart
              points={points}
              bucket={bucket}
              sinceIso={since}
              untilIso={until}
              selectedMetric={chartMetric}
              compareSinceIso={compareSinceIso ?? undefined}
              compareUntilIso={since}
              comparePoints={
                compare === "off" || compareSeriesState.isPending || compareSeriesState.isError
                  ? undefined
                  : comparePoints
              }
            />
          </div>
        )}
        {compare !== "off" && compareSeriesState.error && (
          <div data-testid="dashboard-comparison-series-error">
            <QueryErrorNotice
              scope="report"
              error={compareSeriesState.error}
              fetching={compareSeriesQuery.isFetching || bootstrapQuery.isFetching}
              onRetry={retryCompareSeries}
            />
          </div>
        )}
      </div>

      <div className="mt-[14px] grid grid-cols-1 gap-4 lg:grid-cols-2">
        {selectedPanels.map((panel) => (
          <DashboardPanel
            key={panel.key}
            dim={panel.key}
            title={L(panel.label)}
            testIdTitle={panel.label}
            since={since}
            until={until}
            campaignId={campaignId}
            selectedColumns={preferences.panelColumns}
            bootstrapPending={bootstrapQuery.isPending}
            bootstrapError={bootstrapError}
            bootstrapSection={bootstrapData?.panels[panel.key]}
            bootstrapFetching={bootstrapQuery.isFetching}
            onBootstrapRetry={() => bootstrapQuery.refetch()}
            fallbackEnabled={fallbackEnabled}
          />
        ))}
        {selectedPanels.length === 0 && (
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
        {recentColumns.length === 0 ? (
          <p className="p-3 text-sm text-[var(--tc-muted)]">
            {t("dashboard.recentNoColumns", { defaultValue: "No recent click columns selected." })}
          </p>
        ) : recentState.isError ? (
          <div data-testid="dashboard-recent-error">
            <QueryErrorNotice
              scope="report"
              error={recentState.error}
              fetching={recentQuery.isFetching || bootstrapQuery.isFetching}
              onRetry={retryRecent}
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
            columns={recentColumns.map((column) => ({ ...column, label: L(column.label) }))}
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
