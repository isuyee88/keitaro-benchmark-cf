/**
 * connector-scheduler.ts —— 流量源与联盟连接器定时自动同步调度器（挂 src/cron.ts 5 分钟槽）。
 *
 * 设计要点：
 * - 零闲时浪费：Cron 前置 `SELECT 1 FROM sync_jobs WHERE enabled = 1 AND kind IN (...) LIMIT 1` 探活，
 *   未启用任何定时同步时 0 次 KV 读取、0 次外部请求；
 * - 单一真源：与手动 UI 按钮共用 `runSourceCostSync` / `runNetworkOfferSync`；
 * - 有界隔离：单次 Cron 最多跑 `maxPerTick`（默认 3）个到期任务；目标实体若已归档/删除则自动停用对应 sync_job；
 * - 失败可观测：同步失败记录到 `sync_jobs.last_error` 与 `admin_logs`（通知中心可见）。
 */
import type { Env } from "../types";
import { executeSql, queryAll, queryOne, type DbLike } from "../infra/db";
import { batchInsertAdminLogs, type AdminLogEntry } from "./admin-logs";
import { recordSyncJobRun, type SyncJobRecord } from "./sync-jobs";
import { runSourceCostSync } from "../modules/sources/connector/routes";
import { runNetworkOfferSync } from "../modules/networks/connector/routes";

const MIN_INTERVAL_MS = 15 * 60_000;
const MAX_INTERVAL_MS = 24 * 60 * 60_000;
const DEFAULT_INTERVAL_MS = 60 * 60_000;
const MAX_JOBS_SCANNED = 20;

export interface ConnectorSchedulerSummary {
  attempted: number;
  succeeded: number;
  failed: number;
  disabled: number;
}

export function parseScheduleIntervalMs(schedule: string): number {
  const s = schedule.trim().toLowerCase();
  if (s === "hourly") return 60 * 60_000;
  if (s === "daily") return 24 * 60 * 60_000;
  const m = s.match(/^(\d+)m$/);
  if (m) {
    const ms = Number(m[1]) * 60_000;
    return Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, ms));
  }
  const h = s.match(/^(\d+)h$/);
  if (h) {
    const ms = Number(h[1]) * 60 * 60_000;
    return Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, ms));
  }
  return DEFAULT_INTERVAL_MS;
}

export function isConnectorJobDue(
  job: Pick<SyncJobRecord, "enabled" | "schedule" | "lastRunAt">,
  nowMs: number,
): boolean {
  if (!job.enabled) return false;
  if (!job.lastRunAt) return true;
  const lastMs = Date.parse(job.lastRunAt);
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= parseScheduleIntervalMs(job.schedule);
}

async function listEnabledConnectorJobs(db: DbLike): Promise<SyncJobRecord[]> {
  try {
    const rows = await queryAll<Record<string, unknown>>(
      db,
      `SELECT id, kind, target_id, schedule, enabled, last_run_at, last_status, last_error, cursor
         FROM sync_jobs
        WHERE enabled = 1 AND kind IN ('source_cost', 'network_offers')
        ORDER BY COALESCE(last_run_at, '') ASC
        LIMIT ?`,
      [MAX_JOBS_SCANNED],
    );
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      targetId: r.target_id == null ? null : String(r.target_id),
      schedule: String(r.schedule),
      enabled: Number(r.enabled) === 1,
      lastRunAt: r.last_run_at == null ? null : String(r.last_run_at),
      lastStatus: r.last_status == null ? null : String(r.last_status),
      lastError: r.last_error == null ? null : String(r.last_error),
      cursor: r.cursor == null ? null : String(r.cursor),
    }));
  } catch {
    return [];
  }
}

async function entityStillActive(db: DbLike, kind: string, targetId: string): Promise<boolean> {
  const table = kind === "source_cost" ? "sources" : "networks";
  const row = await queryOne<{ id: unknown }>(db, `SELECT id FROM ${table} WHERE id = ? AND archived_at IS NULL`, [
    targetId,
  ]);
  return row != null;
}

async function disableStaleJob(db: DbLike, jobId: string, reason: string): Promise<void> {
  await executeSql(
    db,
    `UPDATE sync_jobs
        SET enabled = 0,
            last_status = 'disabled',
            last_error = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [reason.slice(0, 200), jobId],
  ).catch(() => {});
}

async function executeOneJob(
  env: Env,
  job: SyncJobRecord,
): Promise<{ status: "ok" | "error" | "disabled"; error?: string }> {
  if (!job.targetId) {
    await disableStaleJob(env.DB, job.id, "missing target_id");
    return { status: "disabled" };
  }
  const active = await entityStillActive(env.DB, job.kind, job.targetId);
  if (!active) {
    await disableStaleJob(env.DB, job.id, "entity archived or deleted");
    return { status: "disabled" };
  }
  const outcome =
    job.kind === "source_cost"
      ? await runSourceCostSync(env, job.targetId, { apply: true })
      : await runNetworkOfferSync(env, job.targetId, { apply: true });
  if (!outcome.ok) {
    await recordSyncJobRun(env.DB, job.id, { ok: false, error: outcome.error.slice(0, 300) }).catch(() => {});
    return { status: "error", error: outcome.error };
  }
  await recordSyncJobRun(env.DB, job.id, { ok: true, error: null }).catch(() => {});
  return { status: "ok" };
}

export async function runDueConnectorSyncs(
  env: Env,
  nowMs = Date.now(),
  opts: { maxPerTick?: number } = {},
): Promise<ConnectorSchedulerSummary> {
  const summary: ConnectorSchedulerSummary = { attempted: 0, succeeded: 0, failed: 0, disabled: 0 };
  if (!env.DB || !env.DOMAIN_CONFIG_CACHE) return summary;
  const maxPerTick = Math.max(1, Math.min(10, opts.maxPerTick ?? 3));
  const jobs = await listEnabledConnectorJobs(env.DB);
  const due = jobs.filter((job) => isConnectorJobDue(job, nowMs)).slice(0, maxPerTick);
  if (due.length === 0) return summary;

  const failureLogs: AdminLogEntry[] = [];
  for (const job of due) {
    summary.attempted += 1;
    const res = await executeOneJob(env, job);
    if (res.status === "ok") summary.succeeded += 1;
    else if (res.status === "disabled") summary.disabled += 1;
    else {
      summary.failed += 1;
      failureLogs.push({
        category: "cron",
        entityType: job.kind === "source_cost" ? "source_id" : "network_id",
        entityId: job.targetId ?? undefined,
        action: "connector_sync_failed",
        error: (res.error ?? "sync failed").slice(0, 300),
        metadata: JSON.stringify({ jobId: job.id, kind: job.kind }),
      });
    }
  }
  if (failureLogs.length > 0) {
    await batchInsertAdminLogs(env.DB, failureLogs).catch(() => {});
  }
  return summary;
}
