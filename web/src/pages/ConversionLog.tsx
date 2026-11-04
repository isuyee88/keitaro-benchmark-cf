import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import {
  ALL_CONVERSION_COLUMN_KEYS,
  CONVERSION_COLUMNS,
  conversionsToCsv,
  fetchConversions,
  loadConversionColumns,
  saveConversionColumns,
  type ConversionColumnKey,
  type ConversionCursor,
  type ConversionRow,
} from "../lib/conversions";
import { RANGES, rangeHours, sinceFromHours } from "../lib/report";

interface Filters {
  campaignId: string;
  offerId: string;
  conversionId: string;
  status: string;
}

const EMPTY_FILTERS: Filters = { campaignId: "", offerId: "", conversionId: "", status: "" };
const DEFAULT_LIMIT = 50;

export default function ConversionLog() {
  const [range, setRange] = useState("7d");
  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [visible, setVisible] = useState<ConversionColumnKey[]>(() => loadConversionColumns());

  const query = useInfiniteQuery({
    queryKey: ["conversions", since, filters],
    queryFn: ({ pageParam }) =>
      fetchConversions({
        sinceIso: since,
        cursor: pageParam,
        campaignId: filters.campaignId || undefined,
        offerId: filters.offerId || undefined,
        conversionId: filters.conversionId || undefined,
        status: filters.status || undefined,
        limit: DEFAULT_LIMIT,
      }),
    initialPageParam: undefined as ConversionCursor | undefined,
    getNextPageParam: (last) =>
      last.nextBefore ? { before: last.nextBefore, beforeId: last.nextBeforeId ?? undefined } : undefined,
  });

  // 按 conversionId 去重；翻页边界并发写入时也不会重复展示。
  const rows = useMemo(() => {
    const map = new Map<string, ConversionRow>();
    for (const page of query.data?.pages ?? []) for (const r of page.rows) map.set(r.conversionId, r);
    return [...map.values()];
  }, [query.data]);

  const visibleColumns = useMemo(
    () => CONVERSION_COLUMNS.filter((c) => visible.includes(c.key)),
    [visible]
  );

  const toggleColumn = (key: ConversionColumnKey) => {
    const next = visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key];
    const ordered = ALL_CONVERSION_COLUMN_KEYS.filter((k) => next.includes(k));
    const finalCols: ConversionColumnKey[] = ordered.length > 0 ? ordered : ["createdAt"];
    setVisible(finalCols);
    saveConversionColumns(finalCols);
  };

  const exportCsv = () => {
    const csv = conversionsToCsv(rows, visibleColumns);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `conversions-${range}.csv`;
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
        <h1 className="text-2xl font-semibold tracking-tight">Conversion log</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          转化明细（D1 conversions，postback 幂等写入）。归因列来自 conversion_attribution，重复回传会重建。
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
            ["conversionId", "Conversion ID 筛选"],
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
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500 dark:text-slate-400">状态筛选</span>
          <select
            aria-label="状态筛选"
            className="rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
            value={draft.status}
            onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
          >
            <option value="">全部</option>
            <option value="approved">通过</option>
            <option value="rejected">拒绝</option>
          </select>
        </label>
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
          disabled={rows.length === 0}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          导出 CSV
        </button>
      </div>

      <details className="rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
        <summary className="cursor-pointer font-medium">
          显示列（{visible.length}/{CONVERSION_COLUMNS.length}）
        </summary>
        <div className="mt-2 flex flex-wrap gap-3">
          {CONVERSION_COLUMNS.map((c) => (
            <label key={c.key} className="flex items-center gap-1.5">
              <input type="checkbox" checked={visible.includes(c.key)} onChange={() => toggleColumn(c.key)} />
              {c.label}
            </label>
          ))}
        </div>
      </details>

      {query.isLoading && <p className="text-sm text-slate-500">正在加载转化明细…</p>}
      {query.error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          转化明细加载失败：{(query.error as Error).message}
        </p>
      )}

      {!query.error && (
        <section className="space-y-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">已加载 {rows.length} 条</p>
          {!query.isLoading && rows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700">
              该时间范围内暂无转化。
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table
                data-testid="conversion-table"
                className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800"
              >
                <thead className="bg-slate-50 dark:bg-slate-900">
                  <tr>
                    {visibleColumns.map((c) => (
                      <th key={c.key} scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map((r) => (
                    <tr key={r.conversionId} className="hover:bg-slate-50 dark:hover:bg-slate-900/60">
                      {visibleColumns.map((c) => (
                        <td key={c.key} className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                          {c.value(r)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {query.hasNextPage && (
            <button
              type="button"
              onClick={() => query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {query.isFetchingNextPage ? "加载中…" : "加载更多"}
            </button>
          )}
          {!query.hasNextPage && rows.length > 0 && (
            <button type="button" disabled className="rounded-md border border-slate-300 px-3 py-1.5 text-sm opacity-50 dark:border-slate-700">
              没有更多
            </button>
          )}
        </section>
      )}
    </section>
  );
}
