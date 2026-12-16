import type { D1Database } from "@cloudflare/workers-types";
import type { RumSourceKind, RumVitalsMetrics } from "../../shared/rum-contract";
import { D1_MAX_BIND_PARAMS, queryAll, queryOne } from "../infra/db";
import { d1ShiftedTimeExpr } from "./report-metrics";

export type RumBucket = "year" | "month" | "week" | "weekday" | "day" | "hour";

export interface RumSummaryParams {
  since: string;
  until?: string;
  campaignId?: string;
  landingId?: string;
  sourceKind?: RumSourceKind;
}

export interface RumBucketParams {
  since: string;
  until?: string;
  bucket: RumBucket;
  filters?: Record<string, string>;
  sourceKind?: RumSourceKind;
  reportTimezone?: string;
}

export interface RumGroupedParams {
  since: string;
  until?: string;
  dimensions: string[];
  filters?: Record<string, string>;
  sourceKind?: RumSourceKind;
  reportTimezone?: string;
  limit?: number;
  offset?: number;
}

export interface RumGroupedRow {
  key: Record<string, string>;
  metrics: RumVitalsMetrics;
}

const RUM_DIM_COL: Record<string, string> = {
  campaignId: "campaign_id",
  landingId: "landing_id",
  country: "country",
  device: "device",
  browser: "browser",
  rumHost: "request_host",
  rumPath: "request_path",
};

const RUM_TIME_EXPR: Record<RumBucket, (col: string) => string> = {
  year: (col) => `CAST(strftime('%Y', ${col}) AS TEXT)`,
  month: (col) => `strftime('%Y-%m-01 00:00:00', ${col})`,
  week: (col) => `date(${col}, '-' || CAST(strftime('%w', ${col}) AS TEXT) || ' days') || ' 00:00:00'`,
  weekday: (col) => `CASE strftime('%w', ${col}) WHEN '0' THEN 7 ELSE CAST(strftime('%w', ${col}) AS INTEGER) END`,
  day: (col) => `strftime('%Y-%m-%d 00:00:00', ${col})`,
  hour: (col) => `strftime('%Y-%m-%d %H:00:00', ${col})`,
};

const METRIC_FIELDS: ReadonlyArray<
  readonly [string, Exclude<keyof RumVitalsMetrics, "rumSamples">, (v: number) => number]
> = [
  ["ttfb_p50", "ttfbP50", Math.round],
  ["ttfb_p75", "ttfbP75", Math.round],
  ["lcp_p75", "lcpP75", Math.round],
  ["cls_p75", "clsP75", (v) => Math.round(v * 1000) / 1000],
  ["inp_p75", "inpP75", Math.round],
  ["fcp_p75", "fcpP75", Math.round],
];

function weightedExpr(col: string, alias: string): string {
  return `SUM(CASE WHEN ${col} IS NOT NULL AND samples > 0 THEN ${col} * samples ELSE 0 END) * 1.0 / NULLIF(SUM(CASE WHEN ${col} IS NOT NULL AND samples > 0 THEN samples ELSE 0 END), 0) AS ${alias}`;
}

const WEIGHTED_SELECT_SQL = [
  "SUM(CASE WHEN samples > 0 THEN samples ELSE 0 END) AS rum_samples",
  weightedExpr("ttfb_p50_ms", "ttfb_p50"),
  weightedExpr("ttfb_p75_ms", "ttfb_p75"),
  weightedExpr("lcp_p75_ms", "lcp_p75"),
  weightedExpr("cls_p75", "cls_p75"),
  weightedExpr("inp_p75_ms", "inp_p75"),
  weightedExpr("fcp_p75_ms", "fcp_p75"),
].join(",\n  ");

const FILTER_OPS = new Set(["eq", "neq", "in", "not_in"]);

function normalizeIsoBound(raw: string): string {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : raw;
}

function finiteNumber(raw: unknown): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function mapMetricsRow(row: Record<string, unknown> | null | undefined): RumVitalsMetrics {
  if (!row) return {};
  const out: RumVitalsMetrics = {};
  for (const [col, key, roundFn] of METRIC_FIELDS) {
    const val = finiteNumber(row[col]);
    if (val !== undefined) out[key] = roundFn(val);
  }
  if (Object.keys(out).length === 0) return {};
  const samples = finiteNumber(row.rum_samples);
  if (samples !== undefined && samples > 0) out.rumSamples = Math.round(samples);
  return out;
}

function splitFilterValue(raw: string): { op: string; value: string } {
  const idx = raw.indexOf(":");
  if (idx > 0) {
    const op = raw.slice(0, idx).toLowerCase();
    if (FILTER_OPS.has(op)) return { op, value: raw.slice(idx + 1) };
  }
  return { op: "eq", value: raw };
}

