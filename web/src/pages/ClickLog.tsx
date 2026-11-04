import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import {
  ALL_COLUMN_KEYS,
  CLICK_COLUMNS,
  clicksToCsv,
  fetchClicks,
  loadVisibleColumns,
  saveVisibleColumns,
  type ClickColumnKey,
  type ClickCursor,
  type ClickRow,
} from "../lib/clicks";
import { RANGES, rangeHours, sinceFromHours } from "../lib/report";

interface Filters {
  campaignId: string;
  offerId: string;
  country: string;
}

const EMPTY_FILTERS: Filters = { campaignId: "", offerId: "", country: "" };
const DEFAULT_LIMIT = 50;

export default function ClickLog() {
  const [range, setRange] = useState("24h");
  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [visible, setVisible] = useState<ClickColumnKey[]>(() => loadVisibleColumns());
  const [sort, setSort] = useState<{ key: ClickColumnKey; dir: "asc" | "desc" } | null>(null);

  const query = useInfiniteQuery({
    queryKey: ["clicks", since, filters],
    queryFn: ({ pageParam }) =>
      fetchClicks({
        sinceIso: since,
        cursor: pageParam,
        campaignId: filters.campaignId || undefined,
        offerId: filters.offerId || undefined,
        country: filters.country || undefined,
        limit: DEFAULT_LIMIT,
      }),
    initialPageParam: undefined as ClickCursor | undefined,
    getNextPageParam: (last) =>
      last.nextBefore ? { before: last.nextBefore, beforeId: last.nextBeforeId ?? undefined } : undefined,
  });

  // 游标分页按 clickId 去重：并发写入导致的 timestamp 并列也不会重复展示。
  const rows = useMemo(() => {
    const map = new Map<string, ClickRow>();
    for (const page of query.data?.pages ?? []) for (const r of page.rows) map.set(r.clickId, r);
    return [...map.values()];
  }, [query.data]);

  const visibleColumns = useMemo(
    () => CLICK_COLUMNS.filter((c) => visible.includes(c.key)),
    [visible]
  );

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const col = CLICK_COLUMNS.find((c) => c.key === sort.key);
    if (!col) return rows;
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = col.value(a);
      const bv = col.value(b);
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * sign;
      return String(av).localeCompare(String(bv)) * sign;
    });
  }, [rows, sort]);

  const toggleColumn = (key: ClickColumnKey) => {
    const next = visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key];
    // 保持表头顺序稳定；至少留一列，避免空表
    const ordered = ALL_COLUMN_KEYS.filter((k) => next.includes(k));
    const finalCols: ClickColumnKey[] = ordered.length > 0 ? ordered : ["ts"];
    setVisible(finalCols);
    saveVisibleColumns(finalCols);
  };

  const toggleSort = (key: ClickColumnKey) => {
    setSort((cur) => (cur?.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const exportCsv = () => {
    const csv = clicksToCsv(sortedRows, visibleColumns);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `clicks-${range}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const applyFilters = () => setFilters({ ...draft });
  const resetFilters = () => {
    setDraft(EMPTY_FILTERS);
    setFilters(EMPTY_FILTERS);
  };

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Click log</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          点击明细（AE 白名单字段，游标分页）。当前为公开只读端点，JWT 鉴权在 FE4 同批挂载。
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500 dark:text-slate-400">时间范围</span>
          <select
            aria-label="时间范围"
            className="rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            {RANGES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {(
          [
            ["campaignId", "Campaign 筛选"],
            ["offerId", "Offer 筛选"],
            ["country", "国家 筛选"],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-sm">
            <span className="text-slate-500 dark:text-slate-400">{label}</span>
            <input
              aria-label={label}
              className="w-36 rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
              value={draft[key]}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
            />
          </label>
        ))}
        <button
          type="button"
          onClick={applyFilters}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
        >
          应用筛选
        </button>
        <button
          type="button"
          onClick={resetFilters}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          重置
        </button>
        <button
          type="button"
          onClick={exportCsv}
          disabled={sortedRows.length === 0}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          导出 CSV
        </button>
      </div>

      <details className="rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
        <summary className="cursor-pointer font-medium">显示列（{visible.length}/{CLICK_COLUMNS.length}）</summary>
        <div className="mt-2 flex flex-wrap gap-3">
          {CLICK_COLUMNS.map((c) => (
            <label key={c.key} className="flex items-center gap-1.5">
              <input type="checkbox" checked={visible.includes(c.key)} onChange={() => toggleColumn(c.key)} />
              {c.label}
            </label>
          ))}
        </div>
      </details>

      {query.isLoading && <p className="text-sm text-slate-500">正在加载点击明细…</p>}
      {query.error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          点击明细加载失败：{(query.error as Error).message}
        </p>
      )}

      {!query.error && (
        <section className="space-y-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">已加载 {sortedRows.length} 条</p>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table data-testid="click-table" className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  {visibleColumns.map((c) => (
                    <th key={c.key} scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">
                      <button
                        type="button"
                        aria-label={`按 ${c.label} 排序`}
                        className="hover:underline"
                        onClick={() => toggleSort(c.key)}
                      >
                        {c.label}
                        {sort?.key === c.key ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sortedRows.map((r) => (
                  <tr key={r.clickId} className="hover:bg-slate-50 dark:hover:bg-slate-900/60">
                    {visibleColumns.map((c) => (
                      <td key={c.key} className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                        {c.value(r)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {sortedRows.length === 0 && !query.isLoading && (
              <p className="p-6 text-center text-sm text-slate-400">当前筛选无点击记录</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => query.fetchNextPage()}
            disabled={!query.hasNextPage || query.isFetchingNextPage}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            {query.isFetchingNextPage ? "加载中…" : query.hasNextPage ? "加载更多" : "没有更多"}
          </button>
        </section>
      )}
    </section>
  );
}
