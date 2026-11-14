import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import { useLogQuery } from "../lib/use-log-query";
import { orderedColumns } from "../lib/column-order";
import { useColumnReorder } from "../lib/use-column-reorder";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DragHandle from "../components/DragHandle";
import FilterDialog from "../components/FilterDialog";
import Pagination from "../components/Pagination";
import { Icon } from "../components/icons";
import RowDetailsDialog from "../lib/row-details-dialog";
import { conversionDetailSections } from "../lib/row-details";
import type { ConversionRow } from "../lib/conversions";
import { downloadCsvAndRecord } from "../lib/exports";
import {
  ALL_CONVERSION_COLUMN_KEYS,
  CONVERSION_COLUMNS,
  DEFAULT_CONVERSION_COLUMNS,
  conversionsToCsv,
  fetchConversions,
  loadConversionColumns,
  saveConversionColumns,
  type ConversionColumnKey,
  type ConversionCursor,
} from "../lib/conversions";

export default function ConversionLog() {
  const { search } = useLocation();
  return <ConversionLogView key={search} />;
}

function ConversionLogView() {
  const log = useLogQuery<ConversionCursor & { contextSnapshotIso?: string }>("conversions");
  const { filters, dateRange, pageSize, page, cursor, since, until } = log;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ConversionColumnKey[]>(() => loadConversionColumns());
  // #287 行详情：本地 state 弹层，关闭不触碰 URL query（查询状态保留）。
  const [detailRow, setDetailRow] = useState<ConversionRow | null>(null);
  const columns = useTableColumnOrder("conversion-table", ALL_CONVERSION_COLUMN_KEYS, visible);
  const associationKey = JSON.stringify([since, until, filters, pageSize, log.revision]);
  const association = useRef<{ key: string; snapshot?: string }>({ key: associationKey });

  const query = useQuery({
    queryKey: ["conversions", since, until, filters, pageSize, cursor, page, log.revision],
    queryFn: async () => {
      if (association.current.key !== associationKey) association.current = { key: associationKey };
      const contextSnapshotIso = cursor?.contextSnapshotIso ?? association.current.snapshot;
      const result = await fetchConversions({
        sinceIso: since,
        untilIso: until,
        cursor,
        filters,
        limit: pageSize,
        contextSnapshotIso,
      });
      if (association.current.key === associationKey) {
        association.current = { key: associationKey, snapshot: contextSnapshotIso ?? result.contextSnapshotIso };
      }
      return result;
    },
    retry: false,
    enabled: !log.error && log.ready,
  });

  const rows = log.error || !log.ready ? [] : (query.data?.rows ?? []);
  const visibleColumns = useMemo(
    () => orderedColumns(CONVERSION_COLUMNS, columns.order).filter((column) => visible.includes(column.key)),
    [visible, columns.order],
  );
  const visibleKeys = visibleColumns.map((column) => column.key);

  const changeColumns = (next: ConversionColumnKey[]) => {
    const ordered = [...new Set(next)].filter((key) => ALL_CONVERSION_COLUMN_KEYS.includes(key));
    const finalCols: ConversionColumnKey[] = ordered.length > 0 ? ordered : ["createdAt"];
    columns.preserve();
    setVisible(finalCols);
    saveConversionColumns(finalCols);
  };
  const toggleColumn = (key: ConversionColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);
  const reorder = useColumnReorder(visibleKeys, columns.reorder);

  const exportCsv = () => {
    downloadCsvAndRecord(
      `conversions-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`,
      conversionsToCsv(rows, visibleColumns),
    );
  };

  const next = () => {
    const d = query.data;
    if (!d?.nextBefore) return;
    const nextCursor = {
      before: d.nextBefore,
      beforeId: d.nextBeforeId ?? undefined,
      contextSnapshotIso: d.contextSnapshotIso,
    };
    log.next(nextCursor);
  };

  return (
    <section>
      <h1 className="page-title">Conversions log</h1>

      <div className="mt-[24px] flex items-center">
        <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)} data-testid="filters">
          Filters{filters.length > 0 ? ` (${filters.length})` : ""}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={log.refresh}>
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </button>
          <ColumnPicker
            columns={CONVERSION_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visibleKeys}
            onToggle={toggleColumn}
            onChange={changeColumns}
            onReorder={columns.reorder}
            onReset={() => {
              setVisible(DEFAULT_CONVERSION_COLUMNS);
              saveConversionColumns(DEFAULT_CONVERSION_COLUMNS);
              columns.reset(DEFAULT_CONVERSION_COLUMNS);
            }}
          />
        </div>
      </div>

      {(log.error || query.error) && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Conversions failed: {log.error ?? (query.error as Error).message}
          {log.error && (
            <button type="button" className="tc-btn ml-2" onClick={log.resetQuery}>
              Reset query
            </button>
          )}
        </p>
      )}

      <div className="mt-[11px] overflow-x-auto" data-testid="conversion-table">
        <table className="tc-table">
          <thead>
            <tr data-column-order-group>
              {visibleColumns.map((c) => (
                <th
                  key={c.key}
                  aria-label={c.label}
                  {...reorder.headerProps(c.key)}
                  className={reorder.over === c.key ? "tc-th-drop" : ""}
                >
                  <span className="inline-flex items-center gap-1">
                    {c.label}
                    <button
                      type="button"
                      className="tc-drag-handle"
                      aria-label={`调整列序 ${c.label}`}
                      title="Drag header to reorder; Alt+← / Alt+→"
                      {...reorder.handleProps(c.key)}
                    >
                      <DragHandle />
                    </button>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.conversionId}>
                {visibleColumns.map((c, index) => (
                  <td key={c.key} className={c.missing ? "text-[var(--tc-text-faint)]" : ""}>
                    {index === 0 && (
                      // 行详情热区：首列内嵌 chevron 按钮，避免与列序拖拽冲突。
                      <button
                        type="button"
                        className="tc-icon-btn mr-1 align-middle"
                        aria-label="View conversion details"
                        title="View details"
                        onClick={() => setDetailRow(r)}
                      >
                        <Icon name="chevron" width={14} height={14} className="text-[var(--tc-text-muted)]" />
                      </button>
                    )}
                    {c.missing ? <span title="Not stored yet (F5/F7)">—</span> : String(c.value(r))}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={visibleColumns.length}
                  className="h-[480px] text-center align-middle text-[var(--tc-text-muted)]"
                >
                  {query.isLoading || query.isFetching ? "Loading…" : "No conversions"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        pageSize={pageSize}
        onPageSize={log.setPageSize}
        from={rows.length === 0 ? 0 : page * pageSize + 1}
        to={page * pageSize + rows.length}
        hasPrev={page > 0}
        hasNext={!log.error && log.ready && Boolean(query.data?.nextBefore)}
        onPrev={log.previous}
        onNext={next}
        onExport={exportCsv}
        exportLabel={`Export current page (${rows.length} rows)`}
        exportDisabled={rows.length === 0}
      />

      {filtersOpen && (
        <FilterDialog
          scope="conversions"
          value={filters}
          dateRange={dateRange}
          onApply={log.apply}
          onClose={() => setFiltersOpen(false)}
        />
      )}

      {detailRow && (
        <RowDetailsDialog
          title="Conversion details"
          sections={conversionDetailSections(detailRow)}
          onClose={() => setDetailRow(null)}
        />
      )}
    </section>
  );
}
