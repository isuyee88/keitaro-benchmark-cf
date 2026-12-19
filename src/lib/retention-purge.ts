// retention-purge.ts —— #1185 D5+D12 受控保留期物理清理（安全门禁 + 分批删除 + 审计）。
// 安全边界（AGENTS.md §6：删除远端数据须逐次明确批准；自动化不得自动删除）：
//   - 默认 `RETENTION_PURGE_MODE=off`：POST 清理端点一律拒绝（403）；只读审计仍可用（retention.ts / GET /retention）。
//   - 物理删除（apply）必须同时满足：env `RETENTION_PURGE_MODE=apply` + administrator 角色 +
//     非空 approvalRef + confirm == "PURGE"；缺一不可（库层强制，不依赖路由）。
//   - cron 每日槽只调用 auditRetentionDryRun（只读）；即使 mode=apply 也绝不自动 purge。
//   - 白名单表/时间列（禁拼接输入）+ 参数绑定；批量删除以 `LIMIT` 子查询实现有界 `DELETE ... LIMIT` 语义
//     （D1 原生支持 DELETE ... LIMIT，但仓内 SQLite 测试桩未编译 SQLITE_ENABLE_UPDATE_DELETE_LIMIT，
//     子查询形式在 D1 与真实 SQLite 测试中语义一致且同样有界）。
//   - 每次 apply 先写 retention_runs(running) 再删除，结束更新 completed/partial/failed；
//     retention_runs 不在清理白名单内，审计行不会被本清理器删除；admin_logs 审计行在删除之后写入，不会被同次清理自删。
import type { D1Database } from "@cloudflare/workers-types";
import { executeSql } from "../infra/db";
import { batchInsertAdminLogs } from "./admin-logs";
import {
  CLICK_STATS_PK_COLUMNS,
  countExpired,
  RETENTION_PURGE_CONFIRM,
  RETENTION_PURGE_LIMITS,
  RETENTION_TABLE_DATE_COL,
  RETENTION_TABLES,
  resolveRetentionDays,
  retentionPurgeModeFromEnv,
  type RetentionPurgeEnv,
  type RetentionTable,
} from "./retention";

export interface RetentionPurgeTableResult {
  table: RetentionTable;
  dateColumn: string;
  retentionDays: number;
  cutoffISO: string;
  estimatedExpired: number;
  deleted: number;
  batches: number;
  truncated: boolean;
  skippedReason?: "batch-cap" | "time-budget" | "budget-exhausted";
}

export interface RetentionPurgeReport {
  ok: true;
  runId: string | null;
  mode: "dry_run" | "purge";
  applied: boolean;
  requestedAt: string;
  finishedAt: string;
  durationMs: number;
  approvalRef: string | null;
  tables: RetentionPurgeTableResult[];
  totalDeleted: number;
  totalBatches: number;
  truncated: boolean;
  complete: boolean;
  batchSize: number;
  maxBatches: number;
  maxDurationMs: number;
  auditPersisted: boolean;
  adminLogPersisted: boolean;
}

export type RetentionPurgeErrorCode =
  "purge_disabled" | "approval_required" | "confirm_required" | "invalid_mode" | "invalid_table" | "invalid_option";

/** 清理门禁/参数错误：路由据此映射 HTTP 状态；消息不含敏感数据。 */
export class RetentionPurgeError extends Error {
  constructor(
    readonly code: RetentionPurgeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RetentionPurgeError";
  }
}

export interface RetentionPurgeOptions {
  nowMs?: number;
  /** 请求的操作；缺省 dry_run（最安全默认）。apply 需满足全部门禁。 */
  mode?: "dry_run" | "apply";
  approvalRef?: string;
  confirm?: string;
  tables?: readonly string[];
  retentionDays?: Partial<Record<RetentionTable, number>>;
  env?: RetentionPurgeEnv;
  batchSize?: number;
  maxBatches?: number;
  maxDurationMs?: number;
  runId?: string;
  requestedBy?: string;
  trigger?: "api" | "cli" | "test";
}

interface PurgeConfig {
  requested: "dry_run" | "apply";
  approvalRef: string | null;
  tables: RetentionTable[];
  batchSize: number;
  maxBatches: number;
  maxDurationMs: number;
}

interface PurgeProgress {
  totalDeleted: number;
  totalBatches: number;
}

