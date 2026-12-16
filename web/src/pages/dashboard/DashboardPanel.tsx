/**
 * @module web/src/pages/dashboard/DashboardPanel
 * Dimension breakdown panel (top rows + partial totals) for the Dashboard page.
 */
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { countryCode, countryLabel } from "../../../../shared/countries";
import { CONVERSION_METRICS_NOTICE } from "../../../../shared/report-capabilities";
import QueryErrorNotice from "../../components/QueryErrorNotice";
import ReportGrid, { type GridColumn } from "../../components/ReportGrid";
import type { BootstrapSection } from "../../lib/dashboard-bootstrap";
import {
  DASHBOARD_PANEL_COLUMN_OPTIONS,
  dashboardPanelMetricValue,
  type DashboardPanelColumnKey,
  type DashboardPanelKey,
} from "../../lib/dashboard-state";
import { queryKeys } from "../../lib/query-keys";
import { fetchDimensionReport, fmtInt, type ReportRow } from "../../lib/report";
import { DASHBOARD_PANEL_VISIBLE_ROWS, dashboardPanelTotals } from "../../lib/report-dashboard-panel";
import { L } from "../../lib/ui-label";

/**
 * Props for {@link DashboardPanel}.
 */
export interface DashboardPanelProps {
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
}

function resolvePanelState(args: {
  hasColumns: boolean;
  shouldFetchStandalone: boolean;
  q: { isPending: boolean; isError: boolean; error: unknown; isFetching: boolean; data?: ReportRow[] };
  bootstrapPending: boolean;
  bootstrapError?: Error | null;
  bootstrapSection?: BootstrapSection<ReportRow[]>;
  bootstrapFetching: boolean;
}) {
  const {
    hasColumns,
    shouldFetchStandalone,
    q,
    bootstrapPending,
    bootstrapError,
    bootstrapSection,
    bootstrapFetching,
  } = args;
  const isPending =
    hasColumns && (shouldFetchStandalone ? q.isPending : bootstrapPending || (!bootstrapError && !bootstrapSection));
  let error: unknown = null;
  if (shouldFetchStandalone) {
    error = q.isError ? q.error : null;
  } else if (bootstrapError) {
    error = bootstrapError;
  } else if (bootstrapSection && !bootstrapSection.ok) {
    error = bootstrapSection.error;
  }
  const fetching = shouldFetchStandalone ? q.isFetching : bootstrapFetching;
  const rows = shouldFetchStandalone ? (q.data ?? []) : bootstrapSection?.ok ? bootstrapSection.data : [];
  return { isPending, error, fetching, rows };
}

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

/**
 * Renders a single Dashboard dimension panel with bootstrap/standalone query fallback and retry support.
 */
export function DashboardPanel({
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
}: DashboardPanelProps) {
  const { t } = useTranslation();
  const hasColumns = selectedColumns.length > 0;
  const shouldFetchStandalone =
    hasColumns && !bootstrapPending && (fallbackEnabled || (!bootstrapError && !bootstrapSection));
  const q = useQuery({
    queryKey: queryKeys.dashboard.panel(dim, since, until, campaignId),
    queryFn: () =>
      fetchDimensionReport(dim, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
    enabled: shouldFetchStandalone,
  });
  const state = resolvePanelState({
    hasColumns,
    shouldFetchStandalone,
    q,
    bootstrapPending,
    bootstrapError,
    bootstrapSection,
    bootstrapFetching,
  });
  const retry = () => (shouldFetchStandalone ? q.refetch() : onBootstrapRetry());

  return (
    <section className="tc-panel" data-testid={`panel-${dim}`} aria-labelledby={`panel-heading-${dim}`}>
      <h2 id={`panel-heading-${dim}`} className="border-b border-[var(--tc-border)] px-3 py-2 text-sm">
        {title}
      </h2>
      {!hasColumns ? (
        <p className="p-3 text-sm text-[var(--tc-muted)]">
          {t("dashboard.noPanelColumns", { defaultValue: "No top block columns selected." })}
        </p>
      ) : state.error ? (
        <QueryErrorNotice scope="report" error={state.error} fetching={state.fetching} onRetry={retry} />
      ) : state.isPending ? (
        <p role="status" className="p-3 text-sm text-[var(--tc-muted)]">
          {t("dashboard.panel.loadingTitle", { title, defaultValue: `Loading ${title}…` })}
        </p>
      ) : (
        <PanelTable
          dim={dim}
          title={title}
          testIdTitle={testIdTitle}
          rows={state.rows}
          selectedColumns={selectedColumns}
        />
      )}
    </section>
  );
}
