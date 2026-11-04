import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { TimeSeriesPoint } from "../lib/report";

interface Props {
  points: TimeSeriesPoint[];
  height?: number;
}

// G7b 时间序列（clicks / uniques 按时间桶汇总）。只展示后端聚合值。
export default function TimeSeriesChart({ points, height = 320 }: Props) {
  if (points.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-400 dark:border-slate-700">
        当前时间窗无数据
      </div>
    );
  }

  return (
    <div style={{ height }} className="w-full" data-testid="time-series-chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
          <XAxis
            dataKey="bucket"
            tick={{ fontSize: 11 }}
            tickFormatter={(v: string) => (v.length >= 16 ? v.slice(5, 16) : v)}
          />
          <YAxis tick={{ fontSize: 11 }} width={48} />
          <Tooltip />
          <Legend />
          <Line type="monotone" dataKey="clicks" name="Clicks" stroke="#2563eb" dot={false} strokeWidth={2} />
          <Line type="monotone" dataKey="uniques" name="Uniques" stroke="#10b981" dot={false} strokeWidth={2} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
