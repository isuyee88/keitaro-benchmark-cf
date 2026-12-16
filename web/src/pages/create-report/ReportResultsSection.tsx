/**
 * @module web/src/pages/create-report/ReportResultsSection
 * Status notices, bulk-block bar, ReportGrid, MantinePager, and AE sampling disclosure.
 */
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";

import MantinePager from "../../components/MantinePager";
import QueryErrorNotice from "../../components/QueryErrorNotice";
import ReportGrid from "../../components/ReportGrid";
import {
  ReportBulkBlockBar,
  actionableEntityForDim,
  blockRuleTypeForDim,
  type BulkBlockItem,
} from "../../components/ReportRowActions";
import type { GroupedRow } from "../../lib/report";
import { displayReportMetric } from "../../../../shared/report-capabilities";
import { buildReportGridColumns, totalCell } from "./reportColumns";
import { REPORT_MAX_ROWS, type AppliedReportConfig, type GroupedReportData, type MetricColumn } from "./types";

/** Props for {@link ReportResultsSection}. */
export interface ReportResultsSectionProps {
  activeApplied: AppliedReportConfig | null;
  activeRumOnly: boolean;
  draftRumOnly: boolean;
  conversionsAvailable: boolean;
  autoRan: boolean;
  exportNote: string | null;
  queryData: GroupedReportData | undefined;
  queryError: unknown;
  isLoading: boolean;
  isFetching: boolean;
  rows: GroupedRow[];
  pageRows: GroupedRow[];
  safePage: number;
  page: number;
  pageSize: number;
  gridOrder: string[];
  shown: MetricColumn[];
  selectedRows: Record<string, BulkBlockItem>;
  activeBlockTarget: {
    blockIdx: number;
    blockType: NonNullable<ReturnType<typeof blockRuleTypeForDim>>;
    campIdx: number;
  } | null;
  onRetry: () => Promise<unknown>;
  onChangePage: (next: number) => void;
  onChangePageSize: (size: number) => void;
  onReorderColumns: (order: string[]) => void;
  onSelectRows: Dispatch<SetStateAction<Record<string, BulkBlockItem>>>;
  onExport: () => void;
}

function ReportHeaderNotices({
  activeApplied,
  activeRumOnly,
  draftRumOnly,
  conversionsAvailable,
  currencies,
}: {
  activeApplied: AppliedReportConfig | null;
  activeRumOnly: boolean;
  draftRumOnly: boolean;
  conversionsAvailable: boolean;
  currencies?: string[];
}) {
  const { t } = useTranslation();
  return (
    <>
      {(activeRumOnly || draftRumOnly) && (
        <p role="status" data-testid="create-report-rum-only-notice" className="mt-4 text-sm text-[var(--tc-muted)]">
          {t("report.notice.rumOnlyUnavailable", {
            defaultValue:
              "RUM-only mode (rumHost / rumPath): only shared/time/RUM dimensions and Web Performance metrics are available; click, conversion, cost, and Worker avg metrics are shown as —.",
          })}
        </p>
      )}
      {activeApplied && !activeRumOnly && !conversionsAvailable && (
        <p role="status" className="mt-4 text-sm text-[var(--tc-muted)]">
          {t("report.notice.conversionUnavailable")}
        </p>
      )}
      {(currencies?.length ?? 0) > 1 && (
        <p role="status" data-testid="report-currency-mixed" className="mt-4 text-sm text-[var(--tc-muted)]">
          多币种混算：{currencies!.join(" / ")}（未换汇，金额按原币相加）
        </p>
      )}
    </>
  );
}