interface PurgeCutoff {
  retentionDays: number;
  cutoffISO: string;
}

function clampInt(raw: number | undefined, limits: { default: number; min: number; max: number }): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return limits.default;
  return Math.min(limits.max, Math.max(limits.min, Math.trunc(raw)));
}

function normalizePurgeTables(tables: readonly string[] | undefined): RetentionTable[] {
  if (tables === undefined) return [...RETENTION_TABLES];
  if (!Array.isArray(tables) || tables.length === 0)
    throw new RetentionPurgeError("invalid_table", "tables must be a non-empty array of allowlisted retention tables");
  const out: RetentionTable[] = [];
  for (const table of tables) {
    const key = String(table);
    if (!(RETENTION_TABLES as readonly string[]).includes(key))
      throw new RetentionPurgeError("invalid_table", `table not in retention allowlist: ${key.slice(0, 60)}`);
    if (!out.includes(key as RetentionTable)) out.push(key as RetentionTable);
  }
  return out;
}

function resolvePurgeConfig(opts: RetentionPurgeOptions): PurgeConfig {
  const envMode = retentionPurgeModeFromEnv(opts.env);
  const requested = opts.mode ?? "dry_run";
  if (requested !== "dry_run" && requested !== "apply")
    throw new RetentionPurgeError("invalid_mode", 'mode must be "dry_run" or "apply"');
  if (envMode === "off")
    throw new RetentionPurgeError(
      "purge_disabled",
      "retention purge disabled (RETENTION_PURGE_MODE=off is the default)",
    );
  let approvalRef: string | null = null;
  if (requested === "apply") {
    if (envMode !== "apply")
      throw new RetentionPurgeError(
        "purge_disabled",
        "apply requires RETENTION_PURGE_MODE=apply (current mode does not allow deletion)",
      );
    approvalRef = typeof opts.approvalRef === "string" ? opts.approvalRef.trim() : "";
    if (!approvalRef) throw new RetentionPurgeError("approval_required", "apply requires non-empty approvalRef");
    if (approvalRef.length > RETENTION_PURGE_LIMITS.approvalRefMaxLength)
      throw new RetentionPurgeError(
        "invalid_option",
        `approvalRef exceeds ${RETENTION_PURGE_LIMITS.approvalRefMaxLength} characters`,
      );
    if (opts.confirm !== RETENTION_PURGE_CONFIRM)
      throw new RetentionPurgeError("confirm_required", `apply requires confirm="${RETENTION_PURGE_CONFIRM}"`);
  }
  return {
    requested,
    approvalRef,
    tables: normalizePurgeTables(opts.tables),
    batchSize: clampInt(opts.batchSize, RETENTION_PURGE_LIMITS.batchSize),
    maxBatches: clampInt(opts.maxBatches, RETENTION_PURGE_LIMITS.maxBatches),
    maxDurationMs: clampInt(opts.maxDurationMs, RETENTION_PURGE_LIMITS.maxDurationMs),
  };
}

/** 有界批量 DELETE SQL（白名单表/列；`LIMIT ?` 绑定参数）。导出供测试锁定形状。 */
export function buildRetentionDeleteSql(table: RetentionTable): string {
  if (!(RETENTION_TABLES as readonly string[]).includes(table))
    throw new RetentionPurgeError("invalid_table", `table not in retention allowlist: ${String(table).slice(0, 60)}`);
  if (table === "click_stats_hourly") {
    const cols = CLICK_STATS_PK_COLUMNS.join(", ");
    return `DELETE FROM click_stats_hourly WHERE (${cols}) IN (SELECT ${cols} FROM click_stats_hourly WHERE hour_utc < ? LIMIT ?)`;
  }
  return `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${RETENTION_TABLE_DATE_COL[table]} < ? LIMIT ?)`;
}

function cutoffFor(table: RetentionTable, nowMs: number, opts: RetentionPurgeOptions): PurgeCutoff {
  const retentionDays = resolveRetentionDays(table, opts.retentionDays, opts.env);
  return { retentionDays, cutoffISO: new Date(nowMs - retentionDays * 86_400_000).toISOString() };
}

