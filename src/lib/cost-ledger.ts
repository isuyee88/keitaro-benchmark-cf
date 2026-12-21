// cost-ledger.ts —— #135 成本回写账本存储（migration 0054；#1193 F11 起 cpv 写 migration 0088 的 v2 表）。
// 幂等键 = basis_fingerprint（costWritebackFingerprint），PRIMARY KEY 即 UNIQUE：
// 同 scope 同口径重复写入天然被去重（INSERT OR IGNORE → inserted=false，不重复累加）。
// 与 cost-writeback.ts / admin_logs.entity_id 严格同一指纹契约，不建第二套。
// entity_id 仅为文档化/检索用的 scope 复合标识，不参与幂等。
// #1193 F11：0054 的 CHECK 仅允许 cpc/cpm/cpa/fixed，cpv 写 v2 表；读路径 UNION 两表，旧数据零迁移。
import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import type { CostWritebackResolution } from "./cost-writeback";

export interface CostLedgerRow {
  basisFingerprint: string;
  entityType: string;
  entityId: string;
  periodFrom: string;
  periodUntil: string | null;
  operator: string;
  source: "auto_param" | "static" | "explicit";
  basisModel: string;
  basisStaticCost: number;
  basisCostAuto: boolean;
  skipBotCost: boolean;
  filtersJson: string | null;
  clicksCount: number;
  totalOriginal: number;
  totalCorrected: number;
  excludedBotsCount: number;
  explicitAppliedCount: number;
  correctionsJson: string;
  aggregatedJson: string;
  auditLogFingerprint: string;
  createdAt: string;
  updatedAt: string;
}

/** scope 复合标识（from/until/filters 摘要）——文档化检索键，非幂等契约。 */
export function costScopeEntityId(
  fromISO: string,
  untilISO: string | undefined,
  filters?: Record<string, string>,
): string {
  const canonical = JSON.stringify({
    from: fromISO,
    until: untilISO ?? null,
    filters: filters ?? null,
  });
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `scope:${(h >>> 0).toString(16)}`;
}

/** #1193 F8：单行账本 corrections_json 最多保留 100 条明细样本，防止单行膨胀至 ~600KB。 */
export const MAX_COST_LEDGER_CORRECTIONS = 100;

/** 截断 corrections 明细样本；汇总金额、点击数与 aggregated_json 仍由全量结果推导。 */
export function serializeCorrectionsBounded(corrections: readonly unknown[]): string {
  const sample =
    corrections.length > MAX_COST_LEDGER_CORRECTIONS ? corrections.slice(0, MAX_COST_LEDGER_CORRECTIONS) : corrections;
  return JSON.stringify(sample);
}

/** 把一次确定求解结果投影为账本行（含逐点击 corrections 样本与 aggregated overlay 源）。 */
export function toCostLedgerRow(resolution: CostWritebackResolution, opts: { skipBotCost?: boolean }): CostLedgerRow {
  const r = resolution.request;
  const corrections = resolution.corrections;
  return {
    basisFingerprint: resolution.fingerprint,
    entityType: "cost_scope",
    entityId: costScopeEntityId(r.fromISO, r.untilISO, r.filters),
    periodFrom: r.fromISO,
    periodUntil: r.untilISO ?? null,
    operator: r.operator,
    source: r.source,
    basisModel: r.basis.model ?? "cpc",
    basisStaticCost: r.basis.staticCost ?? 0,
    basisCostAuto: r.basis.costAuto ?? false,
    skipBotCost: r.skipBotCost ?? opts.skipBotCost ?? false,
    filtersJson: r.filters ? JSON.stringify(r.filters) : null,
    // #1193：点击数由输入条目的真实点击量汇总（平台账单行携带 clicks），不再事后覆写。
    clicksCount: Number.isFinite(resolution.totalClicks) ? resolution.totalClicks : corrections.length,
    totalOriginal: resolution.totalOriginal,
    totalCorrected: resolution.totalCorrected,
    excludedBotsCount: corrections.filter((c) => c.excluded).length,
    explicitAppliedCount: corrections.filter((c) => c.source === "explicit").length,
    correctionsJson: serializeCorrectionsBounded(corrections),
    aggregatedJson: JSON.stringify(resolution.aggregated),
    auditLogFingerprint: resolution.fingerprint,
    createdAt: serializedNow(),
    updatedAt: serializedNow(),
  };
}

const COST_LEDGER_TABLE = "cost_writeback_ledger";
const COST_LEDGER_V2_TABLE = "cost_writeback_ledger_v2";
/** 0054 的 CHECK 无法容纳的模型（目前仅 cpv）写 v2 账本表；其余写 0054 原表。 */
export function costLedgerTableForModel(model: string): string {
  return model === "cpv" ? COST_LEDGER_V2_TABLE : COST_LEDGER_TABLE;
}

function serializedNow(): string {
  return new Date().toISOString();
}

/** 空 → 空串；否则 String。 */
const s = (v: unknown): string => (v == null ? "" : String(v));
/** 空 → null；否则 String（可空字段）。 */
const opt = (v: unknown): string | null => (v == null ? null : String(v));
/** 数字或 0。 */
const num = (v: unknown): number => Number(v) || 0;
/** 数字 === 1（布尔列）。 */
const flag = (v: unknown): boolean => Number(v) === 1;

