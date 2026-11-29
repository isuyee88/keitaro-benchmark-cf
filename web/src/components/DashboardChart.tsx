import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { Bucket, TimeSeriesPoint } from "../lib/report";
import { fillChartBuckets } from "../lib/chart-series";
import { bucketLabel } from "../lib/report";
import { CHART_CHROME, CHART_SERIES, useChartTheme } from "../lib/chart-palette";
import { finiteChartValue, formatChartTooltipValue } from "../lib/chart-tooltip";
import { useDisplayCurrency } from "../lib/display-currency";
import { isReportMetricAvailable } from "../../../shared/report-capabilities";
import { useDisplayTimezone } from "../lib/display-timezone";

const SERIES = [
  { key: "clicks", label: "Clicks" },
  { key: "uniques", label: "UC (campaign)" },
  { key: "conversions", label: "Conv." },
  { key: "cost", label: "Cost" },
  { key: "revenue", label: "Revenue (confirmed)" },
  { key: "profit", label: "Profit/Loss (confirmed)" },
  { key: "roi", label: "ROI (confirmed)" },
] as const;

/**
 * 7 序列双轴图。参考左轴 0–1「Volume or %」，但 7 个指标量纲不同：
 * 每条序列按窗口内最大绝对值归一（保留负值）（全 0 保持 0），右轴画每个桶的 CR（-1..1，与参考轴一致）。
 * 归一化只是为了同图可读，提示框通过独立元数据展示原始业务值。
 * #51 对比序列：comparePoints 同 key 叠加为虚线（"prev" 前缀），图例标注 Comparison；
 * 对比窗口按自身最大值独立归一（两窗口量级差异不吞曲线），虚线次色取调色板下一位。
 */
