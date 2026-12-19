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
import { sanitizeLoggedUrl } from "./outbound-url";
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
/** ISO 毫秒 UTC 合法且可解析 → 规范化串；否则 ""（哨兵非法）。 */
function normalizeIsoDate(raw: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw) || !Number.isFinite(Date.parse(raw))) return "";
  const normalized = new Date(raw).toISOString();
  return normalized === (raw.includes(".") ? raw : raw.replace(/Z$/, ".000Z")) ? normalized : "";
}

/** 正整数参数（1..max）；缺省 undefined；存在但不合法 → 抛错。 */
function logIntParam(params: URLSearchParams, key: string, max: number): number | undefined {
  if (!params.has(key)) return undefined;
  const raw = params.get(key)!;
  const value = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value > max) throw LOG_FILTERS_ERROR;
  return value;
}

const LOG_FILTERS_ERROR = new Error("Invalid S2S log filters");

/** 日期参数：缺省 undefined；存在但非法/非规范化 → 抛错。 */
function logDateParam(params: URLSearchParams, key: string): string | undefined {
  if (!params.has(key)) return undefined;
  const normalized = normalizeIsoDate(params.get(key)!);
  if (normalized === "") throw LOG_FILTERS_ERROR;
  return normalized;
}

/** 是否含 C0/DEL 控制字符（等价旧正则 /[\u0000-\u001f\u007f]/）。 */
function containsControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** since 必须在 until 之前（同值视为非法，避免空窗口翻页环路）。 */
function dateOrderOk(since: string | undefined, until: string | undefined): boolean {
  return since === undefined || until === undefined || since < until;
}

/** entity_id 编辑约束：非空、≤128、无控制字符。 */
function invalidLogEntityId(value: string): boolean {
  return !value.trim() || value.length > 128 || containsControlChar(value);
}

/** state 白名单随视图：queue → 任务态；attempt → 尝试态。 */
function statesFor(view: S2SView): readonly string[] {
  return view === "queue" ? TASK_STATES : ATTEMPT_STATES;
}

export function parseLogFilters(params: URLSearchParams, view: S2SView): LogFilters {
  const invalid = () => {
    throw LOG_FILTERS_ERROR;
  };
  params.forEach((_value, key) => {
    if (!KEYS.includes(key) || params.getAll(key).length !== 1) invalid();
  });
  const since = logDateParam(params, "since");
  const until = logDateParam(params, "until");
  if (!dateOrderOk(since, until)) invalid();
  const entityType = params.get("entity_type") ?? undefined;
  const entityId = params.get("entity_id") ?? undefined;
  const state = params.get("state") ?? undefined;
  if (entityType !== undefined && !(ENTITY_TYPES as readonly string[]).includes(entityType)) invalid();
  if (entityId !== undefined && invalidLogEntityId(entityId)) invalid();
  if (state !== undefined && !statesFor(view).includes(state)) invalid();
  return {
    limit: logIntParam(params, "limit", 100) ?? 50,
    beforeId: logIntParam(params, "before_id", Number.MAX_SAFE_INTEGER),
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
  click_id?: string | null;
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
function safeOptionalString(value: unknown, maxLength = 512): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : null;
}

function safeOptionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function safeMetadata(raw: string | null | undefined): {
  attempts: number | null;
  queueState: string | null;
  conversionId: string | null;
  clickId: string | null;
  retryable: boolean | null;
  terminal: boolean | null;
  failureReason: string | null;
  nextAttemptAt: string | null;
} {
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
    conversionId: safeOptionalString(parsed.conversion_id ?? parsed.conversionId),
    clickId: safeOptionalString(parsed.click_id ?? parsed.clickId),
    retryable: safeOptionalBoolean(parsed.retryable),
    terminal: safeOptionalBoolean(parsed.terminal),
    failureReason: safeOptionalString(parsed.failure_reason ?? parsed.failureReason, 128),
    nextAttemptAt: safeOptionalString(parsed.next_attempt_at ?? parsed.nextAttemptAt, 64),
  };
}

/** Task/attempt 两套只读行源（SQL 子查询；含 display_state 投影）。 */
function postbackSource(view: S2SView): string {
  return view === "queue"
    ? `(SELECT o.id, o.created_at, o.entity_type, o.entity_id, o.method, o.url,
       o.last_status AS status, o.last_error AS error, o.attempts, o.conversion_id,
       c.click_id AS click_id, o.available_at, o.delivered_at, o.updated_at,
       CASE WHEN o.state = 'pending' AND o.attempts = 0 THEN 'waiting'
            WHEN o.state = 'pending' THEN 'retry_pending'
            ELSE o.state END AS display_state
       FROM postback_outbox AS o
       LEFT JOIN conversions AS c ON c.conversion_id = o.conversion_id)`
    : `(SELECT id, created_at, entity_type, entity_id, method, url, status, error, metadata, latency_ms,
       CASE WHEN status >= 200 AND status < 300 AND (error IS NULL OR error = '') THEN 'succeeded' ELSE 'failed' END AS display_state
       FROM admin_logs WHERE category = 'postback' AND action = 'outbound_fetch')`;
}

