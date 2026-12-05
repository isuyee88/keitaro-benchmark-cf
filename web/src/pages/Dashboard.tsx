import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import DimensionValue from "../components/DimensionValue";
import EntityRefLink from "../components/EntityRefLink";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { countryCode, countryLabel } from "../../../shared/countries";
import { CONVERSION_METRICS_NOTICE } from "../../../shared/report-capabilities";

import DashboardChart from "../components/DashboardChart";
import DashboardPreferences from "../components/DashboardPreferences";
import DateRange, { rangeBounds } from "../components/DateRange";
import KpiCards, { DASHBOARD_KPIS } from "../components/KpiCards";
import ReportGrid, { type GridColumn } from "../components/ReportGrid";
import { Icon } from "../components/icons";
import { CLICK_COLUMNS, fetchClicks, type ClickRow } from "../lib/clicks";
import { listAllEntities } from "../lib/entities";
import {
  DASHBOARD_COMPARE_FACTORS,
  DASHBOARD_PANEL_COLUMN_OPTIONS,
  DASHBOARD_PANEL_OPTIONS,
  DASHBOARD_PREFS_KEY,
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
  type Bucket,
  type ReportRow,
  type TimeSeriesPoint,
} from "../lib/report";
import { isoToDateTimeLocal } from "../lib/calendar";
import { fetchSummary } from "../lib/stats";
import { summaryDeltas } from "../lib/comparison";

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
  },
  { key: "ts", label: "Date and time", render: (row) => fmtDateTime(row.ts) },
  {
    key: "campaign",
    label: "Campaign",
    // #677：管理首页的 Campaign 引用直达编辑页；标签沿用服务端 labels 回退。
    render: (row) => <EntityRefLink entity="campaigns" id={row.campaignId} label={row.labels?.campaign} />,
  },
  { key: "os", label: "OS Logo", render: (row) => <DimensionValue kind="os" value={row.os} /> },
  { key: "browser", label: "Browser", render: (row) => <DimensionValue kind="browser" value={row.browser} /> },
  {
    key: "ip",
    label: RECENT_CLICK_IP.label,
    render: (row) => <span className="whitespace-nowrap font-mono text-xs">{RECENT_CLICK_IP.value(row)}</span>,
  },
  {
    key: "dest",
    label: "Destination",
    render: (row) => <EntityRefLink entity="offers" id={row.offerId} label={row.labels?.offer} />,
  },
];

function PanelTable({
  dim,
  title,
  rows,
  selectedColumns,
}: {
  dim: DashboardPanelKey;
  title: string;
  rows: ReportRow[];
  selectedColumns: DashboardPanelColumnKey[];
}) {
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
    },
    ...DASHBOARD_PANEL_COLUMN_OPTIONS.filter((column) => selectedColumns.includes(column.key)).map((column) => ({
      key: column.key,
      label: column.label,
      align: "right" as const,
      render: (row: ReportRow) => {
        const value = dashboardPanelMetricValue(dim, column.key, row);
        return typeof value === "number" ? fmtInt(value) : <span title={CONVERSION_METRICS_NOTICE}>{value}</span>;
      },
    })),
  ];
  return (
    <ReportGrid
      testId={`dashboard-${title.toLowerCase().replaceAll(" ", "-")}`}
      rows={rows.slice(0, 8)}
      getKey={(r) => r.name}
      columns={columns}
      // #463：补合计尾行（Keitaro 每表底部有汇总）。只汇总当前展示的前 8 行，
      // 与表格所见一致；首列显示 Σ，数值列求和，非数值列留空。
      totalsRow={{
        cells: [
          "Σ",
          ...DASHBOARD_PANEL_COLUMN_OPTIONS.filter((column) => selectedColumns.includes(column.key)).map((column) => {
            const values = rows
              .slice(0, 8)
              .map((row) => dashboardPanelMetricValue(dim, column.key, row))
              .filter((value): value is number => typeof value === "number");
            return values.length ? fmtInt(values.reduce((sum, value) => sum + value, 0)) : "";
          }),
        ],
      }}
    />
  );
}

