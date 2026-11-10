import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ColumnPicker from "../components/ColumnPicker";
import { rangeBounds, type DateRangeValue } from "../components/DateRange";
import DragHandle from "../components/DragHandle";
import FilterDialog from "../components/FilterDialog";
import type { FilterRule } from "../../../shared/table-filters";
import Pagination from "../components/Pagination";
import { Icon } from "../components/icons";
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
  const [filters, setFilters] = useState<FilterRule[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ConversionColumnKey[]>(() => loadConversionColumns());
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<Array<ConversionCursor | undefined>>([undefined]);

  const [dateRange, setDateRange] = useState<DateRangeValue>({ kind: "preset", key: "24h" });

  const { since, until } = useMemo(() => rangeBounds(dateRange), [dateRange]);
  const cursor = cursors[page];

  const query = useQuery({
    queryKey: ["conversions", since, until, filters, pageSize, cursor, page],
    queryFn: () =>
      fetchConversions({
        sinceIso: since,
        untilIso: until,
        cursor,
        filters,
        limit: pageSize,
      }),
    retry: false,
  });

  const rows = query.data?.rows ?? [];
  const visibleColumns = useMemo(() => CONVERSION_COLUMNS.filter((c) => visible.includes(c.key)), [visible]);

  const changeColumns = (next: ConversionColumnKey[]) => {
    const ordered = ALL_CONVERSION_COLUMN_KEYS.filter((k) => next.includes(k));
    const finalCols: ConversionColumnKey[] = ordered.length > 0 ? ordered : ["createdAt"];
    setVisible(finalCols);
    saveConversionColumns(finalCols);
  };
  const toggleColumn = (key: ConversionColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);

  const exportCsv = () => {
    downloadCsvAndRecord(
      `conversions-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`,
      conversionsToCsv(rows, visibleColumns),
    );
  };

  const applyFilters = (rules: FilterRule[], range?: DateRangeValue) => {
    setFilters(rules);
    if (range) setDateRange(range);
    setPage(0);
    setCursors([undefined]);
  };

  const next = () => {
    const d = query.data;
    if (!d?.nextBefore) return;
    const nextCursor = { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined };
    setCursors((cur) => {
      const copy = [...cur];
      copy[page + 1] = nextCursor;
      return copy;
    });
    setPage((p) => p + 1);
  };

  return (
    <section>
      <h1 className="page-title">Conversions log</h1>

      <div className="mt-[24px] flex items-center">
        <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)} data-testid="filters">
          Filters{filters.length > 0 ? ` (${filters.length})` : ""}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={() => void query.refetch()}>
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </button>
          <ColumnPicker
            columns={CONVERSION_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visible}
            onToggle={toggleColumn}
            onChange={changeColumns}
            onReset={() => {
              setVisible(DEFAULT_CONVERSION_COLUMNS);
              saveConversionColumns(DEFAULT_CONVERSION_COLUMNS);
            }}
          />
        </div>
      </div>

      {query.error && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Conversions failed: {(query.error as Error).message}
        </p>
      )}

      <div className="mt-[11px] overflow-x-auto" data-testid="conversion-table">
        <table className="tc-table">
          <thead>
            <tr>
              {visibleColumns.map((c) => (
                <th key={c.key}>
                  <span className="inline-flex items-center gap-1">
                    {c.label}
                    <DragHandle />
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.conversionId}>
                {visibleColumns.map((c) => (
                  <td key={c.key} className={c.missing ? "text-[var(--tc-text-faint)]" : ""}>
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
        onPageSize={(n) => {
          setPageSize(n);
          setPage(0);
          setCursors([undefined]);
        }}
        from={rows.length === 0 ? 0 : page * pageSize + 1}
        to={page * pageSize + rows.length}
        hasPrev={page > 0}
        hasNext={Boolean(query.data?.nextBefore)}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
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
          onApply={applyFilters}
          onClose={() => setFiltersOpen(false)}
        />
      )}
    </section>
  );
}
