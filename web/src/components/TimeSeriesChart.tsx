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
import { CHART_CHROME, DIMENSION_SERIES, useChartTheme } from "../lib/chart-palette";

interface Props {
  points: TimeSeriesPoint[];
  height?: number;
}

// G7b 时间序列（clicks / uniques 按时间桶汇总）。只展示后端聚合值。
// #59：系列色/网格/刻度按解析主题取值（light=既有基线；dark 组可读）。
export default function TimeSeriesChart({ points, height = 320 }: Props) {
  const theme = useChartTheme();
  const [clicksColor, uniquesColor] = DIMENSION_SERIES[theme];
  const chrome = CHART_CHROME[theme];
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
          <CartesianGrid strokeDasharray="3 3" stroke={chrome.grid} strokeOpacity={0.25} />
          <XAxis
            dataKey="bucket"
            tick={{ fontSize: 11, fill: chrome.tick }}
            axisLine={{ stroke: chrome.axisLine }}
            tickFormatter={(v: string) => (v.length >= 16 ? v.slice(5, 16) : v)}
          />
          <YAxis tick={{ fontSize: 11, fill: chrome.tick }} axisLine={{ stroke: chrome.axisLine }} width={48} />
          <Tooltip />
          <Legend />
          <Line type="monotone" dataKey="clicks" name="Clicks" stroke={clicksColor} dot={false} strokeWidth={2} />
          <Line type="monotone" dataKey="uniques" name="Uniques" stroke={uniquesColor} dot={false} strokeWidth={2} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
