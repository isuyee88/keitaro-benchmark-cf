/**
 * @module report-object/trends-merge
 * Merges AE click series, D1 conversions, and D1 RUM vitals into ordered
 * {@link TrendDimensionRow} series and orchestrates `queryTrendDimensionPage`.
 */

import { RUM_SHARED_DIMENSIONS } from "../../../shared/report-capabilities";
import type { RumVitalsMetrics } from "../../../shared/rum-contract";
import { CLICK_AE_DATASETS, type ClickAeDataset } from "../ae-dataset";
import { AE_RETENTION_DAYS } from "../reconciliation";
import { queryReport, type Bucket, type Dim, type MetricConversionType, type ReportFilters } from "../report";
import { withDerivedMetrics } from "../report-metrics";
import { loadRumVitalsGrouped, type RumGroupedRow } from "../rum-vitals-query";
import {
  queryTrendDimensionConversions,
  TREND_CONV_DIM_COL,
  TREND_DIM_COL,
  trendDimensionSeriesQuery,
  trendDimensionTopQuery,
} from "./trends-query";
import type { TrendClicks, TrendConversions, TrendDimensionRow } from "./types";

const ZERO_CONV = { conversions: 0, sales: 0, leads: 0, rejected: 0, revenue: 0, payout: 0 };

function mapTrendDimensionRow(
  dimValue: string,
  bucket: string,
  click: TrendClicks,
  conv: TrendConversions | undefined,
  rum?: RumVitalsMetrics,
): TrendDimensionRow {
  const c = conv ?? ZERO_CONV;
  const base = {
    dimValue,
    bucket,
    clicks: click.clicks || 0,
    uniques: click.uniques || 0,
    cost: click.cost || 0,
    conversions: c.conversions,
    sales: c.sales,
    leads: c.leads,
    rejected: c.rejected,
    revenue: c.revenue,
    payout: c.payout,
  };
  const derived = withDerivedMetrics(base);
  const ttbField = click.ttbAvg !== undefined ? { ttbAvg: click.ttbAvg } : {};
  return {
    dimValue: base.dimValue,
    bucket: base.bucket,
    clicks: derived.clicks,
    uniques: derived.uniques,
    cost: derived.cost,
    conversions: derived.conversions,
    sales: derived.sales,
    leads: derived.leads,
    rejected: derived.rejected,
    cpc: derived.cpc,
    revenue: derived.revenue,
    payout: derived.payout,
    profit: derived.profit,
    cr: derived.cr,
    epc: derived.epc,
    roi: derived.roi,
    ...ttbField,
    ...rum,
  };
}

/**
 * Merges AE click rows, D1 conversion rows, and optional D1 RUM vitals rows
 * for the dimension values in `order`, computes derived KPIs, and sorts by
 * `order` index then `bucket` ascending.
 *
 * @param clicks - Click series rows from Analytics Engine.
 * @param conversions - Conversion series rows from D1, or `null` when unavailable.
 * @param order - Ordered list of dimension values to include.
 * @param rumByKey - Optional map keyed by `${dimValue}\0${bucket}` with RUM metrics.
 * @returns Merged and sorted {@link TrendDimensionRow} array.
 */
export function mergeTrendDimensionRows(
  clicks: TrendClicks[],
  conversions: TrendConversions[] | null,
  order: string[],
  rumByKey?: Map<string, RumVitalsMetrics>,
): TrendDimensionRow[] {
  const orderSet = new Set(order);
  const convMap = new Map<string, TrendConversions>();
  const bucketsByValue = new Map<string, Set<string>>();
  const addBucket = (dimValue: string, bucket: string) => {
    let set = bucketsByValue.get(dimValue);
    if (!set) {
      set = new Set();
      bucketsByValue.set(dimValue, set);
    }
    set.add(bucket);
  };
  for (const row of conversions ?? []) {
    if (!orderSet.has(row.dimValue)) continue;
    convMap.set(`${row.dimValue}\u0000${row.bucket}`, row);
    addBucket(row.dimValue, row.bucket);
  }
  const clickMap = new Map<string, TrendClicks>();
  for (const row of clicks) {
    if (!orderSet.has(row.dimValue)) continue;
    clickMap.set(`${row.dimValue}\u0000${row.bucket}`, row);
    addBucket(row.dimValue, row.bucket);
  }
  if (rumByKey) {
    for (const key of rumByKey.keys()) {
      const sep = key.indexOf("\u0000");
      if (sep < 0) continue;
      const dimValue = key.slice(0, sep);
      const bucket = key.slice(sep + 1);
      if (!orderSet.has(dimValue)) continue;
      addBucket(dimValue, bucket);
    }
  }
  const orderIndex = new Map(order.map((value, index) => [value, index]));
  const rows: TrendDimensionRow[] = [];
  for (const [dimValue, buckets] of bucketsByValue) {
    for (const bucket of buckets) {
      const composite = `${dimValue}\u0000${bucket}`;
      const click = clickMap.get(composite) ?? { dimValue, bucket, clicks: 0, uniques: 0, cost: 0 };
      const conv = convMap.get(composite);
      const rum = rumByKey?.get(composite);
      rows.push(mapTrendDimensionRow(dimValue, bucket, click, conv, rum));
    }
  }
  rows.sort(
    (a, b) => (orderIndex.get(a.dimValue) ?? 0) - (orderIndex.get(b.dimValue) ?? 0) || a.bucket.localeCompare(b.bucket),
  );
  return rows;
}

