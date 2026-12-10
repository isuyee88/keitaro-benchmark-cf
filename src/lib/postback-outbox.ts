import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryOne } from "../infra/db";
import {
  sendPostbackRequests,
  hasDeferredPostbackMacro,
  resolvePostbackDeferredMacros,
  findUnknownPostbackMacros,
  type PostbackMacroContext,
  type PostbackRequest,
  type PostbackResult,
} from "./postback-outbound";
import { MAX_POSTBACK_TARGETS } from "./outbound-url";

interface OutboxRow {
  id: number;
  conversion_id: string;
  target_index: number;
  method: "GET" | "POST";
  url: string;
  body: string | null;
  entity_type: "campaign_id" | "source_id" | "network_id" | null;
  entity_id: string | null;
  attempts: number;
  lease_token: string;
}

export interface DrainPostbackOutboxOptions {
  now?: () => number;
  timeoutMs?: number;
  maxItems?: number;
  /** Opportunistic request work must not claim unrelated conversions. */
  conversionId?: string;
  /** 批量受限范围（最多一片 200 个）：只领取这些 conversion 的待投递/租约过期任务。 */
  conversionIds?: string[];
  /** Wall-clock budget for claims and outbound requests; Cron may omit it. */
  budgetMs?: number;
}

export interface DrainPostbackOutboxResult {
  attempted: number;
  delivered: number;
  failed: number;
  deferred: number;
  results: PostbackResult[];
}

export const MAX_DRAIN_ITEMS = 25;

export type RetryOutboxResult =
  | {
      ok: true;
      row: {
        id: number;
        conversionId: string;
        entityType: string | null;
        entityId: string | null;
        previousState: string;
        state: "pending";
        attempts: 0;
      };
    }
  | { ok: false; code: "not_found" | "not_retryable"; currentState?: string };

/** #1188 F10：人工重发单条终态失败（state IN ('failed', 'dead')）的 outbox 任务。
 * 重置为 pending、attempts=0、清空 last_error 与租约，并设 available_at=now 以便下次 drain 立即领取。
 * 对已成功（delivered/sent）或进行中/待投递的记录返回 not_retryable（路由映射 409）。 */
