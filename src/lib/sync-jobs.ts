/**
 * sync-jobs.ts —— #984 sync_jobs 注册表（统一登记定时同步作业：ASN/IP 库、流量源成本、联盟 Offer）。
 * 通过 src/infra/db 单一入口读写 migrations/0070_sync_jobs_and_proposals.sql 的 sync_jobs 表。
 */
import { executeSql, queryAll, type DbLike } from "../infra/db";

export interface SyncJobRecord {
  id: string;
  kind: string;
  targetId: string | null;
  schedule: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  cursor: string | null;
}

export const BUILTIN_SYNC_JOBS: ReadonlyArray<{ id: string; kind: string; schedule: string }> = [
  { id: "asn-ip-reputation", kind: "ip_db_asn", schedule: "daily" },
  { id: "geo-ip-country", kind: "ip_db_geo", schedule: "weekly" },
];

export async function listSyncJobs(db: DbLike): Promise<SyncJobRecord[]> {
  const rows = await queryAll<Record<string, unknown>>(
    db,
    `SELECT id, kind, target_id, schedule, enabled, last_run_at, last_status, last_error, cursor
       FROM sync_jobs ORDER BY id ASC`,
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
}

export async function upsertSyncJob(
  db: DbLike,
  job: { id: string; kind: string; targetId?: string | null; schedule?: string; enabled?: boolean },
): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO sync_jobs (id, kind, target_id, schedule, enabled)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       kind = excluded.kind,
       target_id = excluded.target_id,
       schedule = excluded.schedule,
       enabled = excluded.enabled,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [job.id, job.kind, job.targetId ?? null, job.schedule ?? "hourly", job.enabled === false ? 0 : 1],
  );
}

export async function recordSyncJobRun(
  db: DbLike,
  id: string,
  outcome: { ok: boolean; status?: string; error?: string | null; cursor?: string | null; clearCursor?: boolean },
): Promise<void> {
  const nextStatus = outcome.status ?? (outcome.ok ? "ok" : "error");
  const cursorExpr = outcome.clearCursor ? "NULL" : "COALESCE(?, cursor)";
  const params = outcome.clearCursor
    ? [nextStatus, outcome.error ?? null, id]
    : [nextStatus, outcome.error ?? null, outcome.cursor ?? null, id];
  await executeSql(
    db,
    `UPDATE sync_jobs
        SET last_run_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            last_status = ?,
            last_error = ?,
            cursor = ${cursorExpr},
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    params,
  );
}
