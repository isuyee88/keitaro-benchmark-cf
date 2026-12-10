// retention.ts —— #663 C3 高增长 D1 表保留策略（只读 dry-run 审计）。
// 严格遵循 AGENTS.md：任何自动删除/purge 须取得用户明确批准；本模块只做 SELECT COUNT(*) 过期行数统计。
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
  const envDefaults = retentionDaysFromEnv(opts.env);
  const tableNames = Object.keys(DEFAULT_RETENTION_DAYS) as RetentionTable[];
  const tables: RetentionTableAudit[] = [];

  for (const table of tableNames) {
    const rawDays = opts.retentionDays?.[table];
    const retentionDays =
      typeof rawDays === "number" && Number.isFinite(rawDays) && rawDays >= 1
        ? Math.floor(rawDays)
        : envDefaults[table];
    const cutoffISO = new Date(nowMs - retentionDays * 86_400_000).toISOString();
    const dateColumn = RETENTION_TABLE_DATE_COL[table];
    const row = await queryOne<{ expired: number | string }>(
      db,
      `SELECT COUNT(*) AS expired FROM ${table} WHERE ${dateColumn} < ?`,
      [cutoffISO],
    );
    tables.push({
      table,
      dateColumn,
      retentionDays,
      cutoffISO,
      expiredCount: Number(row?.expired) || 0,
    });
  }

  return {
    checkedAt,
    totalExpired: tables.reduce((sum, item) => sum + item.expiredCount, 0),
    tables,
  };
}
