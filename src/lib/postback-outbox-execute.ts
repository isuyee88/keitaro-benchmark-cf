// postback-outbox-execute.ts —— 领取后单行 outbox 投递管线（与领取/重试/汇总解耦）。
// 从 postback-outbox.ts 抽出：conversionMacroContext / deferMacroUnresolved / retryDelayMs
// 与每行投递体，使表入口文件回落到 <400 行并把单 HTTP 投递逻辑收敛为可单测的聚集函数。
// 语义与前身完全一致：#629 目标内顺序守卫、延迟宏延后重试、众筹 budget、恒定投递顺序等。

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
import type { OutboxRow } from "./postback-outbox";

export const DEFAULT_TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 8;
/** 延迟宏未就绪时的重试间隔（上下文物化为异步 job，通常数秒内补齐）。 */
const MACRO_DEFER_MS = 60_000;

export interface OutboxDeliveryDeps {
  timeoutMs: number;
  deadline: number;
  now: () => number;
  /** true = 调用方注入确定性时钟（options.now），SQL 时间戳改用 JS 时钟避免口径混用。 */
  deterministic: boolean;
}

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
    retryable: !terminal,
    terminal,
    ...(terminal ? { failureReason: "macro_unresolved" } : { nextAttemptAt: availableAt }),
  };
}

function retryDelayMs(attempts: number): number {
  return Math.min(15_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 8), 60 * 60 * 1000);
}

/** 旧版本回调引用当成出站目标的存量任务：保留审计、标记终态失败、绝不外发。 */
async function failNetworkReference(db: D1Database, row: OutboxRow): Promise<PostbackResult> {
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
    retryable: false,
    terminal: true,
    failureReason: "callback_reference_not_outbound",
  };
}

/** 时钟预算耗尽：释放租约回 pending 并回滚一次 attempts（keepalive 语义），留审计原因。 */
async function deferBudgetExhausted(db: D1Database, row: OutboxRow): Promise<PostbackResult> {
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
    retryable: update.changes === 1,
    terminal: false,
  };
}

/** #629 目标内顺序合同（发送侧守卫）：不得让旧版本在新版本之后逆序送达。
 * 返回 PostbackResult 表示已经处理（deferred/superseded）；返回 null 表示可继续投递。 */
