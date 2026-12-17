/**
 * @module report-object/trends-query
 * SQL query builders and D1 conversion query runners for `#498` dimension-grouped
 * trend series (`/api/report/over?bucket=..&dim=..`).
 */

import { queryAll } from "../../infra/db";
import { BLOCKED_INDEX_EXCLUSION, CLICK_AE_DATASETS, clickAeTable, type ClickAeDataset } from "../ae-dataset";
import {
  conversionMetricConditions,
  shiftedBucketExpr,
  type Bucket,
  type Dim,
  type MetricConversionType,
  type ReportFilters,
  type ReportQuery,
} from "../report";
import { CONVERSION_DIM_COL, d1ShiftedBucketExpr, type MetricQuery } from "../report-metrics";

/** Analytics Engine column mapping for trend dimensions. */
export const TREND_DIM_COL: Record<Dim, string> = {
  campaignId: "index1",
  offerId: "blob2",
  flowId: "blob3",
  landingId: "blob4",
  sourceId: "blob5",
  subId: "blob13",
  subId1: "blob14",
  subId2: "blob15",
  subId3: "blob16",
  subId4: "blob17",
  subId5: "blob18",
  country: "blob6",
  device: "blob7",
  os: "blob8",
  browser: "blob9",
};

/** D1 `conversions` attribution column mapping (single source of truth: `CONVERSION_DIM_COL`). */
export const TREND_CONV_DIM_COL: Partial<Record<Dim, string>> = CONVERSION_DIM_COL;

const TREND_OPS = new Set(["eq", "neq", "in", "not_in"]);

function trendSplitValue(raw: string): { op: string; value: string } {
  const idx = raw.indexOf(":");
  if (idx > 0) {
    const op = raw.slice(0, idx).toLowerCase();
    if (TREND_OPS.has(op)) return { op, value: raw.slice(idx + 1) };
  }
  return { op: "eq", value: raw };
}

/**
 * Builds parameterized Analytics Engine `WHERE` fragments from `<op>:<value>` filter entries.
 * Empty `IN` / `NOT IN` lists emit `0 = 1`.
 *
 * @param filters - Optional dimension filters.
 * @param params - Mutable named parameter map populated with bound filter values.
 * @returns Array of SQL `WHERE` condition strings.
 */
