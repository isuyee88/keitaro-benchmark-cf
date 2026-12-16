// stats-range.ts —— M5 历史 + 今天的分层读取（D1 为主，AE 只补今天）。
// 规则（docs/m5-rollup-plan.md §3）：
//   - 区间完全在今天之前 → 只读 D1 click_stats_hourly（永久保留，可查 >90 天）；
//   - 区间完全在今天之内 → 只读 AE（KV 缓存 5 分钟）；
//   - 跨今天 → D1 [from, 今天起点) + AE [今天起点, to) 按维度键合并求和。
// 「今天」= Asia/Shanghai 的 00:00（UTC+8）。D1 侧只覆盖已汇总的完整小时，coverage 字段如实暴露缺口。
import { RUM_SHARED_DIMENSIONS } from "../../shared/report-capabilities";
import type { RumVitalsMetrics } from "../../shared/rum-contract";
import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import {
  DIM_D1_COL,
  DIMS,
  dimensionRangeQuery,
  mapDimensionRows,
  queryReport,
  type Dim,
  type ReportRow,
} from "./report";
import { loadRumVitalsGrouped } from "./rum-vitals-query";
import { startOfReportDay } from "./time";
import { clickAeDataset } from "./ae-dataset";
import { AE_RETENTION_DAYS } from "./reconciliation";

export interface RangeTotals extends RumVitalsMetrics {
  value: string;
  clicks: number;
  uniques: number;
}

export interface Coverage {
  hours: number; // 区间应覆盖的完整小时数
  rolled: number; // 已有 ok=1 汇总记录的小时数
  complete: boolean;
}

export type RangeSource = "d1" | "ae" | "d1+ae";

export interface RangeQueryOptions {
  limit?: number;
  offset?: number;
}

function normalizePagination(opts?: RangeQueryOptions): { limit: number; offset: number } {
  const rawLimit = opts?.limit;
  const rawOffset = opts?.offset;
  const limit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit) ? Math.min(2000, Math.max(1, Math.trunc(rawLimit))) : 200;
  const offset = typeof rawOffset === "number" && Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
  return { limit, offset };
}

/** D1 维度聚合 SQL（列名来自白名单）。 */
export function d1DimensionQuery(
  dim: Dim,
  fromISO: string,
  toISO: string,
  opts?: RangeQueryOptions,
): { sql: string; params: string[] } | null {
  const col = DIM_D1_COL[dim];
  // sub_id_N 等 D1 未物化的维度：跳过 D1 历史段（由 AE 段提供），不产生 SQL。
  if (!col) return null;
  const { limit, offset } = normalizePagination(opts);
  const offsetClause = offset > 0 ? `\nOFFSET ${offset}` : "";
  const sql = `
SELECT
  ${col}            AS dim_value,
  SUM(clicks)       AS clicks,
  SUM(uniques)      AS uniques
FROM click_stats_hourly
WHERE hour_utc >= ?
  AND hour_utc < ?
GROUP BY ${col}
ORDER BY clicks DESC
LIMIT ${limit + 1}${offsetClause}`;
  return { sql, params: [fromISO, toISO] };
}

export function mapTotals(rows: unknown[]): RangeTotals[] {
  return rows.map((r: any) => ({
    value: r?.dim_value == null ? "" : String(r.dim_value),
    clicks: Number(r?.clicks) || 0,
    uniques: Number(r?.uniques) || 0,
  }));
}

/** AE 范围聚合 → 统一 RangeTotals（维度值取该维度别名）。 */
export function mapAeTotals(rows: ReportRow[], dim: Dim): RangeTotals[] {
  return rows.map((r: any) => ({
    value: r?.[dim] == null ? "" : String(r[dim]),
    clicks: Number(r?.clicks) || 0,
    uniques: Number(r?.uniques) || 0,
  }));
}

export async function queryD1Totals(
  db: D1Database,
  dim: Dim,
  fromISO: string,
  toISO: string,
  opts?: RangeQueryOptions,
): Promise<RangeTotals[]> {
  const q = d1DimensionQuery(dim, fromISO, toISO, opts);
  if (!q) return []; // sub_id_N 等 D1 未物化维度：历史段为空，交由 AE 段。
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return mapTotals(rows);
}