function appendFilterClause(col: string, raw: string, where: string[], params: unknown[]): boolean {
  const { op, value } = splitFilterValue(raw);
  if (op === "in" || op === "not_in") {
    const room = Math.max(0, D1_MAX_BIND_PARAMS - params.length);
    const list = value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, room);
    if (list.length === 0) return false;
    const placeholders = list.map(() => "?").join(",");
    where.push(`${col} ${op === "in" ? "IN" : "NOT IN"} (${placeholders})`);
    params.push(...list);
    return true;
  }
  where.push(op === "neq" ? `${col} != ?` : `${col} = ?`);
  params.push(value);
  return true;
}

interface WhereClauseResult {
  empty: boolean;
  whereSql: string;
  params: unknown[];
  isAuto: boolean;
}

function buildWhereClause(opts: {
  since: string;
  until?: string;
  filters?: Record<string, string>;
  sourceKind?: RumSourceKind;
}): WhereClauseResult {
  const where = ["hour_utc >= ?"];
  const params: unknown[] = [normalizeIsoBound(opts.since)];
  if (opts.until) {
    where.push("hour_utc < ?");
    params.push(normalizeIsoBound(opts.until));
  }
  const sourceKind = opts.sourceKind ?? "cf_rum";
  const isAuto = sourceKind === "auto";
  if (isAuto) {
    where.push("source_kind IN ('lp_beacon', 'cf_rum')");
  } else {
    where.push("source_kind = ?");
    params.push(sourceKind);
  }
  for (const [dim, raw] of Object.entries(opts.filters ?? {})) {
    if (!raw) continue;
    const col = RUM_DIM_COL[dim];
    if (!col || !appendFilterClause(col, raw, where, params)) {
      return { empty: true, whereSql: "", params: [], isAuto };
    }
  }
  return { empty: false, whereSql: where.join("\n  AND "), params, isAuto };
}

function resolveDimExpr(dim: string, reportTimezone?: string): string | null {
  if (dim in RUM_DIM_COL) return RUM_DIM_COL[dim];
  if (dim in RUM_TIME_EXPR) {
    return RUM_TIME_EXPR[dim as RumBucket](d1ShiftedTimeExpr("hour_utc", reportTimezone));
  }
  return null;
}

function pickPreferredMetrics(pair: { lp?: RumVitalsMetrics; cf?: RumVitalsMetrics }): RumVitalsMetrics {
  return pair.lp ?? pair.cf ?? {};
}

export async function loadRumVitalsSummary(db: D1Database, params: RumSummaryParams): Promise<RumVitalsMetrics> {
  const filters: Record<string, string> = {};
  if (params.campaignId) filters.campaignId = params.campaignId;
  if (params.landingId) filters.landingId = params.landingId;
  const built = buildWhereClause({
    since: params.since,
    until: params.until,
    filters,
    sourceKind: params.sourceKind,
  });
  if (built.empty) return {};
  if (!built.isAuto) {
    const sql = `SELECT\n  ${WEIGHTED_SELECT_SQL}\nFROM rum_vitals_hourly\nWHERE ${built.whereSql}`;
    const row = await queryOne<Record<string, unknown>>(db, sql, built.params);
    return mapMetricsRow(row);
  }
  const sql = `SELECT\n  source_kind,\n  ${WEIGHTED_SELECT_SQL}\nFROM rum_vitals_hourly\nWHERE ${built.whereSql}\nGROUP BY source_kind`;
  const rows = await queryAll<Record<string, unknown>>(db, sql, built.params);
  const pair: { lp?: RumVitalsMetrics; cf?: RumVitalsMetrics } = {};
  for (const row of rows) {
    const metrics = mapMetricsRow(row);
    if (Object.keys(metrics).length === 0) continue;
    if (row.source_kind === "lp_beacon") pair.lp = metrics;
    else if (row.source_kind === "cf_rum") pair.cf = metrics;
  }
  return pickPreferredMetrics(pair);
}

export async function loadRumVitalsByBucket(
  db: D1Database,
  params: RumBucketParams,
): Promise<Map<string, RumVitalsMetrics>> {
  const bucketFn = RUM_TIME_EXPR[params.bucket];
  if (!bucketFn) return new Map();
  const built = buildWhereClause({
    since: params.since,
    until: params.until,
    filters: params.filters,
    sourceKind: params.sourceKind,
  });
  if (built.empty) return new Map();

  const bucketExpr = bucketFn(d1ShiftedTimeExpr("hour_utc", params.reportTimezone));
  const groupBy = built.isAuto ? "bucket_key, source_kind" : "bucket_key";
  const sourceCol = built.isAuto ? "source_kind,\n  " : "";
  const sql = `
SELECT
  ${bucketExpr} AS bucket_key,
  ${sourceCol}${WEIGHTED_SELECT_SQL}
FROM rum_vitals_hourly
WHERE ${built.whereSql}
GROUP BY ${groupBy}
ORDER BY bucket_key ASC`;
  const rows = await queryAll<Record<string, unknown>>(db, sql, built.params);

  const byBucket = new Map<string, { lp?: RumVitalsMetrics; cf?: RumVitalsMetrics }>();
  for (const row of rows) {
    const bucketKey = row.bucket_key == null ? "" : String(row.bucket_key);
    const metrics = mapMetricsRow(row);
    if (!bucketKey || Object.keys(metrics).length === 0) continue;
    const entry = byBucket.get(bucketKey) ?? {};
    if (built.isAuto && row.source_kind === "lp_beacon") entry.lp = metrics;
    else entry.cf = metrics;
    byBucket.set(bucketKey, entry);
  }
  const result = new Map<string, RumVitalsMetrics>();
  for (const [key, pair] of byBucket) {
    const metrics = pickPreferredMetrics(pair);
    if (Object.keys(metrics).length > 0) result.set(key, metrics);
  }
  return result;
}

