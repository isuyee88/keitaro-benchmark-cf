// retention.ts —— #663 C3 / #1185 D5+D12 高增长 D1 表保留策略：常量、只读 dry-run 审计与清理安全门禁。
// 只读审计：`auditRetentionDryRun` 仅 SELECT COUNT(*)，零删除零写入。
// 受控物理清理见 [retention-purge.ts](./retention-purge.ts)（默认 `RETENTION_PURGE_MODE=off`；
// apply 需 administrator + approvalRef + confirm:"PURGE"；cron 每日槽只读、绝不自动 DELETE）。
// 安全边界（AGENTS.md §6）：删除远端数据须逐次明确批准；自动化不得自动删除。
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { retentionDaysFromEnv } from "./env-tuning";

export const DEFAULT_RETENTION_DAYS = {
  admin_logs: 30,
  conversion_click_context: 90,
  conversion_status_history: 180,
  click_stats_hourly: 365,
} as const;

export type RetentionTable = keyof typeof DEFAULT_RETENTION_DAYS;

/** 白名单表 → 真实迁移时间列（禁拼接用户输入）。 */
export const RETENTION_TABLE_DATE_COL: Record<RetentionTable, string> = {
  admin_logs: "created_at",
  conversion_click_context: "captured_at",
  conversion_status_history: "observed_at",
  click_stats_hourly: "hour_utc",
};

export const RETENTION_TABLES = Object.keys(DEFAULT_RETENTION_DAYS) as RetentionTable[];

/** click_stats_hourly 为 WITHOUT ROWID 表：按完整主键（= 表本身）做有界删除，不能引用 rowid。 */
export const CLICK_STATS_PK_COLUMNS = [
  "hour_utc",
  "campaign_id",
  "offer_id",
  "flow_id",
  "landing_id",
  "source_id",
  "sub_id",
  "country",
  "device",
  "os",
  "browser",
] as const;

export type RetentionPurgeMode = "off" | "dry_run" | "apply";
export const RETENTION_PURGE_MODES: readonly RetentionPurgeMode[] = ["off", "dry_run", "apply"];
export const DEFAULT_RETENTION_PURGE_MODE: RetentionPurgeMode = "off";
/** apply 的二次确认字面量（与端点 body.confirm 比对）。 */
export const RETENTION_PURGE_CONFIRM = "PURGE";
export const RETENTION_PURGE_LIMITS = {
  batchSize: { default: 100, min: 1, max: 500 },
  maxBatches: { default: 20, min: 1, max: 100 },
  maxDurationMs: { default: 5_000, min: 100, max: 20_000 },
  approvalRefMaxLength: 200,
} as const;

export type RetentionPurgeEnv = Partial<
  Pick<
    Env,
    "RETENTION_ADMIN_LOGS_DAYS" | "RETENTION_CONTEXT_DAYS" | "RETENTION_STATUS_HISTORY_DAYS" | "RETENTION_ROLLUP_DAYS"
  >
> & { RETENTION_PURGE_MODE?: string };

export interface RetentionTableAudit {
  table: RetentionTable;
  dateColumn: string;
  retentionDays: number;
  cutoffISO: string;
  expiredCount: number;
}

export interface RetentionDryRunReport {
  checkedAt: string;
  totalExpired: number;
  tables: RetentionTableAudit[];
}

/** env `RETENTION_PURGE_MODE` 解析：缺省/非法值一律 fail-closed 为 off。 */
export function retentionPurgeModeFromEnv(env?: { RETENTION_PURGE_MODE?: string }): RetentionPurgeMode {
  const raw = String(env?.RETENTION_PURGE_MODE ?? "")
    .trim()
    .toLowerCase();
  return (RETENTION_PURGE_MODES as readonly string[]).includes(raw) ? (raw as RetentionPurgeMode) : "off";
}

