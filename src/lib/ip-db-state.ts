// ip-db-state.ts —— Geo & IP DBs 抓取状态存储（migration 0062）。
// 每个目录条目（source_id）一行，保存最近一次抓取尝试/成功的结果元数据。
// 只做读写状态，不抓取、不更新数据（抓取由后续任务接入）。
import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryAll } from "../infra/db";

export interface IpDbState {
  sourceId: string;
  status: "never" | "ok" | "error";
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  etag: string | null;
  lastModified: string | null;
  bytes: number | null;
  records: number | null;
  sha256: string | null;
  httpStatus: number | null;
  error: string | null;
}

// 字符串字段统一截断到 512 个 UTF-16 code unit（value.length 计 code unit 而非字节），
// 避免超长错误/ETag 撑爆行宽（D1 TEXT 无硬限制但 UI 读全量）。
const MAX_STRING_LENGTH = 512;

function truncate(value: string | null): string | null {
  if (value == null) return null;
  return value.length > MAX_STRING_LENGTH ? value.slice(0, MAX_STRING_LENGTH) : value;
}

function finiteOrNull(value: number | null): number | null {
  if (value == null) return null;
  return Number.isFinite(value) ? value : null;
}

function nullableString(value: unknown): string | null {
  return value == null ? null : String(value);
}

function nullableNumber(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const STATUSES: IpDbState["status"][] = ["never", "ok", "error"];

function rowFromRecord(r: Record<string, unknown>): IpDbState {
  const rawStatus = nullableString(r.status);
  return {
    sourceId: String(r.source_id ?? ""),
    status: rawStatus === "ok" || rawStatus === "error" ? rawStatus : "never",
    lastAttemptAt: nullableString(r.last_attempt_at),
    lastSuccessAt: nullableString(r.last_success_at),
    etag: nullableString(r.etag),
    lastModified: nullableString(r.last_modified),
    bytes: nullableNumber(r.bytes),
    records: nullableNumber(r.records),
    sha256: nullableString(r.sha256),
    httpStatus: nullableNumber(r.http_status),
    error: nullableString(r.error),
  };
}

/** 读全部 source 状态，按 source_id 索引（无行返回空 Map）。 */
export async function readIpDbStates(db: D1Database): Promise<Map<string, IpDbState>> {
  const rows = await queryAll<Record<string, unknown>>(db, "SELECT * FROM ip_db_state");
  const map = new Map<string, IpDbState>();
  for (const row of rows) {
    const state = rowFromRecord(row);
    if (state.sourceId) map.set(state.sourceId, state);
  }
  return map;
}

/** 按 source_id upsert 一行（一 source 一行）；字符串截断、数值非有限归一为 NULL。 */
export async function writeIpDbState(db: D1Database, state: IpDbState): Promise<void> {
  const status: IpDbState["status"] = STATUSES.includes(state.status) ? state.status : "never";
  await executeSql(
    db,
    `INSERT INTO ip_db_state
        (source_id, status, last_attempt_at, last_success_at, etag, last_modified,
         bytes, records, sha256, http_status, error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(source_id) DO UPDATE SET
         status = excluded.status,
         last_attempt_at = excluded.last_attempt_at,
         last_success_at = excluded.last_success_at,
         etag = excluded.etag,
         last_modified = excluded.last_modified,
         bytes = excluded.bytes,
         records = excluded.records,
         sha256 = excluded.sha256,
         http_status = excluded.http_status,
         error = excluded.error,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [
      state.sourceId,
      status,
      truncate(state.lastAttemptAt),
      truncate(state.lastSuccessAt),
      truncate(state.etag),
      truncate(state.lastModified),
      finiteOrNull(state.bytes),
      finiteOrNull(state.records),
      truncate(state.sha256),
      finiteOrNull(state.httpStatus),
      truncate(state.error),
    ],
  );
}