function logFilterWhere(filters: LogFilters): { where: string; args: string[] } {
  const conditions: [string, string | undefined][] = [
    ["created_at >= ?", filters.since],
    ["created_at < ?", filters.until],
    ["entity_type = ?", filters.entityType],
    ["entity_id = ?", filters.entityId],
    ["display_state = ?", filters.state],
  ];
  const active = conditions.filter((entry): entry is [string, string] => entry[1] !== undefined);
  return {
    where: active.length ? active.map(([sql]) => sql).join(" AND ") : "1 = 1",
    args: active.map(([, value]) => value),
  };
}

/** GROUP BY display_state 汇总（含 total），空汇总按视图状态集补齐。 */
function summarizeCounts(rows: { display_state: string; count: number }[], view: S2SView): Record<string, number> {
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
}

/** StoredRow → S2SLogRow 投影（queue/attempt 两视图各一支，两处调用共用同一映射）。 */
function rowProjector(view: S2SView): (row: StoredRow) => S2SLogRow {
  return (row) => {
    const error = safeError(row.error, row.status);
    const reason =
      view === "queue" ? s2sQueueReason(row.error, row.display_state) : s2sAttemptReason(error, row.display_state);
    const meta = safeMetadata(row.metadata);
    const queueRetryable =
      row.display_state === "waiting" || row.display_state === "retry_pending" || row.display_state === "in_flight";
    const queueTerminal = row.display_state === "failed";
    return {
      id: row.id,
      createdAt: row.created_at,
      entityType: row.entity_type,
      entityId: row.entity_id,
      method: row.method,
      destination: sanitizeLoggedUrl(row.url),
      status: row.status,
      error,
      state: row.display_state,
      reason: reason?.text ?? null,
      ...(view === "queue"
        ? {
            attempts: row.attempts ?? 0,
            queueState: null,
            conversionId: row.conversion_id ?? null,
            clickId: row.click_id ?? null,
            retryable: queueRetryable,
            terminal: queueTerminal,
            failureReason: null,
            nextAttemptAt: null,
            availableAt: row.available_at,
            deliveredAt: row.delivered_at,
            updatedAt: row.updated_at,
          }
        : {
            ...meta,
            retryable:
              meta.retryable ??
              (meta.queueState === "deferred"
                ? true
                : meta.queueState === "failed" || meta.queueState === "delivered"
                  ? false
                  : null),
            terminal:
              meta.terminal ??
              (meta.queueState === "failed"
                ? true
                : meta.queueState === "deferred" || meta.queueState === "delivered"
                  ? false
                  : null),
            latencyMs: row.latency_ms ?? null,
          }),
    };
  };
}

/** Task and attempt stores are independent: neither implies a reliable join key. */
export async function readPostbackLogs(db: D1Database, view: S2SView, filters: LogFilters): Promise<S2SLogPage> {
  const source = postbackSource(view);
  const { where, args } = logFilterWhere(filters);
  const cursor = filters.beforeId === undefined ? "" : " AND id < ?";
  const pageArgs = filters.beforeId === undefined ? args : [...args, filters.beforeId];
  const key = summaryCacheKey(view, filters);
  const project = rowProjector(view);
  const pageSql = `SELECT * FROM ${source} WHERE ${where}${cursor} ORDER BY id DESC LIMIT ?`;
  const countsSql = `SELECT display_state, COUNT(*) AS count FROM ${source} WHERE ${where} GROUP BY display_state`;
  if (filters.beforeId !== undefined) {
    // 有游标翻页：优先复用有界 summaryCache（命中时省去 GROUP BY），未命中/过期时独立回源。
    const [records, summary] = await Promise.all([
      queryAll<StoredRow>(db, pageSql, [...pageArgs, filters.limit + 1]),
      summaryCache.get(key, async () =>
        summarizeCounts(await queryAll<{ display_state: string; count: number }>(db, countsSql, args), view),
      ),
    ]);
    const rows = records.slice(0, filters.limit).map(project);
    return { ok: true, rows, summary, nextCursor: records.length > filters.limit ? rows.at(-1)!.id : null };
  }
  // 无游标（首屏/显式刷新）：同批执行分页与 GROUP BY 汇总并刷新有界缓存。
  summaryCache.invalidate(key);
  const [page, counts] = await executeBatch<StoredRow | { display_state: string; count: number }>(db, [
    prepareStmt(db, pageSql, [...pageArgs, filters.limit + 1]),
    prepareStmt(db, countsSql, args),
  ]);
  const summary = summarizeCounts(counts.results as { display_state: string; count: number }[], view);
  summaryCache.set(key, summary);
  const records = page.results as StoredRow[];
  const rows = records.slice(0, filters.limit).map(project);
  return { ok: true, rows, summary, nextCursor: records.length > filters.limit ? rows.at(-1)!.id : null };
}