/** 汇总覆盖率：应覆盖小时 vs rollup_runs 中成功记录数（含 0 点击小时）。 */
export async function rangeCoverage(db: D1Database, fromISO: string, toISO: string): Promise<Coverage> {
  const hours = Math.max(0, Math.round((Date.parse(toISO) - Date.parse(fromISO)) / 3600_000));
  if (hours === 0) return { hours: 0, rolled: 0, complete: true };
  const row = await queryOne<{ c: number | string }>(
    db,
    "SELECT COUNT(*) AS c FROM rollup_runs WHERE hour_utc >= ? AND hour_utc < ? AND ok = 1",
    [fromISO, toISO],
  );
  const rolled = Number(row?.c) || 0;
  return { hours, rolled, complete: rolled >= hours };
}

function mergeAllTotals(a: RangeTotals[], b: RangeTotals[]): RangeTotals[] {
  const m = new Map<string, RangeTotals>();
  for (const r of [...a, ...b]) {
    const cur = m.get(r.value);
    if (cur) {
      cur.clicks += r.clicks;
      cur.uniques += r.uniques;
    } else {
      m.set(r.value, { ...r });
    }
  }
  return [...m.values()].sort((x, y) => y.clicks - x.clicks);
}

/** 按维度键合并两段（D1 历史 + AE 今天），求和后按 clicks 降序、按分页窗口截取。 */
export function mergeTotals(a: RangeTotals[], b: RangeTotals[], opts?: RangeQueryOptions): RangeTotals[] {
  const { limit, offset } = normalizePagination(opts);
  return mergeAllTotals(a, b).slice(offset, offset + limit);
}

/**
 * 分层范围读取。nowMs 可注入以便测试「今天」边界。
 * D1 段终点 = 今天起点（整点）；AE 段起点 = 今天起点。
 */
/**
 * AE 保留期截断披露（与 /over、/group 的 coverage.truncated 同语义，供 /range 透传）。
 * 仅对无 D1 历史列的维度在窗口早于 AE 90 天保留时置 truncated=true；其余分支不输出。
 */
export interface AeRetentionDisclosure {
  truncated: true; // 仅截断时输出；否则整个字段缺省
  retentionDays: number;
}

type DimensionRangeResult = {
  rows: RangeTotals[];
  source: RangeSource;
  coverage: Coverage;
  hasMore: boolean;
  retention?: AeRetentionDisclosure;
};

/** 无 D1 历史列维度：全程 AE 读，截断到 AE 保留期并披露 truncated。 */
async function readAeRetentionRange(
  env: Pick<Env, "DB" | "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  dim: Dim,
  fromISO: string,
  toISO: string,
  nowMs: number,
  limit: number,
  offset: number,
): Promise<DimensionRangeResult> {
  const retentionStartMs = nowMs - AE_RETENTION_DAYS * 86_400_000;
  const truncatedRetention = Date.parse(fromISO) < retentionStartMs;
  const aeFrom = truncatedRetention ? new Date(retentionStartMs).toISOString() : fromISO;
  const rows =
    Date.parse(aeFrom) < Date.parse(toISO)
      ? mapDimensionRows(
          await queryReport<Record<string, unknown>>(
            env.ANALYTICS_SQL,
            dimensionRangeQuery(dim, aeFrom, toISO, undefined, { limit, offset }, clickAeDataset(env.ENVIRONMENT)),
          ),
          dim,
        )
      : [];
  const mapped = mapAeTotals(rows, dim);
  const hasMore = mapped.length > limit;
  return {
    rows: hasMore ? mapped.slice(0, limit) : mapped,
    source: "ae",
    coverage: { hours: 0, rolled: 0, complete: !truncatedRetention },
    hasMore,
    ...(truncatedRetention ? { retention: { truncated: true, retentionDays: AE_RETENTION_DAYS } } : {}),
  };
}

/** 完全在今天之前：D1 永久历史段。 */
async function readD1OnlyRange(
  env: Pick<Env, "DB" | "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  dim: Dim,
  fromISO: string,
  toISO: string,
  limit: number,
  offset: number,
): Promise<DimensionRangeResult> {
  const fetched = await queryD1Totals(env.DB, dim, fromISO, toISO, { limit, offset });
  const hasMore = fetched.length > limit;
  return {
    rows: hasMore ? fetched.slice(0, limit) : fetched,
    source: "d1",
    coverage: await rangeCoverage(env.DB, fromISO, toISO),
    hasMore,
  };
}

