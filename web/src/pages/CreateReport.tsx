/**
 * @module web/src/pages/CreateReport
 * Custom grouped report builder page composing header actions, filter chips, grouping controls, and results table.
 */
import { Link } from "react-router";
import { Button, NativeSelect, UnstyledButton } from "@mantine/core";

import FilterDialog from "../components/FilterDialog";
import PageHeader from "../components/PageHeader";
import { Icon } from "../components/icons";
import {
  GROUPING_DIMS,
  reportFiltersToRules,
  reportRulesToFilters,
  type GroupingDim,
  type ReportFilters,
} from "../lib/report";
import { ReportChipsBar } from "./create-report/ReportChipsBar";
import { ReportResultsSection } from "./create-report/ReportResultsSection";
import { ReportSavedPanel } from "./create-report/ReportSavedPanel";
import { dimLabel, isRumCompatibleDim } from "./create-report/types";
import { useCreateReportState } from "./create-report/useCreateReportState";

function ActiveFiltersSummary({
  filters,
  applied,
  t,
  onClear,
}: {
  filters: ReportFilters;
  applied: boolean;
  t: ReturnType<typeof useCreateReportState>["t"];
  onClear: () => void;
}) {
  const entries = Object.entries(filters);
  if (entries.length === 0) return null;
  return (
    <div className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <span
        className="min-w-0 break-all text-xs text-[var(--tc-muted)]"
        data-testid="create-report-filters-summary"
        data-filter-state={applied ? "applied" : "draft"}
      >
        {t("report.create.filtersPrefix")} {entries.map(([k, v]) => `${dimLabel(k as GroupingDim, t)}=${v}`).join(", ")}
      </span>
      <Button
        type="button"
        variant="subtle"
        size="compact-xs"
        data-testid="create-report-filters-clear"
        onClick={onClear}
        title={t("report.chip.clear", { defaultValue: "Clear" })}
      >
        {t("report.chip.clear", { defaultValue: "Clear" })}
      </Button>
    </div>
  );
}

/**
 * Create Report page (`/reports/create`).
 */
