/**
 * @module web/src/components/entity-list/EntityListTable
 * Mantine DataTable wrapper and keyboard/semantic header integration for MantineEntityList.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Text } from "@mantine/core";
import { DataTable, type DataTableColumn } from "mantine-datatable";

import type { CampaignListState } from "../../lib/campaign-list-state";
import type { EntityConfig, EntityName, EntityRow } from "../../lib/entities";
import type { ListColumn } from "../../lib/entity-ui";
import i18n from "../../lib/i18n";
import type { ReportRow } from "../../lib/report";
import { applyTableHeaderSemantics } from "../../lib/table-header-semantics";
import { L } from "../../lib/ui-label";
import type { useColumnReorder } from "../../lib/use-column-reorder";

import { EntityEmptyActions, EntityPaginationFooter, EntityTableFooterSummary } from "./EntityTableFooter";
import type { EntityUiSpec } from "./types";

/** Props for `EntityListTable`. */
export interface EntityListTableProps {
  name: EntityName;
  config: EntityConfig;
  ui: EntityUiSpec;
  narrow: boolean;
  writable: boolean;
  offersReadable: boolean;
  urlState: CampaignListState;
  rows: EntityRow[];
  total: number;
  pages: number;
  page: number;
  pageSize: number;
  sort: string;
  order: "asc" | "desc";
  sortableKeys: Set<string>;
  visibleColumns: ListColumn[];
  metricColumns: ListColumn[];
  columnsWithActions: DataTableColumn<EntityRow>[];
  widths: Record<string, number>;
  columnWidth: (key: string) => number;
  reorder: ReturnType<typeof useColumnReorder>;
  listLoading: boolean;
  listFetching: boolean;
  listSuccess: boolean;
  listPlaceholderData: boolean;
  listError: boolean;
  statsLoading: boolean;
  totals: ReportRow[];
  totalsReady: boolean;
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  selectedRecords: EntityRow[];
  pageIds: string[];
  scopeActionable: boolean;
  jumpValue: string;
  setJumpValue: (value: string) => void;
  exportBusy: boolean;
  writeSearch: (next: string) => void;
  writeListState: (patch: Partial<CampaignListState>, options?: { replace?: boolean }) => void;
  goToPage: (next: number, mark?: boolean) => void;
  applyJump: () => void;
  prefetchPage: (targetPage: number) => void;
  clearSelection: () => void;
  onExportCsv: () => Promise<void>;
}

function syncEntityTableColumnWidths(
  table: HTMLTableElement | null,
  widths: Record<string, number>,
  columnWidth: (key: string) => number,
) {
  if (!table) return;
  const hasCustomWidths = Object.keys(widths).length > 0;
  table.style.tableLayout = hasCustomWidths ? "fixed" : "";
  let totalWidth = 0;
  table.querySelectorAll<HTMLTableCellElement>("thead th").forEach((th) => {
    const key = th.querySelector<HTMLElement>("[data-col-key]")?.dataset.colKey;
    if (!hasCustomWidths) {
      if (key) {
        th.style.minWidth = "";
        th.style.maxWidth = "";
      }
      return;
    }
    if (key) {
      const w = widths[key] ?? columnWidth(key);
      const px = `${w}px`;
      th.style.width = px;
      th.style.minWidth = px;
      th.style.maxWidth = px;
      totalWidth += w;
      return;
    }
    const measured = Math.round(th.getBoundingClientRect().width) || 44;
    th.style.width = `${measured}px`;
    th.style.minWidth = `${measured}px`;
    totalWidth += measured;
  });
  table.style.width = hasCustomWidths && totalWidth > 0 ? `${Math.round(totalWidth)}px` : "";
  table.style.minWidth = hasCustomWidths ? "100%" : "";
}

function useEntityTableRefs(
  visibleColumns: ListColumn[],
  sortableKeys: Set<string>,
  sort: string,
  order: "asc" | "desc",
  widths: Record<string, number>,
  columnWidth: (key: string) => number,
) {
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (scrollViewportRef.current) scrollViewportRef.current.tabIndex = 0;
  }, []);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const setTableRef = useCallback((node: HTMLTableElement | null) => {
    tableRef.current = node;
  }, []);
  const semanticColumns = useMemo(
    () => visibleColumns.map((column) => ({ key: column.key, sortable: sortableKeys.has(column.key) })),
    [visibleColumns, sortableKeys],
  );
  useLayoutEffect(() => {
    applyTableHeaderSemantics(tableRef.current, semanticColumns, { key: sort, dir: order });
    syncEntityTableColumnWidths(tableRef.current, widths, columnWidth);
  }, [semanticColumns, sort, order, widths, columnWidth]);
  return { scrollViewportRef, setTableRef };
}

/**
 * Renders the entity DataTable, empty-state actions, pagination controls, totals row, and selection footer.
 */
export function EntityListTable(props: EntityListTableProps) {
  const { name, narrow, rows, total, sort, order, sortableKeys, visibleColumns, columnsWithActions, reorder } = props;
  const { scrollViewportRef, setTableRef } = useEntityTableRefs(
    visibleColumns,
    sortableKeys,
    sort,
    order,
    props.widths,
    props.columnWidth,
  );
  const hideEmpty = props.listLoading || props.listFetching || props.listError || rows.length > 0;

  return (
    <>
      {props.listSuccess && !props.listFetching && !props.listPlaceholderData && total === 0 && (
        <EntityEmptyActions {...props} />
      )}

      <div data-testid="entity-table" data-column-order-group onClickCapture={reorder.onClickCapture}>
        <DataTable
          className="tc-mantine-table"
          data-testid={`${name}-table`}
          records={rows}
          columns={columnsWithActions}
          idAccessor={(row) => String(row.id)}
          fetching={props.listFetching}
          height="calc(100dvh - 300px)"
          minHeight={420}
          scrollViewportRef={scrollViewportRef}
          scrollAreaProps={{ type: "auto", scrollbarSize: 10 }}
          tableRef={setTableRef}
          highlightOnHover
          withTableBorder
          pinFirstColumn={!narrow}
          pinLastColumn={narrow}
          selectionTrigger="cell"
          allRecordsSelectionCheckboxProps={{
            "aria-label": i18n.t("table.selectAllRows", { defaultValue: "Select all rows on this page" }),
          }}
          getRecordSelectionCheckboxProps={(_record, index) => ({
            "aria-label": i18n.t("table.selectRow", {
              index: String(index + 1),
              defaultValue: `Select row ${index + 1}`,
            }),
          })}
          selectedRecords={props.selectedRecords}
          onSelectedRecordsChange={(records) => {
            if (!props.scopeActionable) return;
            const kept = props.selected.filter((id) => !props.pageIds.includes(id));
            props.setSelected([...new Set([...kept, ...records.map((row) => String(row.id))])]);
          }}
          emptyState={
            hideEmpty ? (
              <></>
            ) : (
              <div data-testid="entity-empty">
                <Text data-testid={`${name}-mantine-empty`} style={{ color: "var(--tc-text)" }}>
                  {L("No data")}
                </Text>
              </div>
            )
          }
          noRecordsText={hideEmpty ? "" : L("No data")}
        />
      </div>

      <EntityPaginationFooter {...props} />
      <EntityTableFooterSummary
        name={name}
        metricColumns={props.metricColumns}
        statsLoading={props.statsLoading}
        totals={props.totals}
        totalsReady={props.totalsReady}
        selectedCount={props.selected.length}
        clearSelection={props.clearSelection}
      />
    </>
  );
}
