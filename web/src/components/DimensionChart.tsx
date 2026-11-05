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
import { CHART_CHROME, DIMENSION_SERIES, useChartTheme } from "../lib/chart-palette";

interface Props {
  rows: DimensionRow[];
  height?: number;
  maxBars?: number;
}

// 维度分布柱状图（clicks / uniques）。只做展示，不在前端重算加权口径。
// #59：系列色/网格/刻度按解析主题取值（light=既有基线；dark 组可读）。
export default function DimensionChart({ rows, height = 300, maxBars = 15 }: Props) {
  const theme = useChartTheme();
  const [clicksColor, uniquesColor] = DIMENSION_SERIES[theme];
  const chrome = CHART_CHROME[theme];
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
          <CartesianGrid strokeDasharray="3 3" stroke={chrome.grid} strokeOpacity={0.25} />
          <XAxis
            dataKey="name"
            tick={{ fontSize: 11, fill: chrome.tick }}
            axisLine={{ stroke: chrome.axisLine }}
            interval={0}
            angle={-20}
            textAnchor="end"
            height={60}
          />
          <YAxis tick={{ fontSize: 11, fill: chrome.tick }} axisLine={{ stroke: chrome.axisLine }} width={48} />
          <Tooltip />
          <Legend />
          <Bar dataKey="clicks" name="Clicks" fill={clicksColor} radius={[3, 3, 0, 0]} />
          <Bar dataKey="uniques" name="Uniques" fill={uniquesColor} radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
