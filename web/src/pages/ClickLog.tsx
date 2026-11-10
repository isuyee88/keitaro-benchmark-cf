import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ColumnPicker from "../components/ColumnPicker";
import DimensionValue from "../components/DimensionValue";
import { dimensionKindForColumn } from "../lib/dimension-visuals";
import DateRange, { rangeSinceIso, rangeUntilIso, type DateRangeValue } from "../components/DateRange";
import DragHandle from "../components/DragHandle";
import Modal from "../components/Modal";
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
  type ClickColumn,
  type ClickColumnKey,
  type ClickCursor,
  type ClickRow,
} from "../lib/clicks";
import { RANGES, presetRange } from "../lib/report";

interface Filters {
  range: string;
  campaignId: string;
  offerId: string;
  country: string;
  subId: string;
}

const EMPTY_FILTERS: Filters = { range: "24h", campaignId: "", offerId: "", country: "", subId: "" };

export default function ClickLog() {
  useDisplayCurrency();
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ClickColumnKey[]>(() => loadVisibleColumns());
  const [sort, setSort] = useState<{ key: ClickColumnKey; dir: "asc" | "desc" } | null>(null);
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<Array<ClickCursor | undefined>>([undefined]);
  // #35：排序模式的窗口上界，会话（挂载/Apply 筛选）开始时快照一次，
  // 翻页期间新数据插入不会再造成 OFFSET 漂移；cursor 模式不传（游标天然抗前插）。
  const [until, setUntil] = useState(() => new Date().toISOString());

  // #53：Filters 弹窗内 Date range 走统一 DateRange 组件（draft 弹窗态 / filters 应用态分离）。
  const [draftDateRange, setDraftDateRange] = useState<DateRangeValue>({ kind: "preset", key: presetRange("24h")! });
  const [dateRange, setDateRange] = useState<DateRangeValue>({
    kind: "preset",
    key: presetRange(filters.range) ?? "24h",
  });
  const [draftDateOpen, setDraftDateOpen] = useState(false);

  const since = useMemo(() => rangeSinceIso(dateRange), [dateRange]);
  const rangeUntil = useMemo(() => rangeUntilIso(dateRange), [dateRange]);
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
        campaignId: filters.campaignId || undefined,
        offerId: filters.offerId || undefined,
        country: filters.country || undefined,
        subId: filters.subId || undefined,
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
    downloadCsvAndRecord(`clicks-log-${filters.range}.csv`, clicksToCsv(rows, visibleColumns));
  };

  const applyFilters = () => {
    setFilters({ ...draft });
    setDateRange(draftDateRange);
    setPage(0);
    setCursors([undefined]);
    setUntil(new Date().toISOString());
    setFiltersOpen(false);
  };
  const resetFilters = () => {
    setDraft(EMPTY_FILTERS);
    setDraftDateRange({ kind: "preset", key: presetRange("24h")! });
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
          Filters
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={() => void query.refetch()}>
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
        exportDisabled={rows.length === 0}
      />

      {filtersOpen && (
        <Modal title="Filters" onClose={() => setFiltersOpen(false)}>
          <div className="grid grid-cols-2 gap-4">
            {(
              [
                ["range", "Date range"],
                ["campaignId", "Campaign ID"],
                ["offerId", "Offer ID"],
                ["country", "Country"],
                ["subId", "Sub ID"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="block text-sm">
                <span className="text-[var(--tc-muted)]">{label}</span>
                {key === "range" ? (
                  // #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 e2e 锚点。
                  <div className="relative mt-1">
                    <button
                      type="button"
                      aria-label={label}
                      className="tc-select flex h-[36px] w-full items-center justify-between px-3 text-left"
                      aria-expanded={draftDateOpen}
                      onClick={() => setDraftDateOpen((v) => !v)}
                    >
                      <span className="truncate">
                        {draftDateRange.kind === "custom"
                          ? `${draftDateRange.range.sinceIso.slice(0, 10)} → ${draftDateRange.range.untilIso.slice(0, 10)}`
                          : (RANGES.find((r) => r.key === draftDateRange.key)?.label ?? "Today")}
                      </span>
                      <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
                    </button>
                    {draftDateOpen && (
                      <DateRange
                        ariaLabel={label}
                        value={draftDateRange}
                        onChange={(v) => setDraftDateRange(v)}
                        onClose={() => setDraftDateOpen(false)}
                      />
                    )}
                  </div>
                ) : (
                  <input
                    aria-label={label}
                    className="tc-input mt-1 w-full"
                    value={draft[key]}
                    onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                  />
                )}
              </label>
            ))}
          </div>
          <p className="mt-3 text-xs text-[var(--tc-muted)]">
            IP / State / City / Connection / Device model 未采集，列设置中显示 —（F7）。
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" className="tc-btn" onClick={resetFilters}>
              Reset filters
            </button>
            <button type="button" className="tc-btn" onClick={() => setFiltersOpen(false)}>
              Cancel
            </button>
            <button type="button" className="tc-btn tc-btn-primary" onClick={applyFilters}>
              Apply
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
