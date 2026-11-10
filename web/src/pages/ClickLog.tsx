import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ColumnPicker from "../components/ColumnPicker";
import DimensionValue from "../components/DimensionValue";
import { dimensionKindForColumn } from "../lib/dimension-visuals";
import { rangeBounds, type DateRangeValue } from "../components/DateRange";
import DragHandle from "../components/DragHandle";
import FilterDialog from "../components/FilterDialog";
import type { FilterRule } from "../../../shared/table-filters";
import Pagination from "../components/Pagination";
import { Icon } from "../components/icons";
import { downloadCsvAndRecord } from "../lib/exports";
import { useDisplayCurrency } from "../lib/display-currency";
import {
  ALL_COLUMN_KEYS,
  CLICK_COLUMNS,
  CLICK_SORTABLE_KEYS,
  DEFAULT_CLICK_COLUMNS,
  clicksToCsv,
  fetchClicks,
  loadVisibleColumns,
  saveVisibleColumns,
  type ClickColumnKey,
  type ClickCursor,
} from "../lib/clicks";

export default function ClickLog() {
  useDisplayCurrency();
  const [filters, setFilters] = useState<FilterRule[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ClickColumnKey[]>(() => loadVisibleColumns());
  const [sort, setSort] = useState<{ key: ClickColumnKey; dir: "asc" | "desc" } | null>(null);
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<Array<ClickCursor | undefined>>([undefined]);
  // #35：排序模式的窗口上界，会话（挂载/Apply 筛选）开始时快照一次，
  // 翻页期间新数据插入不会再造成 OFFSET 漂移；cursor 模式不传（游标天然抗前插）。
  const [until, setUntil] = useState(() => new Date().toISOString());

  const [dateRange, setDateRange] = useState<DateRangeValue>({ kind: "preset", key: "24h" });

  const { since, until: rangeUntil } = useMemo(() => rangeBounds(dateRange, Date.parse(until)), [dateRange, until]);
  const sortedUntil = rangeUntil && Date.parse(rangeUntil) < Date.parse(until) ? rangeUntil : until;
  const cursor = cursors[page];

  const query = useQuery({
    // #35：sort 属于请求契约的一部分——变化必须换缓存键并重置分页（游标只对旧排序有效）。
    queryKey: ["clicks", since, rangeUntil, filters, pageSize, cursor, page, sort, until],
    queryFn: () =>
      fetchClicks({
        sinceIso: since,
        // #53：窗口上界 cursor 模式同样生效（clickDetailQuery untilISO 与 before 游标可并存）；
        // 排序上界同时受选定时间窗和会话快照约束，避免排序扩大历史窗口。
        ...(sort
          ? { sort: sort.key, order: sort.dir, offset: page * pageSize, untilIso: sortedUntil }
          : rangeUntil
            ? { cursor, untilIso: rangeUntil }
            : { cursor }),
        filters,
        limit: pageSize,
      }),
    retry: false,
  });

  const rows = query.data?.rows ?? [];
  const visibleColumns = useMemo(() => CLICK_COLUMNS.filter((c) => visible.includes(c.key)), [visible]);

  const changeColumns = (next: ClickColumnKey[]) => {
    const ordered = ALL_COLUMN_KEYS.filter((k) => next.includes(k));
    const finalCols: ClickColumnKey[] = ordered.length > 0 ? ordered : ["ts"];
    setVisible(finalCols);
    saveVisibleColumns(finalCols);
  };
  const toggleColumn = (key: ClickColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);

  const toggleSort = (key: ClickColumnKey) => {
    if (!CLICK_SORTABLE_KEYS.includes(key)) return; // missing 列无值，不可排序
    setSort((cur) => (cur?.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
    setPage(0);
    setCursors([undefined]);
  };

  const exportCsv = () => {
    downloadCsvAndRecord(
      `clicks-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`,
      clicksToCsv(rows, visibleColumns),
    );
  };

  const applyFilters = (rules: FilterRule[], range?: DateRangeValue) => {
    setFilters(rules);
    if (range) setDateRange(range);
    setPage(0);
    setCursors([undefined]);
    setUntil(new Date().toISOString());
  };

  const refresh = () => {
    setPage(0);
    setCursors([undefined]);
    const nextUntil = new Date().toISOString();
    setUntil(nextUntil);
    if (page === 0 && nextUntil === until) void query.refetch();
  };

  const next = () => {
    const d = query.data;
    if (!d?.hasMore) return;
    if (sort) {
      // #35：排序模式 = OFFSET 分页，页码即偏移，无需游标。
      setPage((p) => p + 1);
      return;
    }
    if (!d.nextBefore) return;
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
      <h1 className="page-title">Clicks log</h1>

      <div className="mt-[24px] flex items-center">
        <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)} data-testid="filters">
          Filters{filters.length > 0 ? ` (${filters.length})` : ""}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={refresh}>
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </button>
          <ColumnPicker
            columns={CLICK_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visible}
            onToggle={toggleColumn}
            onChange={changeColumns}
            onReset={() => {
              setVisible(DEFAULT_CLICK_COLUMNS);
              saveVisibleColumns(DEFAULT_CLICK_COLUMNS);
            }}
          />
        </div>
      </div>

      {query.error && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Clicks failed: {(query.error as Error).message}
        </p>
      )}

      <div className="mt-[11px] overflow-x-auto" data-testid="click-table">
        <table className="tc-table">
          <thead>
            <tr>
              {visibleColumns.map((c) => {
                const sortable = CLICK_SORTABLE_KEYS.includes(c.key);
                return (
                  <th key={c.key}>
                    {sortable ? (
                      <button
                        type="button"
                        aria-label={`按 ${c.label} 排序`}
                        className="inline-flex items-center gap-1"
                        onClick={() => toggleSort(c.key)}
                      >
                        {c.label}
                        {sort?.key === c.key ? (
                          <span className="text-[9px] text-[var(--tc-muted)]" aria-hidden="true">
                            {sort.dir === "asc" ? "▲" : "▼"}
                          </span>
                        ) : (
                          <DragHandle />
                        )}
                      </button>
                    ) : (
                      // missing 列未采集、无值可排，退化为纯表头。
                      <span className="inline-flex items-center gap-1">
                        {c.label}
                        <DragHandle />
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.clickId}>
                {visibleColumns.map((c) => (
                  <td key={c.key} className={c.missing ? "text-[var(--tc-text-faint)]" : ""}>
                    {c.missing ? (
                      <span title="Not captured yet (F7)">—</span>
                    ) : dimensionKindForColumn(c.key) ? (
                      <DimensionValue kind={dimensionKindForColumn(c.key)!} value={c.value(r)} />
                    ) : (
                      String(c.value(r))
                    )}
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
                  {query.isLoading || query.isFetching ? "Loading…" : "No clicks"}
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
        hasNext={Boolean(query.data?.hasMore)}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
        onNext={next}
        onExport={exportCsv}
        exportLabel={`Export current page (${rows.length} rows)`}
        exportDisabled={rows.length === 0}
      />

      {filtersOpen && (
        <FilterDialog
          scope="clicks"
          value={filters}
          dateRange={dateRange}
          onApply={applyFilters}
          onClose={() => setFiltersOpen(false)}
        />
      )}
    </section>
  );
}