async function guardNewerDelivery(
  db: D1Database,
  row: OutboxRow,
  deps: OutboxDeliveryDeps,
  guardAtMs: number,
): Promise<PostbackResult | null> {
  const target = row.target_index % MAX_POSTBACK_TARGETS;
  const newerBlocking = await queryOne<{ state: string }>(
    db,
    `SELECT state FROM postback_outbox
       WHERE conversion_id = ? AND target_index % ? = ? AND target_index > ?
         AND state IN ('delivered', 'failed', 'in_flight')
       ORDER BY target_index DESC LIMIT 1`,
    [row.conversion_id, MAX_POSTBACK_TARGETS, target, row.target_index],
  );
  if (!newerBlocking) return null;
  const guardAt = new Date(guardAtMs).toISOString();
  if (newerBlocking.state === "in_flight") {
    const update = await executeSql(
      db,
      `UPDATE postback_outbox
         SET state = 'pending', lease_token = NULL, lease_expires_at = NULL,
             attempts = attempts - 1, last_error = ?,
             updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
      ["newer_version_in_flight", deps.deterministic ? guardAt : null, row.id, row.lease_token],
    );
    return {
      url: row.url,
      method: row.method,
      latency: 0,
      attempts: row.attempts - 1,
      error: "newer_version_in_flight",
      queueState: update.changes === 1 ? "deferred" : "lease_lost",
      retryable: update.changes === 1,
      terminal: false,
    };
  }
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
       SET state = 'failed', last_error = ?, lease_token = NULL, lease_expires_at = NULL,
           last_status = NULL, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
    ["superseded_by_newer_version", deps.deterministic ? guardAt : null, row.id, row.lease_token],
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
    retryable: false,
    terminal: true,
    failureReason: "superseded_by_newer_version",
  };
}

type MacroResolution =
  | { kind: "send"; sendUrl: string }
  | { kind: "defer"; reason: "conversion_context_unavailable" | "postback_macro_unresolved" };

/** 投递前解析延迟宏 {external_id}/{sub_id_1..10}：上下文缺失/未解析 → 延后重试，
 * 决不把字面量宏发往对端；非延迟宏但上下文已存在时仅告警未知宏。 */
async function resolveMacroTarget(db: D1Database, row: OutboxRow): Promise<MacroResolution> {
  const macroCtx = await conversionMacroContext(db, row.conversion_id);
  if (!hasDeferredPostbackMacro(row.url)) {
    if (macroCtx !== null) {
      const unknown = findUnknownPostbackMacros(row.url);
      if (unknown.length > 0)
        console.warn({
          event: "postback_unknown_macro",
          macros: unknown,
          conversion_id: row.conversion_id,
          url: row.url,
        });
    }
    return { kind: "send", sendUrl: row.url };
  }
  if (macroCtx === null) return { kind: "defer", reason: "conversion_context_unavailable" };
  const resolved = resolvePostbackDeferredMacros(row.url, macroCtx);
  if (resolved.unresolved.length > 0) return { kind: "defer", reason: "postback_macro_unresolved" };
  return { kind: "send", sendUrl: resolved.url };
}

function isRetryableResult(result: PostbackResult): boolean {
  return (
    result.error !== "invalid_outbound_url" &&
    (result.status === undefined ||
      result.status === 408 ||
      result.status === 425 ||
      result.status === 429 ||
      result.status >= 500)
  );
}

function failureDisposition(
  result: PostbackResult,
  attempts: number,
): { retryableFailure: boolean; terminal: boolean; failureReason?: string } {
  const retryableFailure = isRetryableResult(result);
  const terminal = !retryableFailure || attempts >= MAX_ATTEMPTS;
  return {
    retryableFailure,
    terminal,
    ...(terminal ? { failureReason: retryableFailure ? "max_attempts" : "non_retryable_status" } : {}),
  };
}

/** 发送未成功（非 2xx 或无状态）：按 retryable 与 attempts 写 pending(指数退避) 或终态 failed。 */
async function settleFailure(
  db: D1Database,
  row: OutboxRow,
  result: PostbackResult,
  finishedAtMs: number,
  deps: OutboxDeliveryDeps,
): Promise<PostbackResult> {
  const { terminal, failureReason } = failureDisposition(result, row.attempts);
  const finishedAt = new Date(finishedAtMs).toISOString();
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
      deps.deterministic ? nextAttempt : null,
      `+${retryDelayMs(row.attempts) / 1000} seconds`,
      result.status ?? null,
      result.error ?? (result.status === undefined ? "network error" : `HTTP ${result.status}`),
      deps.deterministic ? finishedAt : null,
      row.id,
      row.lease_token,
    ],
  );
  const updated = update.changes === 1;
  return {
    ...result,
    entityType: row.entity_type ?? undefined,
    entityId: row.entity_id ?? undefined,
    attempts: row.attempts,
    queueState: updated ? (terminal ? "failed" : "deferred") : "lease_lost",
    retryable: updated ? !terminal : false,
    terminal: updated ? terminal : false,
    ...(failureReason ? { failureReason } : {}),
    ...(terminal ? {} : { nextAttemptAt: nextAttempt }),
  };
}

/** 发送并落地终态：2xx → delivered；其余转 settleFailure 写 pending(backoff) 或 failed。 */
async function finishSend(
  db: D1Database,
  row: OutboxRow,
  request: PostbackRequest,
  remainingMs: number,
  deps: OutboxDeliveryDeps,
): Promise<PostbackResult> {
  const [result] = await sendPostbackRequests([request], remainingMs, 0);
  const finishedAtMs = deps.now();
  const finishedAt = new Date(finishedAtMs).toISOString();
  const delivered = result.status !== undefined && result.status >= 200 && result.status < 300;

  if (delivered) {
    const update = await executeSql(
      db,
      `UPDATE postback_outbox
         SET state = 'delivered', lease_token = NULL, lease_expires_at = NULL,
             last_status = ?, last_error = NULL,
             delivered_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
             updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
      [
        result.status,
        deps.deterministic ? finishedAt : null,
        deps.deterministic ? finishedAt : null,
        row.id,
        row.lease_token,
      ],
    );
    return {
      ...result,
      entityType: row.entity_type ?? undefined,
      entityId: row.entity_id ?? undefined,
      attempts: row.attempts,
      queueState: update.changes === 1 ? "delivered" : "lease_lost",
      retryable: false,
      terminal: false,
    };
  }

  return settleFailure(db, row, result, finishedAtMs, deps);
}

/** 投递单条已领取 outbox 任务（claimOne 与投递解耦；scope/conversionIds 校验在入口层）。 */
export async function deliverOutboxRow(
  db: D1Database,
  row: OutboxRow,
  deps: OutboxDeliveryDeps,
): Promise<PostbackResult> {
  // Older versions persisted an inbound callback reference as an outbound target.
  if (row.entity_type === "network_id") return failNetworkReference(db, row);
  const remainingMs = Math.min(deps.timeoutMs, deps.deadline - deps.now());
  if (remainingMs <= 0) return deferBudgetExhausted(db, row);

  const guardAtMs = deps.now();
  const guard = await guardNewerDelivery(db, row, deps, guardAtMs);
  if (guard) return guard;

  const macro = await resolveMacroTarget(db, row);
  if (macro.kind === "defer") return deferMacroUnresolved(db, row, macro.reason, guardAtMs, deps.deterministic);
  const request: PostbackRequest = {
    url: macro.sendUrl,
    method: row.method,
    body: row.body ?? undefined,
    idempotencyKey: `${row.conversion_id}:${row.target_index}`,
  };
  return finishSend(db, row, request, remainingMs, deps);
}