function buildGroupPagination(limit?: number, offset?: number): string {
  const safeLimit = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : undefined;
  const safeOffset = typeof offset === "number" && Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
  if (safeLimit === undefined) return "";
  return `\nLIMIT ${safeLimit}${safeOffset > 0 ? `\nOFFSET ${safeOffset}` : ""}`;
}

function paginateAutoRows(rows: RumGroupedRow[], limit?: number, offset?: number): RumGroupedRow[] {
  const safeOffset = typeof offset === "number" && Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
  const safeLimit = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : undefined;
  if (safeOffset === 0 && safeLimit === undefined) return rows;
  return rows.slice(safeOffset, safeLimit !== undefined ? safeOffset + safeLimit : undefined);
}

export async function loadRumVitalsGrouped(db: D1Database, params: RumGroupedParams): Promise<RumGroupedRow[]> {
  if (params.dimensions.length === 0) return [];
  const exprs = params.dimensions.map((d) => resolveDimExpr(d, params.reportTimezone));
  if (exprs.some((expr) => expr === null)) return [];

  const built = buildWhereClause({
    since: params.since,
    until: params.until,
    filters: params.filters,
    sourceKind: params.sourceKind,
  });
  if (built.empty) return [];

  const dimSelect = exprs.map((expr, i) => `${expr} AS d${i}`).join(",\n  ");
  const dimAliases = exprs.map((_, i) => `d${i}`);
  const groupBy = built.isAuto ? [...dimAliases, "source_kind"].join(", ") : dimAliases.join(", ");
  const sourceCol = built.isAuto ? "source_kind,\n  " : "";
  const limitClause = built.isAuto ? "" : buildGroupPagination(params.limit, params.offset);
  const sql = `
SELECT
  ${dimSelect},
  ${sourceCol}${WEIGHTED_SELECT_SQL}
FROM rum_vitals_hourly
WHERE ${built.whereSql}
GROUP BY ${groupBy}
HAVING SUM(CASE WHEN samples > 0 THEN samples ELSE 0 END) > 0
   AND (
     SUM(CASE WHEN ttfb_p50_ms IS NOT NULL AND samples > 0 THEN samples ELSE 0 END) > 0
     OR SUM(CASE WHEN ttfb_p75_ms IS NOT NULL AND samples > 0 THEN samples ELSE 0 END) > 0
     OR SUM(CASE WHEN lcp_p75_ms IS NOT NULL AND samples > 0 THEN samples ELSE 0 END) > 0
     OR SUM(CASE WHEN cls_p75 IS NOT NULL AND samples > 0 THEN samples ELSE 0 END) > 0
     OR SUM(CASE WHEN inp_p75_ms IS NOT NULL AND samples > 0 THEN samples ELSE 0 END) > 0
     OR SUM(CASE WHEN fcp_p75_ms IS NOT NULL AND samples > 0 THEN samples ELSE 0 END) > 0
   )
ORDER BY rum_samples DESC, ${dimAliases.join(", ")}${limitClause}`;
  const rows = await queryAll<Record<string, unknown>>(db, sql, built.params);

  const grouped = new Map<string, { key: Record<string, string>; lp?: RumVitalsMetrics; cf?: RumVitalsMetrics }>();
  for (const row of rows) {
    const metrics = mapMetricsRow(row);
    if (Object.keys(metrics).length === 0) continue;
    const keyObj: Record<string, string> = {};
    const tuple: string[] = [];
    params.dimensions.forEach((dim, i) => {
      const val = row[`d${i}`] == null ? "" : String(row[`d${i}`]);
      keyObj[dim] = val;
      tuple.push(val);
    });
    const mapKey = JSON.stringify(tuple);
    const entry = grouped.get(mapKey) ?? { key: keyObj };
    if (built.isAuto && row.source_kind === "lp_beacon") entry.lp = metrics;
    else entry.cf = metrics;
    grouped.set(mapKey, entry);
  }
  const out: RumGroupedRow[] = [];
  for (const entry of grouped.values()) {
    const metrics = pickPreferredMetrics(entry);
    if (Object.keys(metrics).length > 0) out.push({ key: entry.key, metrics });
  }
  if (!built.isAuto) return out;
  out.sort((a, b) => (b.metrics.rumSamples ?? 0) - (a.metrics.rumSamples ?? 0));
  return paginateAutoRows(out, params.limit, params.offset);
}
