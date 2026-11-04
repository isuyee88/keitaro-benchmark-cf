import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";

import LazyDimensionChart from "../components/LazyDimensionChart";
import { DIM_LABEL, DIMS, RANGES, fetchDimensionReport, isDim, rangeHours, sinceFromHours } from "../lib/report";

// 当前后端只提供「维度聚合」，没有时间桶（G7b）。因此这里呈现维度趋势，
// 真实时间序列（按天/小时）待后端支持 bucket 参数后接入，页面明确标注不造假。
export default function Trends() {
  const [params, setParams] = useSearchParams();
  const dim = isDim(params.get("dim")) ? (params.get("dim") as (typeof DIMS)[number]) : "country";
  const range = params.get("range") ?? "7d";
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

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Trends</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          按维度查看点击分布。时间序列（按天/小时）需后端新增 bucket 参数（G7b），当前不伪造。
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
      </div>

      {isLoading && <p className="text-sm text-slate-500">正在加载报表…</p>}
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          报表加载失败：{error.message}
        </p>
      )}

      {!error && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold">
            {DIM_LABEL[dim]} 分布（{data.length} 行）
          </h2>
          <LazyDimensionChart rows={data} height={340} />
        </section>
      )}
    </section>
  );
}
