import { lazy, Suspense } from "react";

import type { TimeSeriesPoint } from "../lib/report";

// 与 LazyDimensionChart 同理：Recharts 拆独立 chunk，不拖慢首屏。
const TimeSeriesChart = lazy(() => import("./TimeSeriesChart"));

interface Props {
  points: TimeSeriesPoint[];
  height?: number;
}

export default function LazyTimeSeriesChart(props: Props) {
  return (
    <Suspense
      fallback={
        <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-400 dark:border-slate-700">
          图表加载中…
        </div>
      }
    >
      <TimeSeriesChart {...props} />
    </Suspense>
  );
}
