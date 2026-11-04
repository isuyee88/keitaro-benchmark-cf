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

import type { Bucket, TimeSeriesPoint } from "../lib/report";
import { bucketLabel } from "../lib/report";

const SERIES = [
  { key: "clicks", label: "Clicks", color: "#417DDC" },
  { key: "uniques", label: "UC (campaign)", color: "#8B53E5" },
  { key: "conversions", label: "Conv.", color: "#E24B71" },
  { key: "cost", label: "Cost", color: "#E5BE00" },
  { key: "revenue", label: "Revenue (confirmed)", color: "#DE6100" },
  { key: "profit", label: "Profit/Loss (confirmed)", color: "#0EB0A8" },
  { key: "roi", label: "ROI (confirmed)", color: "#22A4D4" },
] as const;

/**
 * 7 序列双轴图。参考左轴 0–1「Volume or %」，但 7 个指标量纲不同：
 * 每条序列按窗口内自身最大值归一（全 0 保持 0），右轴画每个桶的 CR（-1..1，与参考轴一致）。
 * 归一化只是为了同图可读，原始值仍在 KPI 与表格中展示。
 */
export default function DashboardChart({
  points,
  bucket,
  height = 220,
}: {
  points: TimeSeriesPoint[];
  bucket: Bucket;
  height?: number;
}) {
  const max = Object.fromEntries(
    SERIES.map((s) => [s.key, Math.max(0, ...points.map((p) => Number(p[s.key]) || 0))])
  ) as Record<(typeof SERIES)[number]["key"], number>;

  const data = points.map((p) => {
    const row: Record<string, string | number> = {
      bucket: bucketLabel(p.bucket, bucket),
      cr: p.clicks > 0 ? p.conversions / p.clicks : 0,
    };
    for (const s of SERIES) {
      const m = max[s.key];
      row[s.key] = m > 0 ? (Number(p[s.key]) || 0) / m : 0;
    }
    return row;
  });

  return (
    <div style={{ height }} className="w-full" data-testid="dashboard-chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#EEEEEE" vertical={false} />
          <XAxis
            dataKey="bucket"
            tick={{ fontSize: 11, fill: "#6D7174" }}
            tickLine={false}
            axisLine={{ stroke: "#E0E0E0" }}
            interval="preserveStartEnd"
          />
          <YAxis
            yAxisId="left"
            domain={[0, 1]}
            ticks={[0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]}
            tick={{ fontSize: 10, fill: "#6D7174" }}
            width={44}
            label={{ value: "Volume or %", angle: -90, position: "insideLeft", fontSize: 11, fill: "#6D7174" }}
          />
          <YAxis
            yAxisId="right"
            orientation="right"
            domain={[-1, 1]}
            tick={{ fontSize: 10, fill: "#6D7174" }}
            width={32}
            label={{ value: "CR", angle: -90, position: "insideRight", fontSize: 11, fill: "#6D7174" }}
          />
          <Tooltip />
          <Legend verticalAlign="bottom" iconType="square" wrapperStyle={{ fontSize: 13 }} itemSorter={null} />
          {SERIES.map((s) => (
            <Line
              key={s.key}
              yAxisId="left"
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={s.color}
              dot={false}
              strokeWidth={2}
              isAnimationActive={false}
            />
          ))}
          <Line
            yAxisId="right"
            type="monotone"
            dataKey="cr"
            name="CR"
            stroke="transparent"
            dot={false}
            legendType="none"
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