export default function CreateReport() {
  const s = useCreateReportState();
  const { t } = s;
  const activeFilterCount = Object.keys(s.filters).length;

  return (
    <section>
      <PageHeader
        title={t("report.create.heading")}
        className="mb-4 flex flex-wrap items-center justify-between gap-2"
        titleClassName="!m-0 min-w-0"
        actions={
          <ReportSavedPanel
            dims={s.dims}
            filters={s.filters}
            dateRange={s.dateRange}
            timeBasis={s.timeBasis}
            visible={s.visible}
            visibleKeys={s.visibleKeys}
            defaultVisible={s.DEFAULT_VISIBLE}
            dimensionKeys={s.dimensionKeys}
            metricOptions={s.metrics.map((m) => ({ key: m.key, label: m.label }))}
            canRefresh={Boolean(s.activeApplied)}
            isFetching={s.query.isFetching}
            onCreate={s.create}
            onApplyPreset={s.applySavedPreset}
            onRefresh={() => {
              s.changePage(0);
              void s.query.refetch();
            }}
            onChangeColumns={s.changeColumns}
            onReorderColumns={s.columns.reorder}
            onResetColumns={s.columns.reset}
          />
        }
      />

      <ReportChipsBar
        filters={s.filters}
        draftRumOnly={s.draftRumOnly}
        hasAeOnlyDraft={s.hasAeOnlyDraft}
        dateRange={s.dateRange}
        dateOpen={s.dateOpen}
        onDateOpenChange={s.setDateOpen}
        onDateRangeChange={s.setDateRange}
        onApplyFilters={s.applyFilters}
      />

      <div className="mt-4 flex flex-wrap items-center gap-5">
        <Link to="/reports/clicks" className="tc-link inline-flex items-center gap-1">
          <Icon name="external" width={14} height={14} /> {t("report.create.clicksLog")}
        </Link>
        <Link to="/reports/conversions" className="tc-link inline-flex items-center gap-1">
          <Icon name="external" width={14} height={14} /> {t("report.create.conversionsLog")}
        </Link>
        <ActiveFiltersSummary filters={s.filters} applied={Boolean(s.activeApplied)} t={t} onClear={s.resetFilters} />
      </div>

      <div className="mt-[14px] flex flex-wrap items-center gap-2">
        {s.groups.map((g, i) => {
          const used = new Set(s.groups.filter((x): x is GroupingDim => Boolean(x)));
          return (
            <div key={i} className="flex items-center gap-2">
              {i > 0 && <span className="text-[var(--tc-text-muted)]">›</span>}
              <NativeSelect
                aria-label={t("report.create.groupingLabel", { n: i + 1 })}
                size="sm"
                className="w-[160px]"
                value={g}
                onChange={(e) => {
                  const value = e.currentTarget.value as GroupingDim | "";
                  s.setGroups((cur) => cur.map((x, idx) => (idx === i ? value : x)));
                  s.changePage(0);
                }}
                data={[
                  { value: "", label: t("report.create.grouping") },
                  ...GROUPING_DIMS.filter((d) => d === g || !used.has(d)).map((d) => ({
                    value: d,
                    label: dimLabel(d, t),
                    disabled:
                      (s.draftRumOnly && d !== g && !isRumCompatibleDim(d)) ||
                      (s.hasAeOnlyDraft && d !== g && (d === "rumHost" || d === "rumPath")),
                  })),
                ]}
              />
            </div>
          );
        })}
        <Button
          type="button"
          variant={activeFilterCount > 0 ? "light" : "default"}
          size="sm"
          data-testid="create-report-filters-btn"
          onClick={() => s.setFiltersOpen(true)}
          title={t("report.create.filtersTitle")}
        >
          {t("report.create.filters")}
          {activeFilterCount > 0 && (
            <span className="ml-1 tabular-nums" data-testid="create-report-filters-count">
              ({activeFilterCount})
            </span>
          )}
        </Button>
        <div className="tc-seg" role="group" aria-label="Time basis" data-testid="create-report-time-basis">
          <UnstyledButton
            type="button"
            aria-pressed={s.timeBasis === "conversion"}
            onClick={() => s.setTimeBasis("conversion")}
          >
            Conversion time
          </UnstyledButton>
          <UnstyledButton type="button" aria-pressed={s.timeBasis === "click"} onClick={() => s.setTimeBasis("click")}>
            Click time
          </UnstyledButton>
        </div>
      </div>

      {s.filtersOpen && (
        <FilterDialog
          scope="report"
          allowedKeys={
            s.draftRumOnly
              ? ["campaignId", "landingId", "country", "device", "browser", "rumHost", "rumPath"]
              : undefined
          }
          excludeKeys={s.hasAeOnlyDraft ? ["rumHost", "rumPath"] : undefined}
          value={reportFiltersToRules(s.filters)}
          onClose={() => s.setFiltersOpen(false)}
          onApply={(rules) => {
            s.applyFilters(reportRulesToFilters(rules));
            s.setFiltersOpen(false);
          }}
        />
      )}

      <ReportResultsSection
        activeApplied={s.activeApplied}
        activeRumOnly={s.activeRumOnly}
        draftRumOnly={s.draftRumOnly}
        conversionsAvailable={s.conversionsAvailable}
        autoRan={s.autoRan}
        exportNote={s.exportNote}
        queryData={s.query.data}
        queryError={s.query.error}
        isLoading={s.query.isLoading}
        isFetching={s.query.isFetching}
        rows={s.rows}
        pageRows={s.pageRows}
        safePage={s.safePage}
        page={s.page}
        pageSize={s.pageSize}
        gridOrder={s.gridOrder}
        shown={s.shown}
        selectedRows={s.selectedRows}
        activeBlockTarget={s.activeBlockTarget}
        onRetry={() => s.query.refetch()}
        onResetFilters={s.resetFilters}
        onChangePage={s.changePage}
        onChangePageSize={s.setPageSize}
        onReorderColumns={s.columns.reorder}
        onSelectRows={s.setSelectedRows}
        onExport={s.exportCsv}
      />
    </section>
  );
}