export async function retryPostbackOutboxItem(db: D1Database, id: number, nowMs?: number): Promise<RetryOutboxResult> {
  const existing = await queryOne<{
    id: number;
    conversion_id: string;
    entity_type: string | null;
    entity_id: string | null;
    state: string;
  }>(db, "SELECT id, conversion_id, entity_type, entity_id, state FROM postback_outbox WHERE id = ?", [id]);
  if (!existing) return { ok: false, code: "not_found" };
  if (existing.state !== "failed" && existing.state !== "dead") {
    return { ok: false, code: "not_retryable", currentState: existing.state };
  }
  const nowIso = nowMs !== undefined ? new Date(nowMs).toISOString() : null;
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
       SET state = 'pending',
           attempts = 0,
           last_error = NULL,
           last_status = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     WHERE id = ? AND state IN ('failed', 'dead')`,
    [nowIso, nowIso, id],
  );
  if (update.changes !== 1) {
    const latest = await queryOne<{ state: string }>(db, "SELECT state FROM postback_outbox WHERE id = ?", [id]);
    if (!latest) return { ok: false, code: "not_found" };
    return { ok: false, code: "not_retryable", currentState: latest.state };
  }
  return {
    ok: true,
    row: {
      id: existing.id,
      conversionId: existing.conversion_id,
      entityType: existing.entity_type,
      entityId: existing.entity_id,
      previousState: existing.state,
      state: "pending",
      attempts: 0,
    },
  };
}
/** 批量受限范围的上限 = 导入片 size（服务端硬限 200 行）。 */
export const MAX_SCOPE_IDS = 200;
const MAX_ATTEMPTS = 8;
/** 延迟宏未就绪时的重试间隔（上下文物化为异步 job，通常数秒内补齐）。 */
const MACRO_DEFER_MS = 60_000;

function safeJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function safeSubIds(value: string | null | undefined): string[] | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 10 && parsed.every((v) => typeof v === "string")
      ? (parsed as string[])
      : null;
  } catch {
    return null;
  }
}

/** 投递时从 conversion_click_context 读取点击上下文（externalId 在 client_json，subIds 在 sub_ids_json）。
 * 无上下文行返回 null（调用方对含延迟宏的任务应延后，等待上下文 job 物化）。 */
async function conversionMacroContext(db: D1Database, conversionId: string): Promise<PostbackMacroContext | null> {
  const row = await queryOne<{ clientJson: string | null; subIdsJson: string | null }>(
    db,
    "SELECT x.client_json AS clientJson, x.sub_ids_json AS subIdsJson" +
      " FROM conversions c" +
      " LEFT JOIN conversion_click_context x ON x.campaign_id = c.campaign_id AND x.click_id = c.click_id" +
      " WHERE c.conversion_id = ?",
    [conversionId],
  );
  if (!row || (row.clientJson == null && row.subIdsJson == null)) return null;
  const client = safeJsonObject(row.clientJson);
  const subIds = safeSubIds(row.subIdsJson);
  const ctx: PostbackMacroContext = {};
  if (typeof client.externalId === "string" && client.externalId.length > 0) ctx.externalId = client.externalId;
  if (subIds && subIds.some((v) => v.length > 0)) ctx.subIds = subIds;
  return ctx;
}

/** 延迟宏无法立即解析：尝试次数内延后（等上下文），超过则终态失败并留审计原因。 */
async function deferMacroUnresolved(
  db: D1Database,
  row: OutboxRow,
  reason: string,
  nowAtMs: number,
  useJsClock: boolean,
): Promise<PostbackResult> {
  const terminal = row.attempts >= MAX_ATTEMPTS;
  const availableAt = new Date(nowAtMs + MACRO_DEFER_MS).toISOString();
  const update = await executeSql(
    db,
    "UPDATE postback_outbox" +
      " SET state = " +
      (terminal ? "'failed'" : "'pending'") +
      ", lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1, last_error = ?," +
      " available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+60 seconds'))," +
      " updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))" +
      " WHERE id = ? AND state = 'in_flight' AND lease_token = ?",
    [
      reason,
      useJsClock ? availableAt : null,
      useJsClock ? new Date(nowAtMs).toISOString() : null,
      row.id,
      row.lease_token,
    ],
  );
  console.warn({
    event: terminal ? "postback_macro_unresolved_terminal" : "postback_macro_unresolved",
    reason,
    conversion_id: row.conversion_id,
  });
  return {
    url: row.url,
    method: row.method,
    latency: 0,
    attempts: row.attempts,
    entityType: row.entity_type ?? undefined,
    entityId: row.entity_id ?? undefined,
    error: reason,
    queueState: update.changes === 1 ? (terminal ? "failed" : "deferred") : "lease_lost",
  };
}
const DEFAULT_TIMEOUT_MS = 5000;

function retryDelayMs(attempts: number): number {
  return Math.min(15_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 8), 60 * 60 * 1000);
}

type OutboxScope = { kind: "global" } | { kind: "single"; id: string } | { kind: "set"; ids: string[] };

const DUE_CLAUSE = (q: string) =>
  `((q.state = 'pending' AND q.available_at <= COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')))
   OR (q.state = 'in_flight' AND q.lease_expires_at <= COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))))`.replaceAll(
    "q.",
    q,
  );

// #629 目标内顺序合同（领取侧）：同一 (conversion, target) 的不同版本是同一目标上的有序事件，
// target_index = version * MAX_POSTBACK_TARGETS + target。新版本任务正在被并发投递（in_flight）时，
// 不能再领取旧版本：并发送达可能让旧状态晚于新状态到达并覆盖它。新版本的送达/终态由发送侧守卫处理
// （见 drainPostbackOutbox），领取侧只排除「正在投递」，避免无限期滞留。
const NEWER_IN_FLIGHT_EXCLUSION = (q: string) => ` AND NOT EXISTS (
    SELECT 1 FROM postback_outbox newer
    WHERE newer.conversion_id = ${q}conversion_id
      AND newer.target_index % ? = ${q}target_index % ?
      AND newer.target_index > ${q}target_index
      AND newer.state = 'in_flight')`;

async function claimOne(
  db: D1Database,
  nowMs: number | undefined,
  timeoutMs: number,
  scope: OutboxScope,
): Promise<OutboxRow | null> {
  // Enqueue defaults use SQLite's clock. Do not compare those values with a different JS clock.
  const now = nowMs === undefined ? null : new Date(nowMs).toISOString();
  const leaseToken = crypto.randomUUID();
  const leaseMs = Math.max(timeoutMs * 2, 30_000);
  const leaseExpiresAt = nowMs === undefined ? null : new Date(nowMs + leaseMs).toISOString();

  let selector: string;
  // 数组不整体重赋值，仅 push —— 用 const 满足 prefer-const。
  // 追加的 MAX_POSTBACK_TARGETS 绑定对应 NEWER_IN_FLIGHT_EXCLUSION 里两处 `% ?`（同一值）。
  const bindings: (string | null | number)[] =
    scope.kind === "set"
      ? [leaseToken, leaseExpiresAt, `+${leaseMs / 1000} seconds`, now, JSON.stringify(scope.ids), now, now]
      : [leaseToken, leaseExpiresAt, `+${leaseMs / 1000} seconds`, now, now, now];

  if (scope.kind === "set") {
    // 绑定 ID 集合置于 CROSS JOIN 左侧：先扫描 scope，再经唯一索引按 conversion_id=? 点查；
    // 不因全局 outbox 到期总量扫描无关 due。保留 due 判断 + ORDER BY o.id + 原子 UPDATE 领取。
    selector = `SELECT o.id FROM json_each(?) AS scope CROSS JOIN postback_outbox AS o ON o.conversion_id = scope.value
     WHERE ${DUE_CLAUSE("o.")}${NEWER_IN_FLIGHT_EXCLUSION("o.")} ORDER BY o.id LIMIT 1`;
    bindings.push(MAX_POSTBACK_TARGETS, MAX_POSTBACK_TARGETS);
  } else {
    selector = `SELECT o.id FROM postback_outbox AS o WHERE ${DUE_CLAUSE("o.")}${
      scope.kind === "single" ? " AND (? IS NULL OR o.conversion_id = ?)" : ""
    }${NEWER_IN_FLIGHT_EXCLUSION("o.")} ORDER BY o.id LIMIT 1`;
    if (scope.kind === "single") bindings.push(scope.id, scope.id);
    bindings.push(MAX_POSTBACK_TARGETS, MAX_POSTBACK_TARGETS);
  }

  return queryOne<OutboxRow>(
    db,
    `UPDATE postback_outbox
       SET state = 'in_flight', lease_token = ?,
         lease_expires_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
         attempts = attempts + 1, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       WHERE id = (
         ${selector}
       )
       RETURNING id, conversion_id, target_index, method, url, body, entity_type, entity_id, attempts, lease_token`,
    bindings,
  );
}

export async function drainPostbackOutbox(
  db: D1Database,
  options: DrainPostbackOutboxOptions = {},
): Promise<DrainPostbackOutboxResult> {
  const now = options.now ?? Date.now;
  if (options.conversionId !== undefined && (!options.conversionId || options.conversionId.length > 512))
    throw new Error("Invalid outbox conversion scope");
  // 批量受限范围：显式空集合零工作，绝不退回全局；single/multi 歧义非法集合在 DB I/O 前拒绝。
  let scope: OutboxScope = { kind: "global" };
  if (options.conversionIds !== undefined) {
    if (!Array.isArray(options.conversionIds)) throw new Error("conversionIds must be an array");
    if (options.conversionId !== undefined) throw new Error("conversionId and conversionIds are mutually exclusive");
    if (options.conversionIds.length > MAX_SCOPE_IDS) throw new Error("conversionIds exceeds " + MAX_SCOPE_IDS);
    const ids: string[] = [];
    for (const raw of options.conversionIds) {
      if (typeof raw !== "string" || raw.length === 0 || raw.length > 512)
        throw new Error("invalid conversion id in scope");
      if (!ids.includes(raw)) ids.push(raw);
    }
    if (ids.length === 0) return { attempted: 0, delivered: 0, failed: 0, deferred: 0, results: [] };
    scope = { kind: "set", ids };
  } else if (options.conversionId !== undefined) {
    scope = { kind: "single", id: options.conversionId };
  }
  const budgetMs =
    options.budgetMs === undefined
      ? Infinity
      : Number.isFinite(options.budgetMs)
        ? Math.min(25_000, Math.max(0, options.budgetMs))
        : 0;
  const deadline = now() + budgetMs;
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), 600_000)
    : DEFAULT_TIMEOUT_MS;
  const maxItems = Number.isFinite(options.maxItems ?? MAX_DRAIN_ITEMS)
    ? Math.min(Math.max(Math.trunc(options.maxItems ?? MAX_DRAIN_ITEMS), 0), MAX_DRAIN_ITEMS)
    : 0;
  const claimed: OutboxRow[] = [];

  for (let index = 0; index < maxItems; index += 1) {
    const claimAt = now();
    if (claimAt >= deadline) break;
    const row = await claimOne(
      db,
      options.now ? claimAt : undefined,
      Number.isFinite(budgetMs) ? budgetMs + timeoutMs : timeoutMs,
      scope,
    );
    if (!row) break;
    claimed.push(row);
  }

  const results = await Promise.all(
    claimed.map(async (row): Promise<PostbackResult> => {
      // Older versions persisted an inbound callback reference as an outbound target.
      // Keep those tasks for audit, but prevent Cron, replays and manual retries from sending them.
      if (row.entity_type === "network_id") {
        const update = await executeSql(
          db,
          `UPDATE postback_outbox SET state='failed', last_error='callback_reference_not_outbound',
            lease_token=NULL, lease_expires_at=NULL, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id=? AND state='in_flight' AND lease_token=?`,
          [row.id, row.lease_token],
        );
        return {
          url: row.url,
          method: row.method,
          latency: 0,
          attempts: row.attempts,
          entityType: "network_id",
          entityId: row.entity_id ?? undefined,
          error: "callback_reference_not_outbound",
          queueState: update.changes === 1 ? "failed" : "lease_lost",
        };
      }
      const remainingMs = Math.min(timeoutMs, deadline - now());
      if (remainingMs <= 0) {
        const update = await executeSql(
          db,
          `UPDATE postback_outbox
          SET state = 'pending', lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1
          WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
          [row.id, row.lease_token],
        );
        return {
          url: row.url,
          method: row.method,
          latency: 0,
          attempts: row.attempts - 1,
          error: "Background delivery budget exhausted",
          queueState: update.changes === 1 ? "deferred" : "lease_lost",
        };
      }
      // #629 目标内顺序合同（发送侧守卫）：旧版本的重试若在新版本已送达/终态之后补发，会覆盖
      // 接收方已收到的新状态。版本编码于 target_index = version * MAX_POSTBACK_TARGETS + target。
      // 同一 (conversion, target) 存在更新版本的终态（delivered/failed）→ 本任务作废但保留审计；
      // 仅存在更新版本正在投递（in_flight）→ 释放租约稍后重估，绝不并发逆序送达。
      const guardAtMs = now();
      const target = row.target_index % MAX_POSTBACK_TARGETS;
      const newerBlocking = await queryOne<{ state: string }>(
        db,
        `SELECT state FROM postback_outbox
           WHERE conversion_id = ? AND target_index % ? = ? AND target_index > ?
             AND state IN ('delivered', 'failed', 'in_flight')
           ORDER BY target_index DESC LIMIT 1`,
        [row.conversion_id, MAX_POSTBACK_TARGETS, target, row.target_index],
      );
      if (newerBlocking) {
        const guardAt = new Date(guardAtMs).toISOString();
        if (newerBlocking.state === "in_flight") {
          const update = await executeSql(
            db,
            `UPDATE postback_outbox
               SET state = 'pending', lease_token = NULL, lease_expires_at = NULL,
                   attempts = attempts - 1, last_error = ?,
                   updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
            ["newer_version_in_flight", options.now ? guardAt : null, row.id, row.lease_token],
          );
          return {
            url: row.url,
            method: row.method,
            latency: 0,
            attempts: row.attempts - 1,
            error: "newer_version_in_flight",
            queueState: update.changes === 1 ? "deferred" : "lease_lost",
          };
        }
        const update = await executeSql(
          db,
          `UPDATE postback_outbox
             SET state = 'failed', last_error = ?, lease_token = NULL, lease_expires_at = NULL,
                 last_status = NULL, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
          ["superseded_by_newer_version", options.now ? guardAt : null, row.id, row.lease_token],
        );
        return {
          url: row.url,
          method: row.method,
          latency: 0,
          attempts: row.attempts,
          entityType: row.entity_type ?? undefined,
          entityId: row.entity_id ?? undefined,
          error: "superseded_by_newer_version",
          queueState: update.changes === 1 ? "failed" : "lease_lost",
        };
      }
      // 延迟宏：投递前用点击上下文（conversion_click_context）解析 {external_id}/{sub_id_1..10}。
      // 上下文未就绪/值缺失 → 延后重试，绝不把字面量宏（400 铁证）发往对端。
      const macroCtx = await conversionMacroContext(db, row.conversion_id);
      let sendUrl = row.url;
      if (hasDeferredPostbackMacro(row.url)) {
        if (macroCtx === null) {
          return deferMacroUnresolved(db, row, "conversion_context_unavailable", guardAtMs, options.now !== undefined);
        }
        const resolved = resolvePostbackDeferredMacros(row.url, macroCtx);
        if (resolved.unresolved.length > 0) {
          return deferMacroUnresolved(db, row, "postback_macro_unresolved", guardAtMs, options.now !== undefined);
        }
        sendUrl = resolved.url;
      } else if (macroCtx !== null) {
        const unknown = findUnknownPostbackMacros(row.url);
        if (unknown.length > 0)
          console.warn({
            event: "postback_unknown_macro",
            macros: unknown,
            conversion_id: row.conversion_id,
            url: row.url,
          });
      }
      const request: PostbackRequest = {
        url: sendUrl,
        method: row.method,
        body: row.body ?? undefined,
        idempotencyKey: `${row.conversion_id}:${row.target_index}`,
      };
      const [result] = await sendPostbackRequests([request], remainingMs, 0);
      const finishedAtMs = now();
      const finishedAt = new Date(finishedAtMs).toISOString();
      const delivered = result.status !== undefined && result.status >= 200 && result.status < 300;
      const owner = {
        entityType: row.entity_type ?? undefined,
        entityId: row.entity_id ?? undefined,
      };

      if (delivered) {
        const update = await executeSql(
          db,
          `UPDATE postback_outbox
             SET state = 'delivered', lease_token = NULL, lease_expires_at = NULL,
                 last_status = ?, last_error = NULL,
                 delivered_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                 updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
          [result.status, options.now ? finishedAt : null, options.now ? finishedAt : null, row.id, row.lease_token],
        );
        return {
          ...result,
          ...owner,
          attempts: row.attempts,
          queueState: update.changes === 1 ? "delivered" : "lease_lost",
        };
      }

      const retryable =
        result.error !== "invalid_outbound_url" &&
        (result.status === undefined ||
          result.status === 408 ||
          result.status === 425 ||
          result.status === 429 ||
          result.status >= 500);
      const terminal = !retryable || row.attempts >= MAX_ATTEMPTS;
      const nextAttempt = new Date(finishedAtMs + retryDelayMs(row.attempts)).toISOString();
      const update = await executeSql(
        db,
        `UPDATE postback_outbox
             SET state = ?, available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
                 lease_token = NULL, lease_expires_at = NULL,
                 last_status = ?, last_error = ?, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
        [
          terminal ? "failed" : "pending",
          options.now ? nextAttempt : null,
          `+${retryDelayMs(row.attempts) / 1000} seconds`,
          result.status ?? null,
          result.error ?? (result.status === undefined ? "network error" : `HTTP ${result.status}`),
          options.now ? finishedAt : null,
          row.id,
          row.lease_token,
        ],
      );
      const updated = update.changes === 1;
      return {
        ...result,
        ...owner,
        attempts: row.attempts,
        queueState: updated ? (terminal ? "failed" : "deferred") : "lease_lost",
      };
    }),
  );

  return {
    attempted: results.length,
    delivered: results.filter((item) => item.queueState === "delivered").length,
    failed: results.filter((item) => item.queueState === "failed").length,
    deferred: results.filter((item) => item.queueState === "deferred" || item.queueState === "lease_lost").length,
    results,
  };
}
