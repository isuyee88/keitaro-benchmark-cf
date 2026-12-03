// stats-range.ts —— M5 历史 + 今天的分层读取（D1 为主，AE 只补今天）。
// 规则（docs/m5-rollup-plan.md §3）：
//   - 区间完全在今天之前 → 只读 D1 click_stats_hourly（永久保留，可查 >90 天）；
//   - 区间完全在今天之内 → 只读 AE（KV 缓存 5 分钟）；
//   - 跨今天 → D1 [from, 今天起点) + AE [今天起点, to) 按维度键合并求和。
// 「今天」= Asia/Shanghai 的 00:00（UTC+8）。D1 侧只覆盖已汇总的完整小时，coverage 字段如实暴露缺口。
import type { Env } from "../types";
import {
  DIM_D1_COL,
  DIMS,
  dimensionRangeQuery,
  mapDimensionRows,
  queryReport,
  type Dim,
  type ReportRow,
} from "./report";
import { startOfReportDay } from "./time";
import { clickAeDataset } from "./ae-dataset";
import { AE_RETENTION_DAYS } from "./reconciliation";

export interface RangeTotals {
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

/** D1 维度聚合 SQL（列名来自白名单）。 */
export function d1DimensionQuery(dim: Dim, fromISO: string, toISO: string): { sql: string; params: string[] } | null {
  const col = DIM_D1_COL[dim];
  // sub_id_N 等 D1 未物化的维度：跳过 D1 历史段（由 AE 段提供），不产生 SQL。
  if (!col) return null;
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
LIMIT 200`;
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

export async function queryD1Totals(db: D1Database, dim: Dim, fromISO: string, toISO: string): Promise<RangeTotals[]> {
  const q = d1DimensionQuery(dim, fromISO, toISO);
  if (!q) return []; // sub_id_N 等 D1 未物化维度：历史段为空，交由 AE 段。
  const res = await db
    .prepare(q.sql)
    .bind(...q.params)
    .all();
  return mapTotals(res?.results ?? []);
}

/** 汇总覆盖率：应覆盖小时 vs rollup_runs 中成功记录数（含 0 点击小时）。 */
export async function rangeCoverage(db: D1Database, fromISO: string, toISO: string): Promise<Coverage> {
  const hours = Math.max(0, Math.round((Date.parse(toISO) - Date.parse(fromISO)) / 3600_000));
  if (hours === 0) return { hours: 0, rolled: 0, complete: true };
  const row = await db
    .prepare("SELECT COUNT(*) AS c FROM rollup_runs WHERE hour_utc >= ? AND hour_utc < ? AND ok = 1")
    .bind(fromISO, toISO)
    .first<{ c: number | string }>();
  const rolled = Number(row?.c) || 0;
  return { hours, rolled, complete: rolled >= hours };
}

/** 按维度键合并两段（D1 历史 + AE 今天），求和后按 clicks 降序、截 200。 */
export function mergeTotals(a: RangeTotals[], b: RangeTotals[]): RangeTotals[] {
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
  return [...m.values()].sort((x, y) => y.clicks - x.clicks).slice(0, 200);
}

/**
 * 分层范围读取。nowMs 可注入以便测试「今天」边界。
 * D1 段终点 = 今天起点（整点）；AE 段起点 = 今天起点。
 */
export async function dimensionRange(
  env: Pick<Env, "DB" | "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  dim: Dim,
  fromISO: string,
  toISO: string,
  nowMs = Date.now(),
  reportTimezone = "Asia/Shanghai",
): Promise<{ rows: RangeTotals[]; source: RangeSource; coverage: Coverage }> {
  const from = Date.parse(fromISO);
  const to = Date.parse(toISO);
  if (!DIMS.includes(dim)) throw new Error(`unsupported dim: ${dim}`);
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) throw new Error("invalid range");

  // Dimensions not materialized in click_stats_hourly (sub_id_1..10) have no D1 history: read the whole range from
  // AE, clamped to AE retention. A start older than retention is reported as incomplete coverage, never dropped silently.
  if (!DIM_D1_COL[dim]) {
    const retentionStartMs = nowMs - AE_RETENTION_DAYS * 86_400_000;
    const aeFrom = from < retentionStartMs ? new Date(retentionStartMs).toISOString() : fromISO;
    const rows =
      Date.parse(aeFrom) < to
        ? mapDimensionRows(
            await queryReport<Record<string, unknown>>(
              env.ANALYTICS_SQL,
              dimensionRangeQuery(dim, aeFrom, toISO, undefined, undefined, clickAeDataset(env.ENVIRONMENT)),
            ),
            dim,
          )
        : [];
    return {
      rows: mapAeTotals(rows, dim),
      source: "ae",
      coverage: { hours: 0, rolled: 0, complete: from >= retentionStartMs },
    };
  }

  const dayStart = startOfReportDay(nowMs, reportTimezone);
  const dayStartMs = Date.parse(dayStart);

  // 完全在今天之前：D1 only（永久历史）
  if (to <= dayStartMs) {
    const rows = await queryD1Totals(env.DB, dim, fromISO, toISO);
    return { rows, source: "d1", coverage: await rangeCoverage(env.DB, fromISO, toISO) };
  }

  // 完全在今天之内：AE only（实时，外层 KV 5 分钟缓存）
  if (from >= dayStartMs) {
    const rows = mapDimensionRows(
      await queryReport<Record<string, unknown>>(
        env.ANALYTICS_SQL,
        dimensionRangeQuery(dim, fromISO, toISO, undefined, undefined, clickAeDataset(env.ENVIRONMENT)),
      ),
      dim,
    );
    return { rows: mapAeTotals(rows, dim), source: "ae", coverage: { hours: 0, rolled: 0, complete: true } };
  }

  // 跨今天：D1 历史段 + AE 今天段
  const [d1, aeRows] = await Promise.all([
    queryD1Totals(env.DB, dim, fromISO, dayStart),
    queryReport<Record<string, unknown>>(
      env.ANALYTICS_SQL,
      dimensionRangeQuery(dim, dayStart, toISO, undefined, undefined, clickAeDataset(env.ENVIRONMENT)),
    ),
  ]);
  const coverage = await rangeCoverage(env.DB, fromISO, dayStart);
  return { rows: mergeTotals(d1, mapAeTotals(mapDimensionRows(aeRows, dim), dim)), source: "d1+ae", coverage };
}
