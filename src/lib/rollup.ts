// rollup.ts —— AE 点击 → D1 多维小时汇总（M5）。
// 设计要点（见 docs/m5-rollup-plan.md）：
//   - 计算发生在 Worker（同时持有 ANALYTICS_SQL 与 DB binding），不存「D 侧单独算」的可能；
//   - 每次只汇总**完整小时**，按 10 维 GROUP BY，UPSERT 到 click_stats_hourly（键=小时+全维度，幂等）；
//   - 重跑同一小时只覆盖计数，因此可以每小时重算最近 N 小时以吸收 AE 迟到数据；
//   - AE 读取尽量避免：仅汇总任务 + 今天的实时查询走 AE，历史读取全部走 D1。
import type { Env } from "../types";
import { CLICK_AE_DATASETS, clickAeDataset, clickAeTable, type ClickAeDataset } from "./ae-dataset";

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

const RUN_SQL = `
INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(hour_utc) DO UPDATE SET rows = excluded.rows, ok = excluded.ok, error = excluded.error, updated_at = excluded.updated_at`;

const BATCH_SIZE = 50;

/** 整点 ISO 校验：只接受 `...:00:00.000Z`，避免汇总半个小时的窗口。 */
export function isHourISO(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(v) && !Number.isNaN(Date.parse(v));
}

export function hourRange(hourISO: string): { from: string; to: string } {
  return { from: hourISO, to: new Date(Date.parse(hourISO) + 3600_000).toISOString() };
}

async function writeRun(db: D1Database, result: RollupResult): Promise<void> {
  try {
    await db
      .prepare(RUN_SQL)
      .bind(result.hour, result.rows, result.ok ? 1 : 0, result.error ?? null, new Date().toISOString())
      .run();
  } catch {
    /* 观测表写失败不掩盖主任务结果 */
  }
}

/** 汇总一个完整小时：查 AE → 批量 UPSERT D1 → 记录运行结果。失败时记录 ok=0 后继续抛给调用方。 */
export async function rollupHour(
  env: Pick<Env, "ANALYTICS_SQL" | "DB"> & Partial<Pick<Env, "ENVIRONMENT">>,
  hourISO: string,
): Promise<RollupResult> {
  if (!isHourISO(hourISO)) throw new Error(`rollup hour must be整点 ISO, got ${hourISO}`);
  const { from, to } = hourRange(hourISO);
  const now = new Date().toISOString();
  try {
    const q = rollupQuery(from, to, clickAeDataset(env.ENVIRONMENT));
    const res = await env.ANALYTICS_SQL.query<Record<string, unknown>>({ query: q.sql, params: q.params });
    const rows = mapRollupRows(res?.data ?? []);
    const stmts = rows.map((r) =>
      env.DB.prepare(INSERT_SQL).bind(hourISO, ...ROLLUP_DIMS.map((d) => r[d]), r.clicks, r.uniques, now),
    );
    for (let i = 0; i < stmts.length; i += BATCH_SIZE) {
      await env.DB.batch(stmts.slice(i, i + BATCH_SIZE));
    }
    const result: RollupResult = { hour: hourISO, rows: rows.length, ok: true };
    await writeRun(env.DB, result);
    return result;
  } catch (e: any) {
    const result: RollupResult = { hour: hourISO, rows: 0, ok: false, error: String(e?.message || e).slice(0, 500) };
    await writeRun(env.DB, result);
    throw e;
  }
}

/** 按小时列表顺序汇总；单个小时失败不阻断后续小时（返回结果里带 ok=false）。 */
export async function runRollup(
  env: Pick<Env, "ANALYTICS_SQL" | "DB"> & Partial<Pick<Env, "ENVIRONMENT">>,
  hours: string[],
): Promise<RollupResult[]> {
  const out: RollupResult[] = [];
  for (const h of hours) {
    try {
      out.push(await rollupHour(env, h));
    } catch (e: any) {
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