function appendRumTopValues(values: string[], rumRows: RumGroupedRow[], dim: Dim, limit: number): void {
  if (values.length >= limit || rumRows.length === 0) return;
  const present = new Set(values);
  const rumSamplesByValue = new Map<string, number>();
  for (const r of rumRows) {
    const val = r.key[dim] ?? "";
    if (!val || present.has(val)) continue;
    rumSamplesByValue.set(val, (rumSamplesByValue.get(val) ?? 0) + (r.metrics.rumSamples ?? 0));
  }
  const extra = [...rumSamplesByValue.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit - values.length)
    .map(([val]) => val);
  values.push(...extra);
}

function mapRawTrendClicks(raw: Array<Record<string, unknown>>, col: string): TrendClicks[] {
  return raw.map((row) => {
    const ttbRaw = row.ttbAvg == null ? undefined : Number(row.ttbAvg);
    return {
      dimValue: String(row[col] ?? row.dim_value ?? ""),
      bucket: String(row.bucket ?? ""),
      clicks: +(row.clicks as number) || 0,
      uniques: +(row.uniques as number) || 0,
      cost: +(row.cost as number) || 0,
      ...(ttbRaw !== undefined && Number.isFinite(ttbRaw) ? { ttbAvg: Math.round(ttbRaw) } : {}),
    };
  });
}

/**
 * Executes a single-pass dimension trend aggregation: fetches Top-N dimension values,
 * loads click series, D1 conversions, and D1 RUM vitals, and merges them.
 *
 * @param ai - Analytics Engine SQL binding.
 * @param db - Optional D1 database instance.
 * @param dim - Target dimension key.
 * @param bucket - Time bucket granularity.
 * @param since - Inclusive lower bound ISO-8601 timestamp.
 * @param until - Optional exclusive upper bound ISO-8601 timestamp.
 * @param metrics - Whether to include D1 conversion and RUM metrics.
 * @param filters - Optional dimension filters.
 * @param limit - Maximum number of top dimension values.
 * @param types - Optional conversion types to count.
 * @param dataset - Target Analytics Engine dataset.
 * @param reportTimezone - Optional IANA timezone for bucket alignment.
 * @returns Object containing merged `rows` and ordered `values`.
 */
export async function queryTrendDimensionPage(
  ai: AnalyticsSQLBinding,
  db: D1Database | undefined,
  dim: Dim,
  bucket: Bucket,
  since: string,
  until: string | undefined,
  metrics: boolean,
  filters: ReportFilters | undefined,
  limit: number,
  types: MetricConversionType[] | undefined,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): Promise<{ rows: TrendDimensionRow[]; values: string[] }> {
  const col = TREND_DIM_COL[dim];
  const retentionSince = new Date(Date.now() - AE_RETENTION_DAYS * 86_400_000).toISOString();
  const aeSince = Date.parse(since) < Date.parse(retentionSince) ? retentionSince : since;
  const hasD1 = Boolean(db && typeof (db as Partial<D1Database>).prepare === "function");
  const queryRum = metrics && hasD1 && RUM_SHARED_DIMENSIONS.has(dim);

  const [top, rumRows, conversions] = await Promise.all([
    queryReport<Record<string, unknown>>(ai, trendDimensionTopQuery(dim, aeSince, until, filters, limit, dataset)),
    queryRum
      ? loadRumVitalsGrouped(db!, { since, until, dimensions: [dim, bucket], filters, reportTimezone })
      : Promise.resolve([] as RumGroupedRow[]),
    metrics && db && TREND_CONV_DIM_COL[dim]
      ? queryTrendDimensionConversions(db, dim, bucket, since, until, filters, types, reportTimezone)
      : Promise.resolve(null),
  ]);

  const aeValues = top.map((row) => String(row[col] ?? row.dim_value ?? "")).filter((value) => value !== "");
  const values = [...aeValues];
  appendRumTopValues(values, rumRows, dim, limit);
  if (values.length === 0) return { rows: [], values };

  const raw =
    aeValues.length > 0
      ? await queryReport<Record<string, unknown>>(
          ai,
          trendDimensionSeriesQuery(dim, bucket, aeSince, until, filters, aeValues, dataset, reportTimezone),
        )
      : [];
  const clicks = mapRawTrendClicks(raw, col);
  const rumByKey = new Map<string, RumVitalsMetrics>();
  for (const r of rumRows) {
    rumByKey.set(`${r.key[dim] ?? ""}\u0000${r.key[bucket] ?? ""}`, r.metrics);
  }
  return { rows: mergeTrendDimensionRows(clicks, conversions, values, rumByKey), values };
}
