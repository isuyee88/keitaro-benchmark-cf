// chart-a11y.ts —— DashboardChart 键盘导航、可访问摘要与文本数据替代（#1542 / F-DASH-14）。
// 纯函数集中在这里，便于在 node 单测里覆盖符号键、边界与摘要格式。
import { formatChartSeriesValue, type ChartDataRow, type ChartSeriesKey } from "./chart-model";

export type ChartNavKey = "ArrowLeft" | "ArrowRight" | "Home" | "End" | "Escape";

const CHART_NAV_KEYS: readonly ChartNavKey[] = ["ArrowLeft", "ArrowRight", "Home", "End", "Escape"];

export function isChartNavKey(key: string): key is ChartNavKey {
  return (CHART_NAV_KEYS as readonly string[]).includes(key);
}

/** 键盘导航状态机：无选中时 ArrowRight→首桶、ArrowLeft→末桶；越界夹紧；Escape 清除。 */
export function nextChartIndex(current: number | null, key: ChartNavKey, count: number): number | null {
  if (count <= 0) return null;
  if (key === "Escape") return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (current === null || current < 0 || current >= count) return key === "ArrowLeft" ? count - 1 : 0;
  if (key === "ArrowRight") return Math.min(count - 1, current + 1);
  return Math.max(0, current - 1);
}

export interface ChartSummarySeries {
  key: string;
  label: string;
}

export interface ChartSummaryRow {
  bucket: string;
  values: Array<{ label: string; value: string }>;
}

/** 图表可访问名称/摘要：指标、桶数与时间范围；无数据时给出明确空态。 */
export function chartSummaryLabel(
  rows: ReadonlyArray<{ bucket: string }>,
  series: ReadonlyArray<{ label: string }>,
): string {
  if (rows.length === 0) return "Chart: no data";
  const first = rows[0].bucket;
  const last = rows[rows.length - 1].bucket;
  const range = rows.length === 1 ? first : `${first} – ${last}`;
  const bucketWord = rows.length === 1 ? "bucket" : "buckets";
  const seriesLabel = series.length > 0 ? `: ${series.map((s) => s.label).join(", ")}` : "";
  return `Chart from ${range} with ${rows.length} ${bucketWord} and ${series.length} series${seriesLabel}. Use Left and Right arrow keys to inspect bucket values.`;
}

/** 每桶、每序列的格式化文本摘要（visually-hidden 数据替代）。 */
export function chartDataSummary(
  rows: ReadonlyArray<Pick<ChartDataRow, "bucket" | "tooltipValues">>,
  series: ReadonlyArray<ChartSummarySeries>,
  groupMode: boolean,
  groupMetricKey?: ChartSeriesKey,
): ChartSummaryRow[] {
  return rows.map((row) => ({
    bucket: row.bucket,
    values: series.map((s) => ({
      label: s.label,
      value: formatChartSeriesValue(s.key, row.tooltipValues, groupMode, groupMetricKey),
    })),
  }));
}
