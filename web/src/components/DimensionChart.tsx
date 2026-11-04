import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { DimensionRow } from "../lib/report";

interface Props {
  rows: DimensionRow[];
  height?: number;
  maxBars?: number;
}

// 维度分布柱状图（clicks / uniques）。只做展示，不在前端重算加权口径。
export default function DimensionChart({ rows, height = 300, maxBars = 15 }: Props) {
  const data = rows.slice(0, maxBars);
  if (data.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-400 dark:border-slate-700">
        当前时间窗无数据
      </div>
    );
  }

  return (
    <div style={{ height }} className="w-full" data-testid="dimension-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
          <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} angle={-20} textAnchor="end" height={60} />
          <YAxis tick={{ fontSize: 11 }} width={48} />
          <Tooltip />
          <Legend />
          <Bar dataKey="clicks" name="Clicks" fill="#2563eb" radius={[3, 3, 0, 0]} />
          <Bar dataKey="uniques" name="Uniques" fill="#10b981" radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
