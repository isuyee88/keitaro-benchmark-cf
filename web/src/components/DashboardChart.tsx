import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { Bucket, TimeSeriesPoint } from "../lib/report";
import { fillChartBuckets } from "../lib/chart-series";
import { bucketLabel, fmtMetricMoney, fmtPct } from "../lib/report";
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

type SeriesKey = (typeof SERIES)[number]["key"];

/** #498 分组模式：单个指标（tooltip 口径由 baseMetric 决定）跨维度值对比。 */
function formatGroupMetricValue(metric: SeriesKey, value: unknown): string {
  const v = finiteChartValue(value);
  if (v === null) return "—";
  if (metric === "cost") return fmtMetricMoney(v, "cost");
  if (metric === "revenue") return fmtMetricMoney(v, "revenue");
  if (metric === "profit") return fmtMetricMoney(v, "profit");
  if (metric === "roi") return fmtPct(v);
  return v.toLocaleString(undefined, { maximumFractionDigits: 20 });
}

/**
 * 7 序列双轴图。参考左轴 0–1「Volume or %」，但 7 个指标量纲不同：
 * 每条序列按窗口内最大绝对值归一（保留负值）（全 0 保持 0），右轴画每个桶的 CR（-1..1，与参考轴一致）。
 * 归一化只是为了同图可读，提示框通过独立元数据展示原始业务值。
 * #51 对比序列：comparePoints 同 key 叠加为虚线（"prev" 前缀），图例标注 Comparison；
 * 对比窗口按自身最大值独立归一（两窗口量级差异不吞曲线），虚线次色取调色板下一位。
 * #498 分组模式：groupSeries（≥1 条维度值序列）+ groupMetricKey 时，按单个指标对每个维度值画一条线
 * （每条按自身最大绝对值归一，取色循环主色板），图例/提示框显示维度值名称与其原始业务值。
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
  groupSeries,
  groupMetricKey,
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
  /** #498 维度分组对比：每条 = 一个维度值的时间序列（name 为图例/提示框显示名）。 */
  groupSeries?: Array<{ id: string; name: string; points: TimeSeriesPoint[] }>;
  /** #498 分组模式下要对比的单个指标（必须是 SERIES 键）。 */
  groupMetricKey?: SeriesKey;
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

  // —— #498 分组模式：单指标 × 维度值序列 ——
  const groupMode = groupSeries !== undefined && groupMetricKey !== undefined;
  const groupFilled = groupMode
    ? groupSeries!.map((g) => ({ ...g, filled: fillChartBuckets(g.points, bucket, sinceIso, untilIso) }))
    : [];
  const groupMax = Object.fromEntries(
    groupFilled.map((g) => [
      g.id,
      g.filled.reduce((m, p) => Math.max(m, Math.abs(finiteChartValue(p[groupMetricKey!]) ?? 0)), 0),
    ]),
  );
  const groupNegative = groupFilled.some((g) => g.filled.some((p) => (finiteChartValue(p[groupMetricKey!]) ?? 0) < 0));
  const groupData =
    groupFilled.length === 0
      ? []
      : Array.from({ length: groupFilled.reduce((n, g) => Math.max(n, g.filled.length), 0) }, (_, index) => {
          const bucketRow: string = groupFilled[0].filled[index]?.bucket ?? "";
          const tooltipValues: Record<string, number> = {};
          const normalized: Record<string, number> = {};
          for (const g of groupFilled) {
            const point = g.filled[index];
            if (!point) continue;
            const value = finiteChartValue(point[groupMetricKey!]);
            if (value !== null) tooltipValues[g.id] = value;
            normalized[g.id] = groupMax[g.id] > 0 ? (value ?? 0) / groupMax[g.id] : 0;
          }
          return { bucket: bucketLabel(bucketRow, bucket), tooltipValues, ...normalized };
        });

  const hasCompare = !!comparePoints;
  // 归一化后是否出现负值（profit 等）——决定左轴是否需要负半轴。
  const hasNegative = groupMode
    ? groupNegative
    : series.some((s) => filled.some((p) => (finiteChartValue(p[s.key]) ?? 0) < 0));
  type ChartRow = { bucket: string; tooltipValues: Record<string, number | null | undefined> } & {
    [key: string]: unknown;
  };
  const data: ChartRow[] = groupMode
    ? groupData
    : filled.map((p, index) => {
        const cp = comparison[index];
        const values: Readonly<Record<string, number | null>> = Object.fromEntries(
          series.map((s) => [s.key, finiteChartValue(p[s.key])]),
        );
        const previous: Readonly<Record<string, number | null>> = cp
          ? Object.fromEntries(series.map((s) => [`prev_${s.key}`, finiteChartValue(cp[s.key])]))
          : {};
        const clicks = finiteChartValue(p.clicks);
        const conversions = finiteChartValue(p.conversions);
        const cr =
          clicks === null || conversions === null ? null : clicks > 0 ? finiteChartValue(conversions / clicks) : 0;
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
          {!groupMode && conversionsAvailable && (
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
            formatter={(_value, _name, item) =>
              groupMode && groupMetricKey
                ? formatGroupMetricValue(groupMetricKey, item.payload?.tooltipValues?.[item.dataKey as string])
                : formatChartTooltipValue(item.dataKey, item.payload?.tooltipValues)
            }
            wrapperStyle={{ zIndex: 30 }}
          />
          <Legend verticalAlign="bottom" iconType="square" wrapperStyle={{ fontSize: 13 }} itemSorter={null} />
          {!groupMode &&
            series.map((s) => (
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
          {!groupMode &&
            hasCompare &&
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
          {groupMode &&
            groupFilled.map((g, index) => (
              <Line
                key={g.id}
                yAxisId="left"
                type="monotone"
                dataKey={g.id}
                name={g.name}
                stroke={palette[index % palette.length]}
                dot={false}
                strokeWidth={2}
                isAnimationActive={false}
              />
            ))}
          {!groupMode && conversionsAvailable && (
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
