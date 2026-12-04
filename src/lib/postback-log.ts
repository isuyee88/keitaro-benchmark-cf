import type { D1Database } from "@cloudflare/workers-types";
import { executeBatch, prepareStmt, queryAll } from "../infra/db";
import { TieredCache } from "../infra/cache";
import {
  ATTEMPT_STATES,
  ENTITY_TYPES,
  TASK_STATES,
  type S2SLogPage,
  type S2SLogRow,
  type S2SView,
} from "../../shared/postback-log";
import { redactOutboundPostbackUrl } from "./outbound-url";
import { s2sAttemptReason, s2sQueueReason, type S2SReasonError } from "./log-reasons";

// #628：S2S 日志翻页时复用有界（30s / 128 条）summary 缓存，仅在无游标（首屏/显式刷新）或缓存未命中时重算 GROUP BY。
const SUMMARY_CACHE_TTL_MS = 30_000;
const summaryCache = new TieredCache<string, Record<string, number>>({
  ttlMs: SUMMARY_CACHE_TTL_MS,
  maxEntries: 128,
});

export function resetS2SSummaryCache(): void {
  summaryCache.invalidateAll();
}

function summaryCacheKey(view: S2SView, filters: LogFilters): string {
  return JSON.stringify([
    view,
    filters.since ?? null,
    filters.until ?? null,
    filters.entityType ?? null,
    filters.entityId ?? null,
    filters.state ?? null,
  ]);
}

const KEYS = ["limit", "before_id", "since", "until", "entity_type", "entity_id", "state"];
export interface LogFilters {
  limit: number;
  beforeId?: number;
  since?: string;
  until?: string;
  entityType?: string;
  entityId?: string;
  state?: string;
}
export function parseLogFilters(params: URLSearchParams, view: S2SView): LogFilters {
  const invalid = () => {
    throw new Error("Invalid S2S log filters");
  };
  params.forEach((_value, key) => {
    if (!KEYS.includes(key) || params.getAll(key).length !== 1) invalid();
  });
  const integer = (key: string, max: number): number | undefined => {
    if (!params.has(key)) return undefined;
    const raw = params.get(key)!;
    const value = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value > max) invalid();
    return value;
  };
  const date = (key: string): string | undefined => {
    if (!params.has(key)) return undefined;
    const raw = params.get(key)!;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw) || !Number.isFinite(Date.parse(raw))) invalid();
    const normalized = new Date(raw).toISOString();
    if (normalized !== (raw.includes(".") ? raw : raw.replace(/Z$/, ".000Z"))) invalid();
    return normalized;
  };
  const since = date("since");
  const until = date("until");
  if (since && until && since >= until) invalid();
  const entityType = params.get("entity_type") ?? undefined;
  const entityId = params.get("entity_id") ?? undefined;
  const state = params.get("state") ?? undefined;
  if (entityType !== undefined && !(ENTITY_TYPES as readonly string[]).includes(entityType)) invalid();
  if (entityId !== undefined && (!entityId.trim() || entityId.length > 128 || /[\u0000-\u001f\u007f]/.test(entityId)))
    invalid();
  if (state !== undefined && !((view === "queue" ? TASK_STATES : ATTEMPT_STATES) as readonly string[]).includes(state))
    invalid();
  return {
    limit: integer("limit", 100) ?? 50,
    beforeId: integer("before_id", Number.MAX_SAFE_INTEGER),
    since,
    until,
    entityType,
    entityId,
    state,
  };
}

interface StoredRow {
  id: number;
  created_at: string;
  entity_type: string | null;
  entity_id: string | null;
  method: string | null;
  url: string;
  status: number | null;
  error: string | null;
  display_state: string;
  metadata?: string | null;
  attempts?: number;
  conversion_id?: string;
  available_at?: string;
  delivered_at?: string | null;
  updated_at?: string;
  latency_ms?: number | null;
}
// #298：outbox 真实写入的 last_error 代码（callback_reference_not_outbound / invalid_outbound_url）
// 直接透传为独立分类；其余未知串仍折叠为 delivery_error，不臆造。
const KNOWN_OUTBOX_ERRORS: readonly S2SReasonError[] = ["callback_reference_not_outbound", "invalid_outbound_url"];
function safeError(error: string | null, status: number | null): S2SLogRow["error"] {
  if (error !== null && (KNOWN_OUTBOX_ERRORS as readonly string[]).includes(error)) {
    return error as S2SLogRow["error"];
  }
  if (status !== null && (status < 200 || status >= 300)) return "http_error";
  if (error === "timeout") return "timeout";
  if (error === "network error") return "network_error";
  return error ? "delivery_error" : null;
}
function safeMetadata(raw: string | null | undefined): { attempts: number | null; queueState: string | null } {
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    /* Malformed historical metadata must not break the whole page. */
  }
  return {
    attempts:
      typeof parsed.attempts === "number" && Number.isSafeInteger(parsed.attempts) && parsed.attempts >= 0
        ? parsed.attempts
        : null,
    queueState:
      typeof parsed.queueState === "string" &&
      ["delivered", "failed", "deferred", "lease_lost"].includes(parsed.queueState)
        ? parsed.queueState
        : null,
  };
}

