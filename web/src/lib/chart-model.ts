import type { Bucket, TimeSeriesPoint } from "./report";
import { formatNumber } from "./display-format";
import { bucketLabel, fmtMetricMoney, fmtPct } from "./report";
import { fillChartBuckets } from "./chart-series";
import { CHART_CHROME, CHART_SERIES } from "./chart-palette";
import { finiteChartValue, formatChartTooltipValue } from "./chart-tooltip";
import type { ResolvedTheme } from "./theme";
import { isReportMetricAvailable } from "../../../shared/report-capabilities";

export const DEFAULT_MAX_CHART_POINTS = 280;

export const CHART_SERIES_DEFS = [
  { key: "clicks", label: "Clicks" },
  { key: "uniques", label: "UC (campaign)" },
  { key: "conversions", label: "Conv." },
  { key: "cost", label: "Cost" },
  { key: "revenue", label: "Revenue (confirmed)" },
  { key: "profit", label: "Profit/Loss (confirmed)" },
  { key: "roi", label: "ROI (confirmed)" },
] as const;

export const WEB_PERF_SERIES_DEFS = [
  { key: "ttbAvg", label: "TTB Avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
  { key: "rumSamples", label: "RUM samples" },
] as const;

export type SeriesKey = (typeof CHART_SERIES_DEFS)[number]["key"];
export type WebPerfSeriesKey = (typeof WEB_PERF_SERIES_DEFS)[number]["key"];
export type ChartSeriesKey = SeriesKey | WebPerfSeriesKey;

const ALL_SERIES_DEFS: ReadonlyArray<{ key: ChartSeriesKey; label: string }> = [
  ...CHART_SERIES_DEFS,
  ...WEB_PERF_SERIES_DEFS,
];

export interface GroupSeriesInput {
  id: string;
  name: string;
  points: TimeSeriesPoint[];
}

export interface DashboardChartModelInput {
  points: TimeSeriesPoint[];
  bucket: Bucket;
  theme: ResolvedTheme;
  comparePoints?: TimeSeriesPoint[];
  conversionsAvailable?: boolean;
  sinceIso?: string;
  untilIso?: string;
  compareSinceIso?: string;
  compareUntilIso?: string;
  seriesLabels?: Partial<Record<ChartSeriesKey, string>>;
  groupSeries?: GroupSeriesInput[];
  groupMetricKey?: ChartSeriesKey;
  selectedMetric?: ChartSeriesKey | "all";
  maxPoints?: number;
}

export interface ChartSeriesDescriptor {
  key: string;
  label: string;
  color: string;
  yAxisId: "left" | "right";
  strokeWidth: number;
  strokeDasharray?: string;
  strokeOpacity?: number;
}

export interface ChartDataRow {
  bucket: string;
  tooltipValues: Record<string, number | null | undefined>;
  values: Record<string, number | undefined>;
}

export interface DashboardChartModel {
  rows: ChartDataRow[];
  plotSeries: ChartSeriesDescriptor[];
  legendSeries: ChartSeriesDescriptor[];
  tooltipSeries: ChartSeriesDescriptor[];
  hasNegative: boolean;
  leftDomain: [number, number];
  leftTicks: readonly number[];
  showRightAxis: boolean;
  rightDomain: [number, number];
  rightTicks: readonly number[];
  groupMode: boolean;
  groupMetricKey?: ChartSeriesKey;
  downsampled?: boolean;
  originalPointCount?: number;
}

function rowEnvelopeY(row: ChartDataRow): number {
  let peak = 0;
  for (const val of Object.values(row.values)) {
    if (typeof val === "number" && Number.isFinite(val)) {
      const mag = Math.abs(val);
      if (mag > peak) peak = mag;
    }
  }
  return peak;
}

/**
 * Largest-Triangle-Three-Buckets (LTTB) downsampling for SVG chart rows (#1956).
 * Preserves first/last points and visually salient peaks while capping SVG DOM nodes.
 */
export function downsampleChartRows(
  rows: readonly ChartDataRow[],
  maxPoints: number = DEFAULT_MAX_CHART_POINTS,
): ChartDataRow[] {
  const n = rows.length;
  if (maxPoints < 3 || n <= maxPoints) return [...rows];

  const sampled: ChartDataRow[] = [rows[0]];
  const bucketSize = (n - 2) / (maxPoints - 2);
  let a = 0;

  for (let i = 0; i < maxPoints - 2; i++) {
    const avgStart = Math.floor((i + 1) * bucketSize) + 1;
    const avgEnd = Math.min(Math.floor((i + 2) * bucketSize) + 1, n);
    let avgX = 0;
    let avgY = 0;
    const avgLen = Math.max(1, avgEnd - avgStart);
    for (let j = avgStart; j < avgEnd; j++) {
      avgX += j;
      avgY += rowEnvelopeY(rows[j]);
    }
    avgX /= avgLen;
    avgY /= avgLen;

    const rangeOffs = Math.floor(i * bucketSize) + 1;
    const rangeTo = Math.min(Math.floor((i + 1) * bucketSize) + 1, n - 1);
    const pointAX = a;
    const pointAY = rowEnvelopeY(rows[a]);

    let maxArea = -1;
    let nextA = rangeOffs;
    for (let j = rangeOffs; j < rangeTo; j++) {
      const area = Math.abs((pointAX - avgX) * (rowEnvelopeY(rows[j]) - pointAY) - (pointAX - j) * (avgY - pointAY));
      if (area > maxArea) {
        maxArea = area;
        nextA = j;
      }
    }
    sampled.push(rows[nextA]);
    a = nextA;
  }

  sampled.push(rows[n - 1]);
  return sampled;
}

/** #498 分组模式：单个指标（tooltip 口径由 baseMetric 决定）跨维度值对比。 */
export function formatGroupMetricValue(metric: ChartSeriesKey, value: unknown): string {
  const v = finiteChartValue(value);
  if (v === null) return "—";
  if (metric === "cost") return fmtMetricMoney(v, "cost");
  if (metric === "revenue") return fmtMetricMoney(v, "revenue");
  if (metric === "profit") return fmtMetricMoney(v, "profit");
  if (metric === "roi") return fmtPct(v);
  if (metric === "clsP75") return v.toFixed(3);
  if (
    metric === "ttbAvg" ||
    metric === "ttfbP75" ||
    metric === "lcpP75" ||
    metric === "inpP75" ||
    metric === "fcpP75"
  ) {
    return `${formatNumber(Math.round(v))} ms`;
  }
  if (metric === "rumSamples") return formatNumber(Math.round(v));
  return formatNumber(v, { maximumFractionDigits: 20 });
}

export function formatChartSeriesValue(
  key: string,
  tooltipValues: Readonly<Record<string, unknown>> | undefined,
  groupMode: boolean,
  groupMetricKey?: ChartSeriesKey,
): string {
  if (groupMode && groupMetricKey) {
    return formatGroupMetricValue(groupMetricKey, tooltipValues?.[key]);
  }
  return formatChartTooltipValue(key, tooltipValues);
}

function seriesMaxAbs(points: TimeSeriesPoint[], key: ChartSeriesKey): number {
  return points.reduce((acc, point) => Math.max(acc, Math.abs(finiteChartValue(point[key]) ?? 0)), 0);
}

function buildGroupModelData(
  groupSeries: GroupSeriesInput[],
  groupMetricKey: ChartSeriesKey,
  bucket: Bucket,
  palette: string[],
  sinceIso?: string,
  untilIso?: string,
): { rows: ChartDataRow[]; plotSeries: ChartSeriesDescriptor[]; hasNegative: boolean } {
  const filledGroups = groupSeries.map((g) => ({
    ...g,
    filled: fillChartBuckets(g.points, bucket, sinceIso, untilIso),
  }));
  const groupMax = Object.fromEntries(filledGroups.map((g) => [g.id, seriesMaxAbs(g.filled, groupMetricKey)]));
  const hasNegative = filledGroups.some((g) => g.filled.some((p) => (finiteChartValue(p[groupMetricKey]) ?? 0) < 0));
  const length = filledGroups.reduce((n, g) => Math.max(n, g.filled.length), 0);
  const rows: ChartDataRow[] = Array.from({ length }, (_, index) => {
    const bucketRow = filledGroups[0]?.filled[index]?.bucket ?? "";
    const tooltipValues: Record<string, number | null | undefined> = {};
    const values: Record<string, number | undefined> = {};
    for (const g of filledGroups) {
      const point = g.filled[index];
      if (!point) continue;
      const raw = finiteChartValue(point[groupMetricKey]);
      if (raw !== null) tooltipValues[g.id] = raw;
      values[g.id] = groupMax[g.id] > 0 ? (raw ?? 0) / groupMax[g.id] : 0;
    }
    return { bucket: bucketLabel(bucketRow, bucket), tooltipValues, values };
  });
  const plotSeries: ChartSeriesDescriptor[] = filledGroups.map((g, index) => ({
    key: g.id,
    label: g.name,
    color: palette[index % palette.length],
    yAxisId: "left",
    strokeWidth: 2,
  }));
  return { rows, plotSeries, hasNegative };
}

function buildStandardRow(
  point: TimeSeriesPoint,
  comparePoint: TimeSeriesPoint | undefined,
  series: ReadonlyArray<{ key: ChartSeriesKey; label: string }>,
  max: Record<string, number>,
  compareMax: Record<string, number>,
  bucket: Bucket,
  conversionsAvailable: boolean,
): ChartDataRow {
  const currentRaw: Record<string, number | null> = {};
  const previousRaw: Record<string, number | null> = {};
  const values: Record<string, number | undefined> = {};

  for (const s of series) {
    const cur = finiteChartValue(point[s.key]);
    currentRaw[s.key] = cur;
    values[s.key] = max[s.key] > 0 ? (cur ?? 0) / max[s.key] : 0;
    if (comparePoint) {
      const prev = finiteChartValue(comparePoint[s.key]);
      previousRaw[`prev_${s.key}`] = prev;
      values[`prev_${s.key}`] = compareMax[s.key] > 0 ? (prev ?? 0) / compareMax[s.key] : 0;
    }
  }

  const clicks = finiteChartValue(point.clicks);
  const conversions = finiteChartValue(point.conversions);
  const cr = clicks === null || conversions === null ? null : clicks > 0 ? finiteChartValue(conversions / clicks) : 0;
  if (conversionsAvailable) values.cr = cr ?? 0;

  return {
    bucket: bucketLabel(point.bucket, bucket),
    tooltipValues: { ...currentRaw, ...previousRaw, ...(conversionsAvailable ? { cr } : {}) },
    values,
  };
}

function buildStandardSeriesDescriptors(
  series: ReadonlyArray<{ key: ChartSeriesKey; label: string }>,
  palette: string[],
  hasCompare: boolean,
  seriesLabels?: Partial<Record<ChartSeriesKey, string>>,
): ChartSeriesDescriptor[] {
  const labelFor = (s: { key: ChartSeriesKey; label: string }) => seriesLabels?.[s.key] ?? s.label;
  const colorFor = (s: { key: ChartSeriesKey; label: string }) => {
    const idx = ALL_SERIES_DEFS.findIndex((d) => d.key === s.key);
    return palette[(idx >= 0 ? idx : 0) % palette.length];
  };
  const current: ChartSeriesDescriptor[] = series.map((s) => ({
    key: s.key,
    label: labelFor(s),
    color: colorFor(s),
    yAxisId: "left",
    strokeWidth: 2,
  }));
  if (!hasCompare) return current;
  const compare: ChartSeriesDescriptor[] = series.map((s) => ({
    key: `prev_${s.key}`,
    label: `Comparison · ${labelFor(s)}`,
    color: colorFor(s),
    yAxisId: "left",
    strokeWidth: 1.5,
    strokeDasharray: "4 4",
    strokeOpacity: 0.65,
  }));
  return [...current, ...compare];
}

export function buildDashboardChartModel(input: DashboardChartModelInput): DashboardChartModel {
  const conversionsAvailable = input.conversionsAvailable ?? true;
  const palette = CHART_SERIES[input.theme];
  const chrome = CHART_CHROME[input.theme];
  const maxPoints = input.maxPoints ?? DEFAULT_MAX_CHART_POINTS;
  const groupMode = input.groupSeries !== undefined && input.groupMetricKey !== undefined;

  if (groupMode) {
    const {
      rows: rawRows,
      plotSeries,
      hasNegative,
    } = buildGroupModelData(
      input.groupSeries!,
      input.groupMetricKey!,
      input.bucket,
      palette,
      input.sinceIso,
      input.untilIso,
    );
    const downsampled = rawRows.length > maxPoints;
    const rows = downsampled ? downsampleChartRows(rawRows, maxPoints) : rawRows;
    return {
      rows,
      plotSeries,
      legendSeries: plotSeries,
      tooltipSeries: plotSeries,
      hasNegative,
      leftDomain: hasNegative ? [-1, 1] : [0, 1],
      leftTicks: hasNegative ? [-1, -0.5, 0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1],
      showRightAxis: false,
      rightDomain: [-1, 1],
      rightTicks: [-1, -0.5, 0, 0.5, 1],
      groupMode: true,
      groupMetricKey: input.groupMetricKey,
      downsampled,
      originalPointCount: rawRows.length,
    };
  }

  const singleMetric =
    input.selectedMetric && input.selectedMetric !== "all"
      ? ALL_SERIES_DEFS.find((s) => s.key === input.selectedMetric)
      : undefined;
  const series: ReadonlyArray<{ key: ChartSeriesKey; label: string }> = singleMetric
    ? isReportMetricAvailable(singleMetric.key, conversionsAvailable)
      ? [singleMetric]
      : []
    : CHART_SERIES_DEFS.filter((s) => isReportMetricAvailable(s.key, conversionsAvailable));
  const filled = fillChartBuckets(input.points, input.bucket, input.sinceIso, input.untilIso);
  const comparison = input.comparePoints
    ? fillChartBuckets(input.comparePoints, input.bucket, input.compareSinceIso, input.compareUntilIso)
    : [];
  const max = Object.fromEntries(series.map((s) => [s.key, seriesMaxAbs(filled, s.key)]));
  const compareMax = Object.fromEntries(series.map((s) => [s.key, seriesMaxAbs(comparison, s.key)]));
  const hasNegative = series.some((s) => filled.some((p) => (finiteChartValue(p[s.key]) ?? 0) < 0));
  const rawRows = filled.map((p, index) =>
    buildStandardRow(
      p,
      comparison[index],
      series,
      max,
      compareMax,
      input.bucket,
      conversionsAvailable && !singleMetric,
    ),
  );
  const downsampled = rawRows.length > maxPoints;
  const rows = downsampled ? downsampleChartRows(rawRows, maxPoints) : rawRows;
  const plotSeries = buildStandardSeriesDescriptors(series, palette, !!input.comparePoints, input.seriesLabels);
  const showRightAxis = conversionsAvailable && !singleMetric;
  const tooltipSeries: ChartSeriesDescriptor[] = showRightAxis
    ? [...plotSeries, { key: "cr", label: "CR", color: chrome.tick, yAxisId: "right", strokeWidth: 0 }]
    : plotSeries;

  return {
    rows,
    plotSeries,
    legendSeries: plotSeries,
    tooltipSeries,
    hasNegative,
    leftDomain: hasNegative ? [-1, 1] : [0, 1],
    leftTicks: hasNegative ? [-1, -0.5, 0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1],
    showRightAxis,
    rightDomain: [-1, 1],
    rightTicks: [-1, -0.5, 0, 0.5, 1],
    groupMode: false,
    downsampled,
    originalPointCount: rawRows.length,
  };
}

/** Fritsch-Carlson monotone cubic spline SVG path (smooth without overshoot). */
export function buildMonotonePath(points: ReadonlyArray<{ x: number; y: number }>): string {
  const n = points.length;
  if (n === 0) return "";
  const fmt = (v: number) => v.toFixed(2);
  if (n === 1) {
    return `M${fmt(points[0].x)},${fmt(points[0].y)}L${fmt(points[0].x + 0.01)},${fmt(points[0].y)}`;
  }
  if (n === 2) {
    return `M${fmt(points[0].x)},${fmt(points[0].y)}L${fmt(points[1].x)},${fmt(points[1].y)}`;
  }

  const dx: number[] = [];
  const secants: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const h = points[i + 1].x - points[i].x;
    dx.push(h);
    secants.push(h === 0 ? 0 : (points[i + 1].y - points[i].y) / h);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = secants[0];
  tangents[n - 1] = secants[n - 2];
  for (let i = 1; i < n - 1; i++) {
    const s0 = secants[i - 1];
    const s1 = secants[i];
    if (s0 * s1 <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
    }
  }

  const parts = [`M${fmt(points[0].x)},${fmt(points[0].y)}`];
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const cp1x = points[i].x + h;
    const cp1y = points[i].y + tangents[i] * h;
    const cp2x = points[i + 1].x - h;
    const cp2y = points[i + 1].y - tangents[i + 1] * h;
    parts.push(`C${fmt(cp1x)},${fmt(cp1y)},${fmt(cp2x)},${fmt(cp2y)},${fmt(points[i + 1].x)},${fmt(points[i + 1].y)}`);
  }
  return parts.join("");
}