/** 完全在今天之内：AE 实时段（外层 KV 5 分钟缓存）。 */
async function readAeTodayRange(
  env: Pick<Env, "DB" | "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  dim: Dim,
  fromISO: string,
  toISO: string,
  limit: number,
  offset: number,
): Promise<DimensionRangeResult> {
  const rows = mapDimensionRows(
    await queryReport<Record<string, unknown>>(
      env.ANALYTICS_SQL,
      dimensionRangeQuery(dim, fromISO, toISO, undefined, { limit, offset }, clickAeDataset(env.ENVIRONMENT)),
    ),
    dim,
  );
  const mapped = mapAeTotals(rows, dim);
  const hasMore = mapped.length > limit;
  return {
    rows: hasMore ? mapped.slice(0, limit) : mapped,
    source: "ae",
    coverage: { hours: 0, rolled: 0, complete: true },
    hasMore,
  };
}

/** 跨今天：D1 历史段 + AE 今天段，2 段合并去重；每段多取 offset+limit+1（上限 2000）。 */
async function readCrossDayRange(
  env: Pick<Env, "DB" | "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  dim: Dim,
  fromISO: string,
  toISO: string,
  dayStart: string,
  limit: number,
  offset: number,
): Promise<DimensionRangeResult> {
  const fetchLimit = Math.min(2000, offset + limit + 1);
  const [d1, aeRows] = await Promise.all([
    queryD1Totals(env.DB, dim, fromISO, dayStart, { limit: fetchLimit, offset: 0 }),
    queryReport<Record<string, unknown>>(
      env.ANALYTICS_SQL,
      dimensionRangeQuery(
        dim,
        dayStart,
        toISO,
        undefined,
        { limit: fetchLimit, offset: 0 },
        clickAeDataset(env.ENVIRONMENT),
      ),
    ),
  ]);
  const coverage = await rangeCoverage(env.DB, fromISO, dayStart);
  const merged = mergeAllTotals(d1, mapAeTotals(mapDimensionRows(aeRows, dim), dim));
  const hasMore = merged.length > offset + limit;
  return { rows: merged.slice(offset, offset + limit), source: "d1+ae", coverage, hasMore };
}

async function mergeRumIntoRangeTotals(
  db: D1Database | undefined,
  dim: Dim,
  fromISO: string,
  toISO: string,
  rows: RangeTotals[],
): Promise<RangeTotals[]> {
  if (!db || typeof (db as Partial<D1Database>).prepare !== "function") return rows;
  if (!RUM_SHARED_DIMENSIONS.has(dim) || rows.length === 0) return rows;
  const rumRows = await loadRumVitalsGrouped(db, {
    since: fromISO,
    until: toISO,
    dimensions: [dim],
  });
  if (rumRows.length === 0) return rows;
  const byId = new Map(rumRows.map((r) => [r.key[dim] ?? "", r.metrics]));
  return rows.map((row) => {
    const rum = byId.get(row.value);
    return rum ? { ...row, ...rum } : row;
  });
}

export async function dimensionRange(
  env: Pick<Env, "DB" | "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  dim: Dim,
  fromISO: string,
  toISO: string,
  nowMs = Date.now(),
  reportTimezone = "Asia/Shanghai",
  opts?: RangeQueryOptions,
): Promise<DimensionRangeResult> {
  const from = Date.parse(fromISO);
  const to = Date.parse(toISO);
  if (!DIMS.includes(dim)) throw new Error(`unsupported dim: ${dim}`);
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) throw new Error("invalid range");
  const { limit, offset } = normalizePagination(opts);

  // Dimensions not materialized in click_stats_hourly (sub_id_1..10) have no D1 history: read the whole range from
  // AE, clamped to AE retention. A start older than retention is reported as incomplete coverage + the same AE
  // retention truncation disclosure as /over & /group, never dropped silently.
  if (!DIM_D1_COL[dim]) return readAeRetentionRange(env, dim, fromISO, toISO, nowMs, limit, offset);

  const dayStart = startOfReportDay(nowMs, reportTimezone);
  const dayStartMs = Date.parse(dayStart);

  const result =
    to <= dayStartMs
      ? await readD1OnlyRange(env, dim, fromISO, toISO, limit, offset)
      : from >= dayStartMs
        ? await readAeTodayRange(env, dim, fromISO, toISO, limit, offset)
        : await readCrossDayRange(env, dim, fromISO, toISO, dayStart, limit, offset);

  return {
    ...result,
    rows: await mergeRumIntoRangeTotals(env.DB, dim, fromISO, toISO, result.rows),
  };
}
