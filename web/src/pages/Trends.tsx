import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";

import LazyTimeSeriesChart from "../components/LazyTimeSeriesChart";
import { BUCKETS, RANGES, fetchTimeSeriesReport, isBucket, rangeHours, sinceFromHours, type Bucket } from "../lib/report";

function defaultBucket(range: string): Bucket {
  return range === "24h" ? "hour" : "day";
}

// G7b：后端 /api/report/over?bucket=hour|day 用 toStartOfInterval 聚合，这里是真实时间序列。
export default function Trends() {
  const [params, setParams] = useSearchParams();
  const range = params.get("range") ?? "7d";
  const bucket = isBucket(params.get("bucket")) ? (params.get("bucket") as Bucket) : defaultBucket(range);
  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);

  const { data = [], error, isLoading } = useQuery({
    queryKey: ["timeseries", bucket, since],
    queryFn: () => fetchTimeSeriesReport(bucket, since),
  });

  const update = (key: "range" | "bucket", value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next, { replace: true });
  };

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Trends</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          点击/唯一访客的时间序列，后端按 toStartOfInterval 时间桶聚合（G7b）。
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-3">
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
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500 dark:text-slate-400">时间桶</span>
          <select
            aria-label="时间桶"
            className="rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
            value={bucket}
            onChange={(e) => update("bucket", e.target.value)}
          >
            {BUCKETS.map((b) => (
              <option key={b.key} value={b.key}>
                {b.label}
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
          <h2 className="mb-3 text-sm font-semibold">时间序列（{data.length} 个桶）</h2>
          <LazyTimeSeriesChart points={data} />
        </section>
      )}
    </section>
  );
}