export function trendFilterClause(filters: ReportFilters | undefined, params: Record<string, string>): string[] {
  if (!filters) return [];
  const where: string[] = [];
  for (const [dim, raw] of Object.entries(filters)) {
    if (!raw) continue;
    const col = TREND_DIM_COL[dim as Dim];
    if (!col) continue;
    const { op, value } = trendSplitValue(raw);
    if (op === "in" || op === "not_in") {
      const list = value
        .split(",")
        .map((token) => token.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (list.length === 0) {
        where.push("0 = 1");
        continue;
      }
      const placeholders = list.map((item, index) => {
        const key = `f_${dim}_${index}`;
        params[key] = item;
        return `$${key}`;
      });
      where.push(`${col} ${op === "in" ? "IN" : "NOT IN"} (${placeholders.join(",")})`);
      continue;
    }
    params[`f_${dim}`] = value;
    where.push(op === "neq" ? `${col} != $f_${dim}` : `${col} = $f_${dim}`);
  }
  return where;
}

/**
 * Builds positional (`?`) D1 `WHERE` fragments from `<op>:<value>` filter entries.
 * Unsupported dimensions are skipped.
 *
 * @param filters - Optional dimension filters.
 * @param cols - Mapping of supported dimensions to D1 column names.
 * @param params - Mutable positional parameter array.
 * @returns Array of SQL `WHERE` condition strings.
 */
export function trendD1FilterClause(
  filters: ReportFilters | undefined,
  cols: Partial<Record<Dim, string>>,
  params: string[],
): string[] {
  if (!filters) return [];
  const where: string[] = [];
  for (const [dim, raw] of Object.entries(filters)) {
    if (!raw) continue;
    const col = cols[dim as Dim];
    if (!col) continue;
    const { op, value } = trendSplitValue(raw);
    if (op === "in" || op === "not_in") {
      const list = value
        .split(",")
        .map((token) => token.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (list.length === 0) {
        where.push("0 = 1");
        continue;
      }
      const placeholders = list.map((item) => {
        params.push(item);
        return "?";
      });
      where.push(`${col} ${op === "in" ? "IN" : "NOT IN"} (${placeholders.join(",")})`);
      continue;
    }
    params.push(value);
    where.push(op === "neq" ? `${col} != ?` : `${col} = ?`);
  }
  return where;
}

/**
 * Builds an Analytics Engine query for the Top-N non-empty, non-blocked dimension values
 * ordered by click count descending.
 *
 * @param dim - Target dimension key.
 * @param sinceISO - Inclusive lower bound ISO-8601 timestamp.
 * @param untilISO - Optional exclusive upper bound ISO-8601 timestamp.
 * @param filters - Optional dimension filters.
 * @param limit - Maximum number of top values to return (`1..20`).
 * @param dataset - Target Analytics Engine dataset.
 * @returns Parameterized {@link ReportQuery}.
 */
export function trendDimensionTopQuery(
  dim: Dim,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  limit: number,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): ReportQuery {
  const col = TREND_DIM_COL[dim];
  const params: Record<string, string> = { since: sinceISO };
  const where = [
    "timestamp >= $since",
    `${col} IS NOT NULL`,
    `${col} != ''`,
    ...trendFilterClause(filters, params),
    BLOCKED_INDEX_EXCLUSION,
  ];
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  return {
    sql: `
SELECT
  ${col},
  COUNT()               AS clicks
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY ${col}
ORDER BY clicks DESC, ${col} ASC
LIMIT ${limit}`,
    params,
  };
}

/**
 * Builds an Analytics Engine query returning `(dimValue, bucket)` click, unique, cost,
 * and `ttbAvg` series for a given set of dimension values.
 *
 * @param dim - Target dimension key.
 * @param bucket - Time bucket granularity.
 * @param sinceISO - Inclusive lower bound ISO-8601 timestamp.
 * @param untilISO - Optional exclusive upper bound ISO-8601 timestamp.
 * @param filters - Optional dimension filters.
 * @param values - Dimension values to include via `IN (...)`.
 * @param dataset - Target Analytics Engine dataset.
 * @param reportTimezone - Optional IANA timezone for bucket alignment.
 * @returns Parameterized {@link ReportQuery}.
 */
export function trendDimensionSeriesQuery(
  dim: Dim,
  bucket: Bucket,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  values: string[],
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): ReportQuery {
  const col = TREND_DIM_COL[dim];
  const params: Record<string, string> = { since: sinceISO };
  const where = ["timestamp >= $since", ...trendFilterClause(filters, params), BLOCKED_INDEX_EXCLUSION];
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  const placeholders = values.map((value, index) => {
    const key = `v_${index}`;
    params[key] = value;
    return `$${key}`;
  });
  where.push(`${col} IN (${placeholders.join(",")})`);
  return {
    sql: `
SELECT
  ${col},
  ${shiftedBucketExpr(bucket, reportTimezone)} AS bucket,
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost,
  AVG(CASE WHEN double7 > 0 THEN double7 END) AS ttbAvg
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY ${col}, bucket
ORDER BY ${col} ASC, bucket ASC`,
    params,
  };
}

/**
 * Builds a D1 conversion aggregation query grouped by `(dimValue, bucket)`.
 * Returns `null` if `dim` or any active filter dimension is not supported in D1 `conversions`.
 *
 * @param dim - Target dimension key.
 * @param bucket - Time bucket granularity.
 * @param sinceISO - Inclusive lower bound ISO-8601 timestamp.
 * @param untilISO - Optional exclusive upper bound ISO-8601 timestamp.
 * @param filters - Optional dimension filters.
 * @param types - Optional conversion types to count.
 * @param reportTimezone - Optional IANA timezone for bucket alignment.
 * @returns Parameterized {@link MetricQuery}, or `null` when unsupported in D1.
 */
export function trendDimensionConversionQuery(
  dim: Dim,
  bucket: Bucket,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  types: MetricConversionType[] | undefined,
  reportTimezone?: string,
): MetricQuery | null {
  const col = TREND_CONV_DIM_COL[dim];
  if (!col) return null;
  if (filters) {
    for (const [filterDim, value] of Object.entries(filters)) {
      if (value && !TREND_CONV_DIM_COL[filterDim as Dim]) return null;
    }
  }
  const { conversions, revenue } = conversionMetricConditions(types);
  const where = ["created_at >= ?"];
  const params: string[] = [sinceISO];
  if (untilISO) {
    where.push("created_at < ?");
    params.push(untilISO);
  }
  where.push(...trendD1FilterClause(filters, TREND_CONV_DIM_COL, params));
  return {
    sql: `
SELECT
  COALESCE(${col}, '') AS dim_value,
  ${d1ShiftedBucketExpr(bucket, "created_at", reportTimezone)}              AS bucket,
  SUM(CASE WHEN ${conversions} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN 1 ELSE 0 END) AS sales,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN status = 'rejected' AND conversion_type IN ('rejected', 'trash') THEN 1 ELSE 0 END) AS rejected,
  COALESCE(SUM(CASE WHEN ${revenue} THEN revenue ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revenue} THEN payout ELSE 0 END), 0) AS payout
FROM conversions
WHERE ${where.join("\n  AND ")}
GROUP BY dim_value, bucket`,
    params,
  };
}

/**
 * Executes {@link trendDimensionConversionQuery} against D1 and normalizes numeric fields.
 *
 * @param db - D1 database instance.
 * @param dim - Target dimension key.
 * @param bucket - Time bucket granularity.
 * @param sinceISO - Inclusive lower bound ISO-8601 timestamp.
 * @param untilISO - Optional exclusive upper bound ISO-8601 timestamp.
 * @param filters - Optional dimension filters.
 * @param types - Optional conversion types to count.
 * @param reportTimezone - Optional IANA timezone for bucket alignment.
 * @returns Normalized conversion trend rows, or `[]` when unsupported in D1.
 */
export async function queryTrendDimensionConversions(
  db: D1Database,
  dim: Dim,
  bucket: Bucket,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  types: MetricConversionType[] | undefined,
  reportTimezone?: string,
): Promise<
  Array<{
    dimValue: string;
    bucket: string;
    conversions: number;
    sales: number;
    leads: number;
    rejected: number;
    revenue: number;
    payout: number;
  }>
> {
  const q = trendDimensionConversionQuery(dim, bucket, sinceISO, untilISO, filters, types, reportTimezone);
  if (!q) return [];
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return rows.map((r) => ({
    dimValue: r.dim_value == null ? "" : String(r.dim_value),
    bucket: r.bucket == null ? "" : String(r.bucket),
    conversions: Number(r.conversions) || 0,
    sales: Number(r.sales) || 0,
    leads: Number(r.leads) || 0,
    rejected: Number(r.rejected) || 0,
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
  }));
}
