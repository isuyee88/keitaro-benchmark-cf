import { lazy, Suspense } from "react";

import type { DimensionRow } from "../lib/report";

// Recharts 体积大（~600 kB raw）：用 React.lazy 拆独立 chunk，避免拖慢壳与首屏。
const DimensionChart = lazy(() => import("./DimensionChart"));

interface Props {
  rows: DimensionRow[];
  height?: number;
  maxBars?: number;
}

export default function LazyDimensionChart(props: Props) {
  return (
    <Suspense
      fallback={
        <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-400 dark:border-slate-700">
          图表加载中…
        </div>
      }
    >
      <DimensionChart {...props} />
    </Suspense>
  );
}