function DashboardPanel({
  dim,
  title,
  since,
  until,
  campaignId,
  selectedColumns,
}: {
  dim: DashboardPanelKey;
  title: string;
  since: string;
  until?: string;
  campaignId: string;
  selectedColumns: DashboardPanelColumnKey[];
}) {
  const q = useQuery({
    queryKey: ["dash", "panel", dim, since, until, campaignId],
    queryFn: () =>
      fetchDimensionReport(dim, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
    enabled: selectedColumns.length > 0,
  });
  return (
    <section className="tc-panel" data-testid={`panel-${dim}`}>
      {selectedColumns.length === 0 || q.isPending || q.isError ? (
        <>
          <h2 className="border-b border-[var(--tc-border)] px-3 py-2 text-sm">{title}</h2>
          {selectedColumns.length === 0 ? (
            <p className="p-3 text-sm text-[var(--tc-muted)]">No top block columns selected.</p>
          ) : q.isError ? (
            <p role="alert" className="p-3 text-sm text-[var(--tc-neg)]">
              {title} failed: {q.error.message}
            </p>
          ) : (
            <p role="status" className="p-3 text-sm text-[var(--tc-muted)]">
              Loading {title}…
            </p>
          )}
        </>
      ) : (
        <PanelTable dim={dim} title={title} rows={q.data} selectedColumns={selectedColumns} />
      )}
    </section>
  );
}

export default function Dashboard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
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
        error: `Dashboard settings storage could not be read: ${error instanceof Error ? error.message : String(error)}`,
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
        error: `Dashboard settings could not be saved to storage: ${error instanceof Error ? error.message : String(error)}`,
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
  const compareSummaryQuery = useQuery({
    queryKey: ["dash", "summary", compareSinceIso, since, campaignId],
    queryFn: () => fetchSummary(compareSinceIso!, { untilIso: since, campaignId: campaignId || undefined }),
    retry: false,
    enabled: !!compareSinceIso,
  });
  const compareSeriesQuery = useQuery({
    queryKey: ["dash", "compare-series", bucket, compareSinceIso, since, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, compareSinceIso!, {
        metrics: true,
        campaignId: campaignId || undefined,
        untilIso: since,
      }),
    retry: false,
    enabled: !!compareSinceIso,
  });

  const campaignsQuery = useQuery({
    queryKey: ["dash", "campaigns"],
    queryFn: () => listAllEntities("campaigns"),
    retry: false,
  });

  const summaryQuery = useQuery({
    queryKey: ["dash", "summary", since, until, campaignId],
    queryFn: () => fetchSummary(since, { untilIso: until, campaignId: campaignId || undefined }),
    retry: false,
  });

  const deltas = useMemo(
    () =>
      summaryDeltas(
        summaryQuery.isSuccess ? summaryQuery.data : undefined,
        compareSummaryQuery.isSuccess ? compareSummaryQuery.data : undefined,
      ),
    [summaryQuery.isSuccess, summaryQuery.data, compareSummaryQuery.isSuccess, compareSummaryQuery.data],
  );
  const comparePoints: TimeSeriesPoint[] = compareSeriesQuery.data ?? [];

  const seriesQuery = useQuery({
    queryKey: ["dash", "series", bucket, since, until, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
  });

  const recentQuery = useQuery({
    queryKey: ["dash", "recent", since, until, campaignId],
    queryFn: () => fetchClicks({ sinceIso: since, untilIso: until, limit: 10, campaignId: campaignId || undefined }),
    retry: false,
    enabled: preferences.recentColumns.length > 0,
  });

  const refresh = () => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const nextNow = Date.now();
    const nextBounds = rangeBounds(dateValue, nextNow);
    if (nextBounds.since === since && nextBounds.until === until) {
      void qc.invalidateQueries({ queryKey: ["dash"] });
    } else {
      setManualClock({ snapshot: querySnapshot, now: nextNow });
    }
  };

  const points: TimeSeriesPoint[] = seriesQuery.data ?? [];
  const hiddenKpis = DASHBOARD_KPIS.filter((metric) => !preferences.metrics.some((key) => key === metric.key)).map(
    (metric) => metric.key,
  );
  const selectedPanels = DASHBOARD_PANEL_OPTIONS.filter((panel) => preferences.panels.includes(panel.key));
  const recentColumns = RECENT_COLUMNS.filter((column) => preferences.recentColumns.some((key) => key === column.key));

  return (
    <section>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title" style={{ marginBottom: 0 }}>
          Dashboard
        </h1>
        <div className="flex w-full flex-wrap items-center gap-2 xl:w-auto">
          <select
            aria-label="Campaigns"
            className="tc-select min-w-0 flex-1 sm:w-[220px] sm:flex-none"
            value={campaignId}
            onChange={(e) => updateQuery({ campaignId: e.target.value })}
          >
            <option value="">Campaigns</option>
            {campaignId && !campaignsQuery.data?.some((campaign) => String(campaign.id) === campaignId) && (
              <option value={campaignId}>Campaign {campaignId}</option>
            )}
            {(campaignsQuery.data ?? []).map((c) => (
              <option key={String(c.id)} value={String(c.id)}>
                {String(c.name ?? c.id)}
              </option>
            ))}
          </select>
          {/* #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 #47 e2e 锚点。 */}
          {(() => {
            const dateText =
              dateValue.kind === "custom"
                ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
                : (RANGES.find((r) => r.key === range)?.label ?? "Today");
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
                  {f === 1 ? "Same length" : `${f}x longer`}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            aria-label={t("dashboard.refresh.label")}
            className="tc-btn tc-icon-btn"
            onClick={refresh}
          >
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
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
      {campaignsQuery.isError && (
        <p role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-[var(--tc-neg)]">
          <span>Campaign list failed: {campaignsQuery.error.message}</span>
          <button type="button" className="tc-btn" onClick={() => void campaignsQuery.refetch()}>
            Retry
          </button>
        </p>
      )}
      {preferences.metrics.length === 0 ? (
        <div className="tc-panel flex flex-wrap items-center justify-between gap-2 p-3 text-sm text-[var(--tc-muted)]">
          <span>No metrics selected.</span>
          <button type="button" className="tc-btn" onClick={() => setPreferencesOpen(true)}>
            Configure dashboard
          </button>
        </div>
      ) : summaryQuery.isError ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-[var(--tc-neg)]">
          <span>Summary failed: {summaryQuery.error.message}</span>
          <button type="button" className="tc-btn" onClick={() => void summaryQuery.refetch()}>
            Retry
          </button>
        </p>
      ) : summaryQuery.isPending ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          Loading metrics…
        </p>
      ) : (
        <div className="overflow-x-auto">
          <div style={{ minWidth: Math.min(preferences.metrics.length * 92, 640) }}>
            <KpiCards summary={summaryQuery.data} hidden={hiddenKpis} deltas={deltas} />
          </div>
        </div>
      )}
      {compare !== "off" && compareSummaryQuery.isError && (
        <p role="alert" className="mt-2 text-sm text-[var(--tc-neg)]">
          Comparison summary failed: {compareSummaryQuery.error.message}
        </p>
      )}

      <div className="mt-[40px]">
        {seriesQuery.isError ? (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-[var(--tc-neg)]">
            <span>Chart failed: {seriesQuery.error.message}</span>
            <button type="button" className="tc-btn" onClick={() => void seriesQuery.refetch()}>
              Retry
            </button>
          </p>
        ) : seriesQuery.isPending ? (
          <p role="status" className="text-sm text-[var(--tc-muted)]">
            Loading chart…
          </p>
        ) : (
          <DashboardChart
            points={points}
            bucket={bucket}
            sinceIso={since}
            untilIso={until}
            compareSinceIso={compareSinceIso ?? undefined}
            compareUntilIso={since}
            comparePoints={compare === "off" || !compareSeriesQuery.isSuccess ? undefined : comparePoints}
          />
        )}
        {compare !== "off" && compareSeriesQuery.error && (
          <p role="alert" className="mt-1 text-xs text-[var(--tc-neg)]">
            Comparison failed: {(compareSeriesQuery.error as Error).message}
          </p>
        )}
      </div>

      <div className="mt-[14px] grid grid-cols-1 gap-4 lg:grid-cols-2">
        {selectedPanels.map((panel) => (
          <DashboardPanel
            key={panel.key}
            dim={panel.key}
            title={panel.label}
            since={since}
            until={until}
            campaignId={campaignId}
            selectedColumns={preferences.panelColumns}
          />
        ))}
        {selectedPanels.length === 0 && (
          <p className="tc-panel p-3 text-sm text-[var(--tc-muted)]">No top blocks selected.</p>
        )}
      </div>

      <section className="tc-panel mt-4">
        {/* #549：标题用语义正文色（原 --tc-muted 在 soft 的 --tc-surface-muted #f0f0f3 上仅 4.32:1）。 */}
        <h2 className="flex h-[36.7px] items-center border-b border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-3 text-[13px] text-[var(--tc-text)]">
          Recent Clicks
        </h2>
        {recentColumns.length === 0 ? (
          <p className="p-3 text-sm text-[var(--tc-muted)]">No recent click columns selected.</p>
        ) : recentQuery.isError ? (
          <p role="alert" className="p-3 text-sm text-[var(--tc-neg)]">
            Recent clicks failed: {recentQuery.error.message}
          </p>
        ) : recentQuery.isPending ? (
          <p role="status" className="p-3 text-sm text-[var(--tc-muted)]">
            Loading recent clicks…
          </p>
        ) : (
          <ReportGrid
            rows={recentQuery.data.rows}
            getKey={(r) => r.clickId}
            testId="recent-clicks"
            columns={recentColumns}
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
