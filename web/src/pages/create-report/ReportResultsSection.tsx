/**
 * @module web/src/pages/create-report/ReportResultsSection
 * Status notices, bulk-block bar, ReportGrid, MantinePager, and AE sampling disclosure.
 */
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";

import MantinePager from "../../components/MantinePager";
import QueryErrorNotice from "../../components/QueryErrorNotice";
import ReportGrid from "../../components/ReportGrid";
import { EmptyOrErrorState } from "../../components/ui-blocks/barrel";
import {
  ReportBulkBlockBar,
  actionableEntityForDim,
  blockRuleTypeForDim,
  type BulkBlockItem,
} from "../../components/ReportRowActions";
import type { GroupedRow } from "../../lib/report";
import { canResetReportFilters, resolveReportViewState, type ReportViewStateKind } from "../../lib/report-view-state";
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
  onResetFilters: () => void;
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
          {t("report.notice.rumOnlyUnavailable")}
        </p>
      )}
      {activeApplied && !activeRumOnly && !conversionsAvailable && (
        <p role="status" className="mt-4 text-sm text-[var(--tc-muted)]">
          {t("report.notice.conversionUnavailable")}
        </p>
      )}
      {(currencies?.length ?? 0) > 1 && (
        <p role="status" data-testid="report-currency-mixed" className="mt-4 text-sm text-[var(--tc-muted)]">
          {t("report.notice.currencyMixed", { currencies: currencies!.join(" / ") })}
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
          {t(RANGE_SOURCE_KEYS[queryData.rangeSource])}
          {queryData.rangeCoverageComplete === false ? ` · ${t("report.rangeSource.coverageIncomplete")}` : ""}
        </p>
      )}
    </>
  );
}

const RANGE_SOURCE_KEYS: Record<NonNullable<GroupedReportData["rangeSource"]>, string> = {
  d1: "report.rangeSource.d1",
  ae: "report.rangeSource.ae",
  "d1+ae": "report.rangeSource.d1Ae",
};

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
  viewState: ReportViewStateKind,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (!activeApplied || viewState === "noQuery") return t("report.create.selectGroupingHint");
  return viewState === "loading" ? t("report.create.loading") : t("report.create.noData");
}

function ReportEmptyState({ canReset, onResetFilters }: { canReset: boolean; onResetFilters: () => void }) {
  const { t } = useTranslation();
  return (
    <div data-testid="report-table">
      <EmptyOrErrorState
        kind="empty"
        testId="report-empty-state"
        title={t("report.create.noData")}
        description={t("report.empty.noMatch")}
        actionLabel={canReset ? t("filter.reset", { defaultValue: "Reset filters" }) : undefined}
        onAction={canReset ? onResetFilters : undefined}
      />
    </div>
  );
}

function ReportResultsPager(props: ReportResultsSectionProps) {
  const { rows, safePage, pageSize, queryData } = props;
  return (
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
  );
}

export function ReportResultsSection(props: ReportResultsSectionProps) {
  const { t } = useTranslation();
  const { activeApplied, activeRumOnly, conversionsAvailable, queryData, rows, safePage, pageSize } = props;
  const viewState = resolveReportViewState({
    hasAppliedQuery: Boolean(activeApplied),
    isLoading: props.isLoading,
    error: props.queryError,
    rowCount: rows.length,
  });
  const showResults = viewState !== "error";
  const isEmpty = viewState === "empty";
  const canReset = isEmpty && canResetReportFilters(activeApplied?.filters);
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
      <div className="mt-[12px]" data-report-view-state={viewState}>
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
        {!showResults ? null : isEmpty ? (
          <ReportEmptyState canReset={canReset} onResetFilters={props.onResetFilters} />
        ) : (
          <ReportGrid
            rows={rows}
            page={safePage}
            pageSize={pageSize}
            onSortChange={() => props.onChangePage(0)}
            getKey={(r) => r.values.join("|")}
            emptyText={resolveEmptyText(activeApplied, viewState, t)}
            testId="report-table"
            handle
            columnOrder={props.gridOrder}
            onColumnOrderChange={props.onReorderColumns}
            totalsRow={totalsRow}
            columns={columns}
          />
        )}
      </div>
      {showResults && <ReportResultsPager {...props} />}
      <p className="mt-3 text-xs text-[var(--tc-muted)]" data-testid="sampling-disclosure">
        {t("report.sampling.notice")}
      </p>
    </>
  );
}