function ReportDataNotices({
  exportNote,
  queryError,
  isFetching,
  autoRan,
  queryData,
  onRetry,
}: {
  exportNote: string | null;
  queryError: unknown;
  isFetching: boolean;
  autoRan: boolean;
  queryData: GroupedReportData | undefined;
  onRetry: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  return (
    <>
      {exportNote && (
        <p role="status" data-testid="export-note" className="mb-3 text-sm">
          {exportNote}
        </p>
      )}
      <QueryErrorNotice scope="report" error={queryError} fetching={isFetching} onRetry={onRetry} />
      {autoRan && (
        <p role="status" className="mb-3 text-sm text-[var(--tc-muted)]">
          {t("report.create.autoRanNote")}
        </p>
      )}
      {queryData?.truncated && (
        <p
          role="status"
          className="mb-2 rounded border border-[var(--tc-border-strong)] bg-[var(--tc-active)] p-3 text-sm text-[var(--tc-text-muted)]"
        >
          {t("report.create.truncated", { max: REPORT_MAX_ROWS })}
        </p>
      )}
      {queryData?.coverageTruncated && (
        <p
          role="status"
          data-testid="retention-truncated"
          className="mb-2 rounded border border-[var(--tc-border-strong)] bg-[var(--tc-active)] p-3 text-sm text-[var(--tc-text-muted)]"
        >
          {t("report.retention.truncated", { retentionDays: queryData.coverageRetentionDays ?? 90 })}
        </p>
      )}
      {queryData?.rangeSource && (
        <p
          role="status"
          data-testid="report-range-source"
          className="mb-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2.5 text-xs text-[var(--tc-text-muted)]"
        >
          {queryData.rangeSource === "d1"
            ? "Historical source: D1 hourly rollup (click_stats_hourly)"
            : queryData.rangeSource === "d1+ae"
              ? "Layered source: D1 hourly rollup (click_stats_hourly) + Analytics Engine (today)"
              : "Source: Analytics Engine (live/recent)"}
          {queryData.rangeCoverageComplete === false ? " · Rollup coverage incomplete" : ""}
        </p>
      )}
    </>
  );
}

/**
 * Renders CreateReport notices, data table, pagination, and AE sampling disclosure.
 */
function buildTotalsRow(
  props: ReportResultsSectionProps,
  t: ReturnType<typeof useTranslation>["t"],
): { cells: string[] } | undefined {
  const { activeApplied, activeRumOnly, conversionsAvailable, queryData, rows, shown } = props;
  if (!activeApplied || shown.length === 0) return undefined;
  const hasActionCol =
    actionableEntityForDim(activeApplied.dims[0]) ||
    (activeApplied.dims.some((d) => blockRuleTypeForDim(d) !== null) &&
      (Boolean(activeApplied.filters?.campaignId) || activeApplied.dims.includes("campaignId")));
  const totalsLabel = queryData?.truncated ? t("report.create.totalsPartial") : t("report.create.totals");
  return {
    cells: [
      ...(props.activeBlockTarget ? [""] : []),
      ...activeApplied.dims.map((_, i) => (i === 0 ? totalsLabel : "")),
      ...shown.map((m) =>
        String(
          displayReportMetric(m.key, conversionsAvailable, () => totalCell(m.key, rows), m.ast, {
            rumOnly: activeRumOnly,
          }),
        ),
      ),
      ...(hasActionCol ? [""] : []),
    ],
  };
}

function resolveEmptyText(
  activeApplied: AppliedReportConfig | null,
  isLoading: boolean,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (!activeApplied) return t("report.create.selectGroupingHint");
  return isLoading ? t("report.create.loading") : t("report.create.noData");
}

export function ReportResultsSection(props: ReportResultsSectionProps) {
  const { t } = useTranslation();
  const { activeApplied, activeRumOnly, conversionsAvailable, queryData, rows, safePage, pageSize } = props;
  const columns = buildReportGridColumns({ ...props, t });
  const totalsRow = buildTotalsRow(props, t);

  return (
    <>
      <ReportHeaderNotices
        activeApplied={activeApplied}
        activeRumOnly={activeRumOnly}
        draftRumOnly={props.draftRumOnly}
        conversionsAvailable={conversionsAvailable}
        currencies={queryData?.currencies}
      />
      <div className="mt-[12px]">
        <ReportDataNotices
          exportNote={props.exportNote}
          queryError={props.queryError}
          isFetching={props.isFetching}
          autoRan={props.autoRan}
          queryData={queryData}
          onRetry={props.onRetry}
        />
        <ReportBulkBlockBar
          items={Object.values(props.selectedRows)}
          onClear={() => props.onSelectRows({})}
          onBlocked={() => props.onSelectRows({})}
        />
        <ReportGrid
          rows={rows}
          page={safePage}
          pageSize={pageSize}
          onSortChange={() => props.onChangePage(0)}
          getKey={(r) => r.values.join("|")}
          emptyText={resolveEmptyText(activeApplied, props.isLoading, t)}
          testId="report-table"
          handle
          columnOrder={props.gridOrder}
          onColumnOrderChange={props.onReorderColumns}
          totalsRow={totalsRow}
          columns={columns}
        />
      </div>
      <MantinePager
        pageSize={pageSize}
        onPageSize={(n) => {
          props.onChangePageSize(n);
          props.onChangePage(0);
        }}
        from={rows.length === 0 ? 0 : safePage * pageSize + 1}
        to={Math.min(rows.length, (safePage + 1) * pageSize)}
        total={queryData?.truncated ? undefined : rows.length}
        hasPrev={safePage > 0}
        hasNext={(safePage + 1) * pageSize < rows.length}
        onPrev={() => props.onChangePage(props.page - 1)}
        onNext={() => props.onChangePage(props.page + 1)}
        page={safePage + 1}
        onPage={(next) => props.onChangePage(next - 1)}
        onExport={props.onExport}
        exportDisabled={rows.length === 0 || queryData?.truncated || props.isFetching || Boolean(props.queryError)}
      />
      <p className="mt-3 text-xs text-[var(--tc-muted)]" data-testid="sampling-disclosure">
        {t("report.sampling.notice")}
      </p>
    </>
  );
}
