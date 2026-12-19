// rollup.ts —— AE 点击 → D1 多维小时汇总（M5）。
// 设计要点（见 docs/m5-rollup-plan.md）：
//   - 计算发生在 Worker（同时持有 ANALYTICS_SQL 与 DB binding），不存「D 侧单独算」的可能；
//   - 每次只汇总**完整小时**，按 10 维 GROUP BY，原子替换该小时的全部维度及成功标记；
//   - 重跑同一小时替换完整快照，因此可以每小时重算最近 N 小时以吸收 AE 迟到数据；
//   - AE 读取尽量避免：仅汇总任务 + 今天的实时查询走 AE，历史读取全部走 D1。
import type { Env } from "../types";
import { executeBatch, executeSql, prepareStmt, queryAll } from "../infra/db";
import {
  BLOCKED_INDEX_EXCLUSION,
  CLICK_AE_DATASETS,
  clickAeDataset,
  clickAeTable,
  type ClickAeDataset,
} from "./ae-dataset";

/** 汇总维度（顺序 = SQL 选择顺序 = D1 插入列顺序）。 */
export const ROLLUP_DIMS = [
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "subId",
  "country",
  "device",
  "os",
  "browser",
] as const;
export type RollupDim = (typeof ROLLUP_DIMS)[number];

/** 维度 → AE 列（白名单；禁拼接用户输入）。 */
const AE_COL: Record<RollupDim, string> = {
  campaignId: "index1",
  offerId: "blob2",
  flowId: "blob3",
  landingId: "blob4",
  sourceId: "blob5",
  subId: "blob13",
  country: "blob6",
  device: "blob7",
  os: "blob8",
  browser: "blob9",
};

/** 维度 → D1 列（白名单，与 migration 0005 一致）。 */
const D1_COL: Record<RollupDim, string> = {
  campaignId: "campaign_id",
  offerId: "offer_id",
  flowId: "flow_id",
  landingId: "landing_id",
  sourceId: "source_id",
  subId: "sub_id",
  country: "country",
  device: "device",
  os: "os",
  browser: "browser",
};

export interface RollupRow extends Record<RollupDim, string> {
  clicks: number;
  uniques: number;
}

export interface RollupResult {
  hour: string;
  rows: number;
  ok: boolean;
  error?: string;
}

/** AE 单小时聚合 SQL：只查 [from, until)，按 10 维 GROUP BY，Analytics SQL 自动采样加权。
 *  注意：Analytics SQL 方言不支持 COALESCE；空维度在 mapRollupRows 归一为 ''。 */
export function rollupQuery(
  fromISO: string,
  toISO: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): { sql: string; params: Record<string, string> } {
  const select = ROLLUP_DIMS.map((d) => `  ${AE_COL[d]} AS ${d}`).join(",\n");
  const groupBy = ROLLUP_DIMS.map((d) => AE_COL[d]).join(", ");
  const sql = `
SELECT
${select},
  COUNT()               AS clicks,
  SUM(double1)          AS uniques
FROM ${clickAeTable(dataset)}
WHERE timestamp >= $from
  AND timestamp < $until
  AND ${BLOCKED_INDEX_EXCLUSION}
GROUP BY ${groupBy}
LIMIT 10000`;
  return { sql, params: { from: fromISO, until: toISO } };
}

/** 归一化 AE 行：所有维度转字符串（null → ''），计数转 number。 */
export function mapRollupRows(rows: unknown[]): RollupRow[] {
  return rows.map((raw: any) => {
    const out: any = {};
    for (const d of ROLLUP_DIMS) out[d] = raw?.[d] == null ? "" : String(raw[d]);
    out.clicks = Number(raw?.clicks) || 0;
    out.uniques = Number(raw?.uniques) || 0;
    return out as RollupRow;
  });
}

const INSERT_SQL = `
INSERT INTO click_stats_hourly (
  hour_utc, ${ROLLUP_DIMS.map((d) => D1_COL[d]).join(", ")}, clicks, uniques, updated_at
) VALUES (${Array.from({ length: ROLLUP_DIMS.length + 4 }, () => "?").join(", ")})
ON CONFLICT(hour_utc, ${ROLLUP_DIMS.map((d) => D1_COL[d]).join(", ")})
DO UPDATE SET clicks = excluded.clicks, uniques = excluded.uniques, updated_at = excluded.updated_at`;

const EXISTING_HOUR_SQL = `
SELECT ${ROLLUP_DIMS.map((d) => `${D1_COL[d]} AS ${d}`).join(", ")}, clicks, uniques
FROM click_stats_hourly
WHERE hour_utc = ?`;