function rowFromRecord(r: Record<string, unknown>): CostLedgerRow {
  return {
    basisFingerprint: s(r.basis_fingerprint),
    entityType: s(r.entity_type) || "cost_scope",
    entityId: s(r.entity_id),
    periodFrom: s(r.period_from),
    periodUntil: opt(r.period_until),
    operator: s(r.operator),
    source: (r.source as CostLedgerRow["source"]) ?? "static",
    basisModel: s(r.basis_model) || "cpc",
    basisStaticCost: num(r.basis_static_cost),
    basisCostAuto: flag(r.basis_cost_auto),
    skipBotCost: flag(r.skip_bot_cost),
    filtersJson: opt(r.filters_json),
    clicksCount: num(r.clicks_count),
    totalOriginal: num(r.total_original),
    totalCorrected: num(r.total_corrected),
    excludedBotsCount: num(r.excluded_bots_count),
    explicitAppliedCount: num(r.explicit_applied_count),
    correctionsJson: s(r.corrections_json) || "[]",
    aggregatedJson: s(r.aggregated_json) || "[]",
    auditLogFingerprint: s(r.audit_log_fingerprint),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

/** 幂等写入：PRIMARY KEY(basis_fingerprint) 冲突 → inserted=false（不重复累加）。 */
export async function insertCostLedgerRow(db: D1Database, row: CostLedgerRow): Promise<{ inserted: boolean }> {
  const table = costLedgerTableForModel(row.basisModel);
  const res = await executeSql(
    db,
    `INSERT OR IGNORE INTO ${table}
        (basis_fingerprint, entity_type, entity_id, period_from, period_until, operator, source,
         basis_model, basis_static_cost, basis_cost_auto, skip_bot_cost, filters_json,
         clicks_count, total_original, total_corrected, excluded_bots_count, explicit_applied_count,
         corrections_json, aggregated_json, audit_log_fingerprint)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      row.basisFingerprint,
      row.entityType,
      row.entityId,
      row.periodFrom,
      row.periodUntil,
      row.operator,
      row.source,
      row.basisModel,
      row.basisStaticCost,
      row.basisCostAuto ? 1 : 0,
      row.skipBotCost ? 1 : 0,
      row.filtersJson,
      row.clicksCount,
      row.totalOriginal,
      row.totalCorrected,
      row.excludedBotsCount,
      row.explicitAppliedCount,
      row.correctionsJson,
      row.aggregatedJson,
      row.auditLogFingerprint,
    ],
  );
  return { inserted: res.changes === 1 };
}

export async function getCostLedgerByFingerprint(db: D1Database, fingerprint: string): Promise<CostLedgerRow | null> {
  // #1193 F11：指纹唯一（含模型口径），先查 0054 原表，未命中再查 v2（cpv 行只可能在 v2）。
  for (const table of [COST_LEDGER_TABLE, COST_LEDGER_V2_TABLE]) {
    const r = await queryOne<Record<string, unknown>>(db, `SELECT * FROM ${table} WHERE basis_fingerprint = ?`, [
      fingerprint,
    ]);
    if (r) return rowFromRecord(r);
  }
  return null;
}

export async function listCostLedgers(
  db: D1Database,
  opts: { from?: string; until?: string; limit?: number } = {},
): Promise<CostLedgerRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.from) {
    // 左闭区间：ledger 区间右端（或无穷）须在查询起点之后 且 左端在查询终点之前 → 重叠。
    where.push("(period_until IS NULL OR period_until > ?)");
    params.push(opts.from);
  }
  if (opts.until) {
    where.push("(period_from <= ?)");
    params.push(opts.until);
  }
  const limit = opts.limit && Number.isInteger(opts.limit) && opts.limit > 0 ? Math.min(opts.limit, 1000) : 50;
  // #1193 F11：两表 UNION 后统一按时间倒序；同指纹不会同时存在于两表（按模型分流），
  // 即便未来出现重复，overlay 的「每 key 首次出现即采用」仍保证不重复累加。
  const ledgerRows = `SELECT * FROM ${COST_LEDGER_TABLE} UNION ALL SELECT * FROM ${COST_LEDGER_V2_TABLE}`;
  const sql = `SELECT * FROM (${ledgerRows})${where.length ? " WHERE " + where.join(" AND ") : ""}
    ORDER BY created_at DESC
    LIMIT ${limit}`;
  const rows = await queryAll<Record<string, unknown>>(db, sql, params);
  return rows.map(rowFromRecord);
}

/**
 * 报表 overlay：把与查询窗口重叠的账本行按「最新 run 每 key 取一次」聚合成 key→costCorrected。
 * 返回的对象由 withDerivedMetrics/applyCostCorrections 在共享成本边界应用一次（绝对设值），
 * 重复读取结果恒同，不重复累加。
 */
export async function loadLedgerOverlay(
  db: D1Database,
  opts: { fromISO?: string; untilISO?: string } = {},
): Promise<Record<string, number>> {
  const { fromISO, untilISO } = opts;
  const rows = await listCostLedgers(db, { from: fromISO, until: untilISO, limit: 1000 });
  const overlay: Record<string, number> = {};
  // rows 已按 created_at DESC（最新在前）；每 key 首次出现即采用（最新 run）。
  for (const row of rows) {
    const aggregated = parseAggregatedJson(row.aggregatedJson);
    for (const agg of aggregated) {
      if (!agg || typeof agg.key !== "string" || !Number.isFinite(agg.costCorrected)) continue;
      if (!(agg.key in overlay)) overlay[agg.key] = agg.costCorrected;
    }
  }
  return overlay;
}

function parseAggregatedJson(raw: string): Array<{ key: string; costCorrected: number }> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Array<{ key: string; costCorrected: number }>) : [];
  } catch {
    return [];
  }
}