/** Task and attempt stores are independent: neither implies a reliable join key. */
export async function readPostbackLogs(db: D1Database, view: S2SView, filters: LogFilters): Promise<S2SLogPage> {
  const source =
    view === "queue"
      ? `(SELECT id, created_at, entity_type, entity_id, method, url, last_status AS status, last_error AS error, attempts, conversion_id, available_at, delivered_at, updated_at,
         CASE WHEN state = 'pending' AND attempts = 0 THEN 'waiting' WHEN state = 'pending' THEN 'retry_pending' ELSE state END AS display_state FROM postback_outbox)`
      : `(SELECT id, created_at, entity_type, entity_id, method, url, status, error, metadata, latency_ms,
         CASE WHEN status >= 200 AND status < 300 AND (error IS NULL OR error = '') THEN 'succeeded' ELSE 'failed' END AS display_state
         FROM admin_logs WHERE category = 'postback' AND action = 'outbound_fetch')`;
  const conditions: [string, string | undefined][] = [
    ["created_at >= ?", filters.since],
    ["created_at < ?", filters.until],
    ["entity_type = ?", filters.entityType],
    ["entity_id = ?", filters.entityId],
    ["display_state = ?", filters.state],
  ];
  const active = conditions.filter((entry): entry is [string, string] => entry[1] !== undefined);
  const where = active.length ? active.map(([sql]) => sql).join(" AND ") : "1 = 1";
  const args = active.map(([, value]) => value);
  const cursor = filters.beforeId === undefined ? "" : " AND id < ?";
  const pageArgs = filters.beforeId === undefined ? args : [...args, filters.beforeId];
  const key = summaryCacheKey(view, filters);
  if (filters.beforeId === undefined) {
    // 无游标（首屏/显式刷新）：同批执行分页与 GROUP BY 汇总并刷新有界缓存。
    summaryCache.invalidate(key);
    const [page, counts] = await executeBatch<StoredRow | { display_state: string; count: number }>(db, [
      prepareStmt(db, `SELECT * FROM ${source} WHERE ${where}${cursor} ORDER BY id DESC LIMIT ?`, [
        ...pageArgs,
        filters.limit + 1,
      ]),
      prepareStmt(
        db,
        `SELECT display_state, COUNT(*) AS count FROM ${source} WHERE ${where} GROUP BY display_state`,
        args,
      ),
    ]);
    const records = page.results as StoredRow[];
    const emptySummary: Record<string, number> = Object.fromEntries(
      ["total", ...(view === "queue" ? TASK_STATES : ATTEMPT_STATES)].map((k) => [k, 0]),
    );
    const summary = (counts.results as { display_state: string; count: number }[]).reduce(
      (result, row) => ({
        ...result,
        [row.display_state]: Number(row.count),
        total: result.total + Number(row.count),
      }),
      emptySummary,
    );
    summaryCache.set(key, summary);
    const rows = records.slice(0, filters.limit).map((row): S2SLogRow => {
      const error = safeError(row.error, row.status);
      const reason =
        view === "queue" ? s2sQueueReason(row.error, row.display_state) : s2sAttemptReason(error, row.display_state);
      return {
        id: row.id,
        createdAt: row.created_at,
        entityType: row.entity_type,
        entityId: row.entity_id,
        method: row.method,
        destination: redactOutboundPostbackUrl(row.url),
        status: row.status,
        error,
        state: row.display_state,
        reason: reason?.text ?? null,
        ...(view === "queue"
          ? {
              attempts: row.attempts ?? 0,
              queueState: null,
              conversionId: row.conversion_id,
              availableAt: row.available_at,
              deliveredAt: row.delivered_at,
              updatedAt: row.updated_at,
            }
          : { ...safeMetadata(row.metadata), latencyMs: row.latency_ms ?? null }),
      };
    });
    return { ok: true, rows, summary, nextCursor: records.length > filters.limit ? rows.at(-1)!.id : null };
  }

  // 有游标翻页：优先复用有界 summaryCache（命中时省去 GROUP BY），未命中/过期时独立回源。
  const [records, summary] = await Promise.all([
    queryAll<StoredRow>(db, `SELECT * FROM ${source} WHERE ${where}${cursor} ORDER BY id DESC LIMIT ?`, [
      ...pageArgs,
      filters.limit + 1,
    ]),
    summaryCache.get(key, async () => {
      const rows = await queryAll<{ display_state: string; count: number }>(
        db,
        `SELECT display_state, COUNT(*) AS count FROM ${source} WHERE ${where} GROUP BY display_state`,
        args,
      );
      const emptySummary: Record<string, number> = Object.fromEntries(
        ["total", ...(view === "queue" ? TASK_STATES : ATTEMPT_STATES)].map((k) => [k, 0]),
      );
      return rows.reduce(
        (result, row) => ({
          ...result,
          [row.display_state]: Number(row.count),
          total: result.total + Number(row.count),
        }),
        emptySummary,
      );
    }),
  ]);
  const rows = records.slice(0, filters.limit).map((row): S2SLogRow => {
    // #298：reason 由本行真实字段（display_state + 分类后错误代码）映射，不臆造。
    const error = safeError(row.error, row.status);
    const reason =
      view === "queue" ? s2sQueueReason(row.error, row.display_state) : s2sAttemptReason(error, row.display_state);
    return {
      id: row.id,
      createdAt: row.created_at,
      entityType: row.entity_type,
      entityId: row.entity_id,
      method: row.method,
      destination: redactOutboundPostbackUrl(row.url),
      status: row.status,
      error,
      state: row.display_state,
      reason: reason?.text ?? null,
      ...(view === "queue"
        ? {
            attempts: row.attempts ?? 0,
            queueState: null,
            conversionId: row.conversion_id,
            availableAt: row.available_at,
            deliveredAt: row.delivered_at,
            updatedAt: row.updated_at,
          }
        : { ...safeMetadata(row.metadata), latencyMs: row.latency_ms ?? null }),
    };
  });
  return { ok: true, rows, summary, nextCursor: records.length > filters.limit ? rows.at(-1)!.id : null };
}