const DELETE_TUPLE_SQL = `
DELETE FROM click_stats_hourly
WHERE hour_utc = ? AND ${ROLLUP_DIMS.map((d) => `${D1_COL[d]} = ?`).join(" AND ")}`;

function rollupTupleKey(row: Pick<RollupRow, RollupDim>): string {
  return JSON.stringify(ROLLUP_DIMS.map((dim) => row[dim]));
}

const RUN_SQL = `
INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(hour_utc) DO UPDATE SET rows = excluded.rows, ok = excluded.ok, error = excluded.error, updated_at = excluded.updated_at`;

/** 整点 ISO 校验：只接受 `...:00:00.000Z`，避免汇总半个小时的窗口。 */
export function isHourISO(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(v) && !Number.isNaN(Date.parse(v));
}

export function hourRange(hourISO: string): { from: string; to: string } {
  return { from: hourISO, to: new Date(Date.parse(hourISO) + 3600_000).toISOString() };
}

async function writeRun(db: D1Database, result: RollupResult): Promise<void> {
  try {
    await executeSql(db, RUN_SQL, [
      result.hour,
      result.rows,
      result.ok ? 1 : 0,
      result.error ?? null,
      new Date().toISOString(),
    ]);
  } catch {
    /* 观测表写失败不掩盖主任务结果 */
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error("rollup aborted");
}

const MAX_ROLLUP_QUERIES = 31;
const MIN_ROLLUP_WINDOW_MS = 1000;
/** Split overflowing windows, then merge complete tuples before publishing any hour rows. */
async function completeHourRows(
  env: Pick<Env, "ANALYTICS_SQL"> & Partial<Pick<Env, "ENVIRONMENT">>,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<RollupRow[]> {
  let queries = 0;
  const merged = new Map<string, RollupRow>();
  const visit = async (start: number, end: number): Promise<void> => {
    throwIfAborted(signal);
    if (++queries > MAX_ROLLUP_QUERIES) throw new Error("rollup incomplete: query budget exhausted");
    const q = rollupQuery(new Date(start).toISOString(), new Date(end).toISOString(), clickAeDataset(env.ENVIRONMENT));
    const res = await env.ANALYTICS_SQL.query<Record<string, unknown>>({ query: q.sql, params: q.params });
    throwIfAborted(signal);
    if (!Array.isArray(res?.data)) throw new Error("rollup incomplete: missing Analytics SQL data");
    if (res.data.length >= 10000) {
      if (end - start <= MIN_ROLLUP_WINDOW_MS) throw new Error("rollup incomplete: saturated minimum time window");
      const middle = start + Math.floor((end - start) / 2);
      await visit(start, middle);
      await visit(middle, end);
      return;
    }
    for (const row of mapRollupRows(res.data)) {
      const key = JSON.stringify(ROLLUP_DIMS.map((dim) => row[dim]));
      const previous = merged.get(key);
      merged.set(
        key,
        previous ? { ...row, clicks: previous.clicks + row.clicks, uniques: previous.uniques + row.uniques } : row,
      );
    }
  };
  await visit(Date.parse(from), Date.parse(to));
  return [...merged.values()];
}

/** 查完 AE 后在一个 D1 事务发布整小时（增量 upsert + 仅删消失行）。失败保留旧快照并记录 ok=0，交由调用方重试。 */
export async function rollupHour(
  env: Pick<Env, "ANALYTICS_SQL" | "DB"> & Partial<Pick<Env, "ENVIRONMENT">>,
  hourISO: string,
  opts: { signal?: AbortSignal } = {},
): Promise<RollupResult> {
  throwIfAborted(opts.signal);
  if (!isHourISO(hourISO)) throw new Error(`rollup hour must be整点 ISO, got ${hourISO}`);
  const { from, to } = hourRange(hourISO);
  const now = new Date().toISOString();
  try {
    const [rows, existingRaw] = await Promise.all([
      completeHourRows(env, from, to, opts.signal),
      queryAll<Record<string, unknown>>(env.DB, EXISTING_HOUR_SQL, [hourISO]),
    ]);
    throwIfAborted(opts.signal);
    const existingByKey = new Map<string, RollupRow>();
    for (const row of mapRollupRows(existingRaw)) {
      existingByKey.set(rollupTupleKey(row), row);
    }

    const statements: D1PreparedStatement[] = [];
    const seenKeys = new Set<string>();

    for (const r of rows) {
      const key = rollupTupleKey(r);
      seenKeys.add(key);
      const prev = existingByKey.get(key);
      if (prev && prev.clicks === r.clicks && prev.uniques === r.uniques) continue;
      statements.push(
        prepareStmt(env.DB, INSERT_SQL, [hourISO, ...ROLLUP_DIMS.map((d) => r[d]), r.clicks, r.uniques, now]),
      );
    }

    for (const [key, prev] of existingByKey) {
      if (seenKeys.has(key)) continue;
      statements.push(prepareStmt(env.DB, DELETE_TUPLE_SQL, [hourISO, ...ROLLUP_DIMS.map((d) => prev[d])]));
    }

    statements.push(prepareStmt(env.DB, RUN_SQL, [hourISO, rows.length, 1, null, now]));

    // D1 batch is one transaction: a later upsert/delete or the success marker failing
    // rolls back all changes in this batch. Never split this commit.
    // Each row statement has <= 14 bindings (< D1's 100); the entire batch is subject
    // to D1's 30-second timeout, which must fail the whole hour rather than publish part.
    await executeBatch(env.DB, statements);
    const result: RollupResult = { hour: hourISO, rows: rows.length, ok: true };
    return result;
  } catch (e: any) {
    const result: RollupResult = { hour: hourISO, rows: 0, ok: false, error: String(e?.message || e).slice(0, 500) };
    await writeRun(env.DB, result);
    throw e;
  }
}

/** 按小时列表顺序汇总；单个小时失败不阻断后续小时（返回结果里带 ok=false）；signal 取消时立即中止。 */
export async function runRollup(
  env: Pick<Env, "ANALYTICS_SQL" | "DB"> & Partial<Pick<Env, "ENVIRONMENT">>,
  hours: string[],
  opts: { signal?: AbortSignal } = {},
): Promise<RollupResult[]> {
  const out: RollupResult[] = [];
  for (const h of hours) {
    throwIfAborted(opts.signal);
    try {
      out.push(await rollupHour(env, h, opts));
    } catch (e: any) {
      if (opts.signal?.aborted) throw e;
      out.push({ hour: h, rows: 0, ok: false, error: String(e?.message || e).slice(0, 500) });
    }
  }
  return out;
}

/** 生成「最近 count 个完整小时」的整点列表（UTC），按时间升序。now 可注入。 */
export function recentCompleteHours(nowMs: number, count: number): string[] {
  const currentHourStart = Math.floor(nowMs / 3600_000) * 3600_000;
  const out: string[] = [];
  for (let i = count; i >= 1; i--) out.push(new Date(currentHourStart - i * 3600_000).toISOString());
  return out;
}

/** 查询最近失败的整点小时（ok = 0），默认最多 6 条，返回按时间升序排列的合法整点 ISO。 */
export async function failedRollupHours(
  db: D1Database,
  opts: { limit?: number; sinceISO?: string } = {},
): Promise<string[]> {
  const limit = Math.max(0, Math.floor(opts.limit ?? 6));
  if (limit === 0) return [];
  const bindings: unknown[] = [];
  let sql = "SELECT hour_utc FROM rollup_runs WHERE ok = 0 AND hour_utc LIKE '%:00:00.000Z'";
  if (opts.sinceISO) {
    sql += " AND hour_utc >= ?";
    bindings.push(opts.sinceISO);
  }
  sql += " ORDER BY hour_utc DESC LIMIT ?";
  bindings.push(limit);

  const rows = await queryAll<{ hour_utc?: unknown }>(db, sql, bindings);
  return rows
    .map((r) => (typeof r?.hour_utc === "string" ? r.hour_utc : ""))
    .filter((h) => isHourISO(h))
    .sort();
}

/** 合并最近完整小时与失败补算小时：去重、按时间升序，并限制单次 Cron 最多处理 maxTotal 小时以保护 D1/CPU 预算。 */
export function mergeRollupHours(
  recentHours: readonly string[],
  failedHours: readonly string[],
  maxTotal = 9,
): string[] {
  const cap = Math.max(0, Math.floor(maxTotal));
  if (cap === 0) return [];
  const uniqueRecent = Array.from(new Set(recentHours)).sort();
  if (uniqueRecent.length >= cap) return uniqueRecent.slice(-cap);
  const seen = new Set(uniqueRecent);
  const extraFailed = Array.from(new Set(failedHours))
    .filter((h) => !seen.has(h))
    .sort()
    .slice(0, cap - uniqueRecent.length);
  return [...uniqueRecent, ...extraFailed].sort();
}