async function purgeTableBatches(
  db: D1Database,
  table: RetentionTable,
  cutoffISO: string,
  cfg: PurgeConfig,
  estimated: number,
  startedAt: number,
  progress: PurgeProgress,
): Promise<Pick<RetentionPurgeTableResult, "deleted" | "batches" | "truncated" | "skippedReason">> {
  const sql = buildRetentionDeleteSql(table);
  let deleted = 0;
  let batches = 0;
  let truncated = false;
  let skippedReason: RetentionPurgeTableResult["skippedReason"];
  while (batches < cfg.maxBatches) {
    if (Date.now() - startedAt >= cfg.maxDurationMs) {
      truncated = true;
      skippedReason = "time-budget";
      break;
    }
    const res = await executeSql(db, sql, [cutoffISO, cfg.batchSize]);
    deleted += res.changes;
    batches += 1;
    progress.totalDeleted += res.changes;
    progress.totalBatches += 1;
    if (res.changes < cfg.batchSize) break;
  }
  if (batches >= cfg.maxBatches && deleted < estimated) {
    truncated = true;
    skippedReason = skippedReason ?? "batch-cap";
  }
  return { deleted, batches, truncated, ...(skippedReason ? { skippedReason } : {}) };
}

async function executePurge(
  db: D1Database,
  cfg: PurgeConfig,
  opts: RetentionPurgeOptions,
  nowMs: number,
  startedAt: number,
  progress: PurgeProgress,
): Promise<{ tables: RetentionPurgeTableResult[]; truncated: boolean; durationMs: number }> {
  const tables: RetentionPurgeTableResult[] = [];
  let truncated = false;
  for (const table of cfg.tables) {
    const cutoff = cutoffFor(table, nowMs, opts);
    const estimated = await countExpired(db, table, cutoff.cutoffISO);
    const base = { table, dateColumn: RETENTION_TABLE_DATE_COL[table], ...cutoff, estimatedExpired: estimated };
    if (truncated || Date.now() - startedAt >= cfg.maxDurationMs) {
      truncated = true;
      tables.push({ ...base, deleted: 0, batches: 0, truncated: true, skippedReason: "budget-exhausted" });
      continue;
    }
    const result = await purgeTableBatches(db, table, cutoff.cutoffISO, cfg, estimated, startedAt, progress);
    if (result.truncated) truncated = true;
    tables.push({ ...base, ...result });
  }
  return { tables, truncated, durationMs: Date.now() - startedAt };
}

