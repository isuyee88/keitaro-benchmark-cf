import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";

import LazyDimensionChart from "../components/LazyDimensionChart";
import DimensionTable from "../components/DimensionTable";
import {
  DIM_LABEL,
  DIMS,
  RANGES,
  fetchDimensionReport,
  isDim,
  rangeHours,
  sinceFromHours,
} from "../lib/report";

function toCsv(rows: Array<{ name: string; clicks: number; uniques: number }>): string {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return ["name,clicks,uniques", ...rows.map((r) => [esc(r.name), r.clicks, r.uniques].join(","))].join("\n");
}

export default function CreateReport() {
  const [params, setParams] = useSearchParams();
  const dim = isDim(params.get("dim")) ? (params.get("dim") as (typeof DIMS)[number]) : "offerId";
  const range = params.get("range") ?? "24h";
  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);

  const { data = [], error, isLoading } = useQuery({
    queryKey: ["report", dim, since],
    queryFn: () => fetchDimensionReport(dim, since),
  });

  const update = (key: "dim" | "range", value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next, { replace: true });
  };

  const download = () => {
    const blob = new Blob([toCsv(data)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `report-${dim}-${range}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Create report</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          维度 × 时间窗聚合；筛选状态写入 URL，可分享/刷新保持。
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500 dark:text-slate-400">维度</span>
          <select
            aria-label="维度"
            className="rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
            value={dim}
            onChange={(e) => update("dim", e.target.value)}
          >
            {DIMS.map((d) => (
              <option key={d} value={d}>
                {DIM_LABEL[d]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500 dark:text-slate-400">时间范围</span>
          <select
            aria-label="时间范围"
            className="rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
            value={range}
            onChange={(e) => update("range", e.target.value)}
          >
            {RANGES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={download}
          disabled={data.length === 0}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          导出 CSV
        </button>
      </div>

      {isLoading && <p className="text-sm text-slate-500">正在加载报表…</p>}
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          报表加载失败：{error.message}
        </p>
      )}

      {!error && (
        <>
          <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              {DIM_LABEL[dim]} 分布（{data.length} 行）
            </h2>
            <LazyDimensionChart rows={data} />
          </section>
          <DimensionTable rows={data} dimensionLabel={DIM_LABEL[dim]} />
        </>
      )}
    </section>
  );
}
