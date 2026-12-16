/**
 * @module web/src/pages/trends/trendsHelpers
 * Pure helper functions for Trends URL date serialization, grouped chart series, table columns, and CSV export.
 */
import type { ReactNode } from "react";
import type { DateRangeValue } from "../../components/DateRange";
import { customRangeToQueryValues } from "../../lib/calendar";
import { orderedColumns, resolveGridOrder } from "../../lib/column-order";
import { csvCell } from "../../lib/csv";
import { downloadRowsCsvAndRecord } from "../../lib/exports";
import { bucketLabel, DIM_LABEL, type Bucket, type Dim, type TimeSeriesPoint } from "../../lib/report";
import { trendDimensionLabel, type TrendDimensionPoint, type TrendMetricRow } from "../../lib/report-dimension";
import { METRIC_EXPORT_TEXT, type MetricKey, type TrendRow } from "./constants";

/**
 * Dimension label lookup map returned by grouped Trends reports.
 */
export type TrendLabels = Record<string, Record<string, string>>;

/**
 * Serializes the selected {@link DateRangeValue} into `target` URLSearchParams, omitting default `30d`.
 */
export function applyTrendsDateParams(target: URLSearchParams, value: DateRangeValue): void {
  target.delete("range");
  target.delete("since");
  target.delete("until");
  if (value.kind === "custom") {
    const values = customRangeToQueryValues(value.range);
    target.set("since", values.since);
    target.set("until", values.until);
  } else if (value.key !== "30d") {
    target.set("range", value.key);
  }
}

/**
 * Groups dimension trend rows by `dimValue` (preserving identity for duplicate display names) for DashboardChart.
 */
export function buildGroupSeries(groupDim: Dim | null, trendRows: TrendDimensionPoint[] | null, labels: TrendLabels) {
  if (!groupDim || !trendRows) return [];
  const byValue = new Map<string, { name: string; points: TimeSeriesPoint[] }>();
  for (const row of trendRows) {
    const name = trendDimensionLabel(groupDim, row.dimValue, labels);
    const entry = byValue.get(row.dimValue) ?? { name, points: [] };
    entry.points.push({
      name,
      bucket: row.bucket,
      clicks: row.clicks,
      uniques: row.uniques,
      cost: row.cost,
      sales: row.sales,
      leads: row.leads,
      rejected: row.rejected,
      cpc: row.cpc,
      offers: 0,
      conversions: row.conversions,
      revenue: row.revenue,
      payout: row.payout,
      profit: row.profit,
      cr: row.cr,
      epc: row.epc,
      roi: row.roi,
      ttbAvg: row.ttbAvg,
      ttfbP50: row.ttfbP50,
      ttfbP75: row.ttfbP75,
      lcpP75: row.lcpP75,
      clsP75: row.clsP75,
      inpP75: row.inpP75,
      fcpP75: row.fcpP75,
      rumSamples: row.rumSamples,
    });
    byValue.set(row.dimValue, entry);
  }
  const nameCounts = new Map<string, number>();
  for (const entry of byValue.values()) nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
  return [...byValue.entries()].map(([id, entry]) => ({
    id,
    name: (nameCounts.get(entry.name) ?? 0) > 1 ? `${entry.name} (${id})` : entry.name,
    points: entry.points,
  }));
}

/**
 * Metric descriptor used when building Trends table columns and CSV export columns.
 */
export interface ShownTrendMetric {
  key: MetricKey;
  label: string;
  render: (row: TrendMetricRow) => ReactNode;
}

/**
 * Exports Trends rows to CSV respecting column order, visibility, and raw numeric precision.
 */
export function exportTrendsCsv(args: {
  groupDim: Dim | null;
  segmentKey: string;
  bucket: Bucket;
  labels: TrendLabels;
  shown: ShownTrendMetric[];
  gridOrder: string[];
  visibleKeys: string[];
  data: TrendRow[];
  onNotice: (note: string) => void;
}): void {
  const { groupDim, segmentKey, bucket, labels, shown, gridOrder, visibleKeys, data, onNotice } = args;
  const catalog = [
    ...(groupDim
      ? [
          {
            key: "dimValue",
            label: DIM_LABEL[groupDim],
            render: (row: TrendRow) =>
              trendDimensionLabel(groupDim, (row as TrendDimensionPoint).dimValue ?? "", labels),
          },
        ]
      : []),
    {
      key: "day",
      label: "Day",
      render: (row: TrendRow) => bucketLabel(row.bucket, bucket),
    },
    ...shown.map((m) => ({
      ...m,
      render: (row: TrendMetricRow) => {
        const exportText = METRIC_EXPORT_TEXT[m.key];
        return exportText ? exportText(row) : String(m.render(row));
      },
    })),
  ];
  const tableOrder = groupDim ? ["dimValue", ...gridOrder] : gridOrder;
  const columns = orderedColumns(
    catalog,
    resolveGridOrder(
      catalog.map((column) => column.key),
      tableOrder,
      visibleKeys,
    ),
  );
  const head = columns.map((column) => csvCell(column.label)).join(",");
  downloadRowsCsvAndRecord(
    `trends-${groupDim ?? "all"}-${segmentKey.toLowerCase()}.csv`,
    data,
    (rows) =>
      [head, ...rows.map((row) => columns.map((column) => csvCell(String(column.render(row)))).join(","))].join("\r\n"),
    { onNotice },
  );
}

/**
 * Builds ReportGrid column definitions for Trends in either plain or dimension-grouped mode.
 */
export function buildTrendsTableColumns(args: {
  groupDim: Dim | null;
  dimLabel: string | null;
  dayLabel: string;
  bucket: Bucket;
  labels: TrendLabels;
  shown: ShownTrendMetric[];
  translateMetric: (key: MetricKey, fallback: string) => string;
}) {
  const { groupDim, dimLabel, dayLabel, bucket, labels, shown, translateMetric } = args;
  return [
    ...(groupDim && dimLabel
      ? [
          {
            key: "dimValue",
            label: dimLabel,
            render: (row: TrendRow) =>
              trendDimensionLabel(groupDim, (row as TrendDimensionPoint).dimValue ?? "", labels),
            sortValue: (row: TrendRow) =>
              trendDimensionLabel(groupDim, (row as TrendDimensionPoint).dimValue ?? "", labels),
          },
        ]
      : []),
    {
      key: "day",
      label: dayLabel,
      render: (row: TrendRow) => bucketLabel(row.bucket, bucket),
      sortValue: (row: TrendRow) => row.bucket,
    },
    ...shown.map((m) => ({
      key: m.key,
      label: translateMetric(m.key, m.label),
      align: "right" as const,
      render: m.render,
      sortValue: (r: TrendMetricRow) => {
        const v = (r as unknown as Record<string, number>)[m.key];
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      },
    })),
  ];
}