export default function DashboardChart({
  points,
  bucket,
  height = 220,
  comparePoints,
  conversionsAvailable = true,
  sinceIso,
  untilIso,
  compareSinceIso,
  compareUntilIso,
  seriesLabels,
}: {
  points: TimeSeriesPoint[];
  bucket: Bucket;
  height?: number;
  /** #51 对比区间的时序（compare=off 时为 undefined，不画虚线）。 */
  comparePoints?: TimeSeriesPoint[];
  conversionsAvailable?: boolean;
  sinceIso?: string;
  untilIso?: string;
  compareSinceIso?: string;
  compareUntilIso?: string;
  /** 图例口径覆盖（#498）：Trends 传 all 口径与表头一致；Dashboard 不传保持 confirmed 默认。 */
  seriesLabels?: Partial<Record<(typeof SERIES)[number]["key"], string>>;
}) {
  useDisplayCurrency();
  useDisplayTimezone();
  const theme = useChartTheme();
  const palette = CHART_SERIES[theme];
  const chrome = CHART_CHROME[theme];
  // 取色依赖 SERIES.indexOf 原始引用（#498：#59 基线语义），克隆会破坏索引 → 此处用 filter 保留原引用，
  // label 覆盖单独经 seriesLabel() 作用于图例/tooltip/对比序列。
  const series = SERIES.filter((s) => isReportMetricAvailable(s.key, conversionsAvailable));
  const seriesLabel = (s: (typeof SERIES)[number]): string => seriesLabels?.[s.key] ?? s.label;
  const filled = fillChartBuckets(points, bucket, sinceIso, untilIso);
  const comparison = comparePoints ? fillChartBuckets(comparePoints, bucket, compareSinceIso, compareUntilIso) : [];
  const max = Object.fromEntries(
    series.map((s) => [s.key, filled.reduce((max, p) => Math.max(max, Math.abs(finiteChartValue(p[s.key]) ?? 0)), 0)]),
  ) as Record<(typeof SERIES)[number]["key"], number>;
  const compareMax = Object.fromEntries(
    series.map((s) => [
      s.key,
      comparison.reduce((max, p) => Math.max(max, Math.abs(finiteChartValue(p[s.key]) ?? 0)), 0),
    ]),
  ) as Record<(typeof SERIES)[number]["key"], number>;

  const hasCompare = !!comparePoints;
  // 归一化后是否出现负值（profit 等）——决定左轴是否需要负半轴。
  const hasNegative = series.some((s) => filled.some((p) => (finiteChartValue(p[s.key]) ?? 0) < 0));
  // Fill windows before matching relative bucket positions; retain only available metrics.
  const data = filled.map((p, index) => {
    const cp = comparison[index];
    const values: Readonly<Record<string, number | null>> = Object.fromEntries(
      series.map((s) => [s.key, finiteChartValue(p[s.key])]),
    );
    const previous: Readonly<Record<string, number | null>> = cp
      ? Object.fromEntries(series.map((s) => [`prev_${s.key}`, finiteChartValue(cp[s.key])]))
      : {};
    const clicks = finiteChartValue(p.clicks);
    const conversions = finiteChartValue(p.conversions);
    const cr = clicks === null || conversions === null ? null : clicks > 0 ? finiteChartValue(conversions / clicks) : 0;
    return {
      bucket: bucketLabel(p.bucket, bucket),
      tooltipValues: { ...values, ...previous, ...(conversionsAvailable ? { cr } : {}) },
      ...Object.fromEntries(series.map((s) => [s.key, max[s.key] > 0 ? (values[s.key] ?? 0) / max[s.key] : 0])),
      ...(cp
        ? Object.fromEntries(
            series.map((s) => [
              `prev_${s.key}`,
              compareMax[s.key] > 0 ? (previous[`prev_${s.key}`] ?? 0) / compareMax[s.key] : 0,
            ]),
          )
        : {}),
      ...(conversionsAvailable ? { cr: cr ?? 0 } : {}),
    };
  });

  return (
    <div style={{ height }} className="tc-dashboard-chart w-full" data-testid="dashboard-chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={chrome.grid} vertical={false} />
          <XAxis
            dataKey="bucket"
            tick={{ fontSize: 11, fill: chrome.tick }}
            tickLine={false}
            axisLine={{ stroke: chrome.axisLine }}
            interval="preserveStartEnd"
          />
          <YAxis
            yAxisId="left"
            /* #463：序列按 value/max 归一化。计数类非负 → 轴从 0 起，不浪费一半画布；
               profit 等可为负的序列才需要 [-1,1]。按实际数据自适应，不写死。 */
            domain={hasNegative ? [-1, 1] : [0, 1]}
            ticks={hasNegative ? [-1, -0.5, 0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]}
            tick={{ fontSize: 10, fill: chrome.tick }}
            width={44}
            label={{ value: "Volume or %", angle: -90, position: "insideLeft", fontSize: 11, fill: chrome.tick }}
          />
          {conversionsAvailable && (
            <YAxis
              yAxisId="right"
              orientation="right"
              domain={[-1, 1]}
              tick={{ fontSize: 10, fill: chrome.tick }}
              width={32}
              label={{ value: "CR", angle: -90, position: "insideRight", fontSize: 11, fill: chrome.tick }}
            />
          )}
          <Tooltip
            formatter={(_value, _name, item) => formatChartTooltipValue(item.dataKey, item.payload?.tooltipValues)}
            wrapperStyle={{ zIndex: 30 }}
          />
          <Legend verticalAlign="bottom" iconType="square" wrapperStyle={{ fontSize: 13 }} itemSorter={null} />
          {series.map((s) => (
            <Line
              key={s.key}
              yAxisId="left"
              type="monotone"
              dataKey={s.key}
              name={seriesLabel(s)}
              stroke={palette[SERIES.indexOf(s)]}
              dot={false}
              strokeWidth={2}
              isAnimationActive={false}
            />
          ))}
          {hasCompare &&
            series.map((s) => (
              <Line
                key={`prev_${s.key}`}
                yAxisId="left"
                type="monotone"
                dataKey={`prev_${s.key}`}
                name={`Comparison · ${seriesLabel(s)}`}
                stroke={palette[SERIES.indexOf(s)]}
                strokeDasharray="4 4"
                strokeOpacity={0.65}
                dot={false}
                strokeWidth={1.5}
                isAnimationActive={false}
              />
            ))}
          {conversionsAvailable && (
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="cr"
              name="CR"
              stroke={chrome.tick}
              strokeOpacity={0}
              dot={false}
              legendType="none"
              isAnimationActive={false}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
