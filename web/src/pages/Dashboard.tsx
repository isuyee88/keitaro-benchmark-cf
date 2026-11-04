import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import LazyDimensionChart from "../components/LazyDimensionChart";
import DimensionTable from "../components/DimensionTable";
import { DIM_LABEL, RANGES, fetchDimensionReport, rangeHours, sinceFromHours } from "../lib/report";
import { fetchSummary } from "../lib/stats";

export default function Dashboard() {
  const [range, setRange] = useState("24h");
  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);

  const { data = [], error, isLoading } = useQuery({
    queryKey: ["report", "campaignId", since],
    queryFn: () => fetchDimensionReport("campaignId", since),
  });

  const { data: summary, error: summaryError } = useQuery({
    queryKey: ["summary", since],
    queryFn: () => fetchSummary(since),
  });

  const totals = useMemo(
    () => data.reduce((acc, r) => ({ clicks: acc.clicks + r.clicks, uniques: acc.uniques + r.uniques }), { clicks: 0, uniques: 0 }),
    [data]
  );
  const top = data.slice(0, 10);

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            按 Campaign 聚合的点击概览（数据源 /api/report/over，AE 加权口径）。
          </p>
        </div>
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
      </header>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[
          { label: "Clicks", value: totals.clicks },
          { label: "Uniques", value: totals.uniques },
          { label: "Conversions", value: summary?.conversions ?? 0 },
          { label: "Revenue", value: `$${(summary?.revenue ?? 0).toFixed(2)}` },
          { label: "Campaigns", value: data.length },
          { label: "Top campaign", value: top[0]?.name ?? "—", text: true },
        ].map((card) => (
          <article
            key={card.label}
            className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {card.label}
            </p>
            <p
              data-testid={`kpi-${card.label.toLowerCase().replace(/\s+/g, "-")}`}
              className={`mt-2 font-semibold tabular-nums ${card.text ? "truncate text-base" : "text-2xl"}`}
            >
              {typeof card.value === "number" ? card.value.toLocaleString() : card.value}
            </p>
          </article>
        ))}
      </div>

      {summaryError && (
        <p className="text-xs text-amber-700 dark:text-amber-400">汇总加载失败：{summaryError.message}</p>
      )}

      {isLoading && <p className="text-sm text-slate-500">正在加载报表…</p>}
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          报表加载失败：{error.message}
        </p>
      )}

      {!error && (
        <>
          <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">Top campaigns（{DIM_LABEL.campaignId}）</h2>
            <LazyDimensionChart rows={top} />
          </section>
          <DimensionTable rows={top} dimensionLabel={DIM_LABEL.campaignId} />
        </>
      )}
    </section>
  );
}