/** 单表保留天数：显式覆盖（≥1 整数）优先，否则 env/默认值。清理与审计共用同一真源。 */
export function resolveRetentionDays(
  table: RetentionTable,
  override: Partial<Record<RetentionTable, number>> | undefined,
  env: RetentionPurgeEnv | undefined,
): number {
  const raw = override?.[table];
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
  return retentionDaysFromEnv(env)[table];
}

/** 过期行计数（只读）。 */
export async function countExpired(db: D1Database, table: RetentionTable, cutoffISO: string): Promise<number> {
  const row = await queryOne<{ expired: number | string }>(
    db,
    `SELECT COUNT(*) AS expired FROM ${table} WHERE ${RETENTION_TABLE_DATE_COL[table]} < ?`,
    [cutoffISO],
  );
  return Number(row?.expired) || 0;
}

/** 只读 dry-run 审计：零删除、零写入。 */
export async function auditRetentionDryRun(
  db: D1Database,
  opts: {
    nowMs?: number;
    retentionDays?: Partial<Record<RetentionTable, number>>;
    env?: Partial<
      Pick<
        Env,
        | "RETENTION_ADMIN_LOGS_DAYS"
        | "RETENTION_CONTEXT_DAYS"
        | "RETENTION_STATUS_HISTORY_DAYS"
        | "RETENTION_ROLLUP_DAYS"
      >
    >;
  } = {},
): Promise<RetentionDryRunReport> {
  const nowMs = opts.nowMs ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();
  const tables: RetentionTableAudit[] = [];
  for (const table of RETENTION_TABLES) {
    const retentionDays = resolveRetentionDays(table, opts.retentionDays, opts.env);
    const cutoffISO = new Date(nowMs - retentionDays * 86_400_000).toISOString();
    tables.push({
      table,
      dateColumn: RETENTION_TABLE_DATE_COL[table],
      retentionDays,
      cutoffISO,
      expiredCount: await countExpired(db, table, cutoffISO),
    });
  }
  return { checkedAt, totalExpired: tables.reduce((sum, item) => sum + item.expiredCount, 0), tables };
}

/** #1193 F8：成本账本默认保留天数（180 天，与 conversion_status_history 对齐，仅只读统计）。 */
export const COST_LEDGER_DEFAULT_RETENTION_DAYS = 180;

export interface CostLedgerRetentionAudit {
  checkedAt: string;
  retentionDays: number;
  cutoffISO: string;
  expiredLegacyCount: number;
  expiredV2Count: number;
  totalExpired: number;
}

/** #1193 F8：成本账本（0054 原表 + 0088 cpv v2 表）只读过期行审计，零删除零写入。 */
export async function auditCostLedgerRetentionDryRun(
  db: D1Database,
  opts: { nowMs?: number; retentionDays?: number } = {},
): Promise<CostLedgerRetentionAudit> {
  const nowMs = opts.nowMs ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();
  const rawDays = opts.retentionDays;
  const retentionDays =
    typeof rawDays === "number" && Number.isFinite(rawDays) && rawDays >= 1
      ? Math.floor(rawDays)
      : COST_LEDGER_DEFAULT_RETENTION_DAYS;
  const cutoffISO = new Date(nowMs - retentionDays * 86_400_000).toISOString();
  const [legacyRow, v2Row] = await Promise.all([
    queryOne<{ expired: number | string }>(
      db,
      "SELECT COUNT(*) AS expired FROM cost_writeback_ledger WHERE created_at < ?",
      [cutoffISO],
    ),
    queryOne<{ expired: number | string }>(
      db,
      "SELECT COUNT(*) AS expired FROM cost_writeback_ledger_v2 WHERE created_at < ?",
      [cutoffISO],
    ),
  ]);
  const expiredLegacyCount = Number(legacyRow?.expired) || 0;
  const expiredV2Count = Number(v2Row?.expired) || 0;
  return {
    checkedAt,
    retentionDays,
    cutoffISO,
    expiredLegacyCount,
    expiredV2Count,
    totalExpired: expiredLegacyCount + expiredV2Count,
  };
}