async function insertRetentionRun(
  db: D1Database,
  row: {
    runId: string;
    trigger: string;
    requestedBy?: string;
    approvalRef: string;
    startedAtISO: string;
    batchSize: number;
  },
): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO retention_runs (run_id, mode, status, trigger_source, requested_by, approval_ref, started_at, batch_size)
     VALUES (?, 'purge', 'running', ?, ?, ?, ?, ?)`,
    [row.runId, row.trigger, row.requestedBy ?? null, row.approvalRef, row.startedAtISO, row.batchSize],
  );
}

async function finishRetentionRun(
  db: D1Database,
  runId: string,
  patch: {
    status: "completed" | "partial" | "failed";
    finishedAt: string;
    progress: PurgeProgress;
    truncated: boolean;
    details?: string;
    error?: string;
  },
): Promise<void> {
  await executeSql(
    db,
    `UPDATE retention_runs
        SET status = ?, finished_at = ?, batches = ?, total_deleted = ?, truncated = ?, details_json = ?, error = ?
      WHERE run_id = ?`,
    [
      patch.status,
      patch.finishedAt,
      patch.progress.totalBatches,
      patch.progress.totalDeleted,
      patch.truncated ? 1 : 0,
      patch.details ?? null,
      patch.error ?? null,
      runId,
    ],
  );
}

function buildPurgeReport(
  cfg: PurgeConfig,
  nowMs: number,
  durationMs: number,
  tables: RetentionPurgeTableResult[],
  truncated: boolean,
  audit: { runId: string | null; auditPersisted: boolean; adminLogPersisted: boolean; startedAtMs: number },
): RetentionPurgeReport {
  return {
    ok: true,
    runId: audit.runId,
    mode: cfg.requested === "apply" ? "purge" : "dry_run",
    applied: cfg.requested === "apply",
    requestedAt: new Date(nowMs).toISOString(),
    finishedAt: new Date(audit.startedAtMs + durationMs).toISOString(),
    durationMs,
    approvalRef: cfg.approvalRef,
    tables,
    totalDeleted: tables.reduce((sum, t) => sum + t.deleted, 0),
    totalBatches: tables.reduce((sum, t) => sum + t.batches, 0),
    truncated,
    complete: !truncated,
    batchSize: cfg.batchSize,
    maxBatches: cfg.maxBatches,
    maxDurationMs: cfg.maxDurationMs,
    auditPersisted: audit.auditPersisted,
    adminLogPersisted: audit.adminLogPersisted,
  };
}

async function runDryRun(
  db: D1Database,
  cfg: PurgeConfig,
  opts: RetentionPurgeOptions,
  nowMs: number,
): Promise<RetentionPurgeReport> {
  const startedAt = Date.now();
  const tables: RetentionPurgeTableResult[] = [];
  for (const table of cfg.tables) {
    const cutoff = cutoffFor(table, nowMs, opts);
    tables.push({
      table,
      dateColumn: RETENTION_TABLE_DATE_COL[table],
      ...cutoff,
      estimatedExpired: await countExpired(db, table, cutoff.cutoffISO),
      deleted: 0,
      batches: 0,
      truncated: false,
    });
  }
  return buildPurgeReport(cfg, nowMs, Date.now() - startedAt, tables, false, {
    runId: null,
    auditPersisted: false,
    adminLogPersisted: false,
    startedAtMs: startedAt,
  });
}

/**
 * 受控保留期清理：dry_run 只读；apply 按白名单表分批删除超期行并落 retention_runs + admin_logs 审计。
 * 所有门禁在库层强制（见 resolvePurgeConfig）；失败抛 RetentionPurgeError 或底层错误。
 */
export async function purgeRetention(db: D1Database, opts: RetentionPurgeOptions = {}): Promise<RetentionPurgeReport> {
  const nowMs = opts.nowMs ?? Date.now();
  const cfg = resolvePurgeConfig(opts);
  const startedAt = Date.now();
  if (cfg.requested === "dry_run") return runDryRun(db, cfg, opts, nowMs);

  const runId = opts.runId ?? `ret-${nowMs}-${Math.random().toString(36).slice(2, 10)}`;
  const requestedAt = new Date(nowMs).toISOString();
  await insertRetentionRun(db, {
    runId,
    trigger: opts.trigger ?? "api",
    requestedBy: opts.requestedBy,
    approvalRef: cfg.approvalRef ?? "",
    startedAtISO: requestedAt,
    batchSize: cfg.batchSize,
  });
  const progress: PurgeProgress = { totalDeleted: 0, totalBatches: 0 };
  try {
    const result = await executePurge(db, cfg, opts, nowMs, startedAt, progress);
    const finishedAt = new Date(startedAt + result.durationMs).toISOString();
    await finishRetentionRun(db, runId, {
      status: result.truncated ? "partial" : "completed",
      finishedAt,
      progress,
      truncated: result.truncated,
      details: JSON.stringify({
        tables: result.tables,
        approvalRef: cfg.approvalRef,
        requestedBy: opts.requestedBy ?? null,
      }),
    });
    const adminLogPersisted = await batchInsertAdminLogs(db, [
      {
        category: "maintenance",
        entityType: "retention",
        entityId: runId,
        action: "retention_purge",
        status: result.truncated ? 202 : 200,
        metadata: JSON.stringify({
          runId,
          approvalRef: cfg.approvalRef,
          totalDeleted: progress.totalDeleted,
          totalBatches: progress.totalBatches,
          truncated: result.truncated,
          tables: result.tables.map((t) => ({
            table: t.table,
            cutoffISO: t.cutoffISO,
            estimatedExpired: t.estimatedExpired,
            deleted: t.deleted,
          })),
        }),
      },
    ]);
    return buildPurgeReport(cfg, nowMs, result.durationMs, result.tables, result.truncated, {
      runId,
      auditPersisted: true,
      adminLogPersisted: adminLogPersisted > 0,
      startedAtMs: startedAt,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    try {
      await finishRetentionRun(db, runId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        progress,
        truncated: true,
        error: message.slice(0, 500),
      });
    } catch {
      /* 审计更新失败不覆盖原始错误：running 行仍记录本次清理意图与已删计数 */
    }
    throw e;
  }
}
