// postback-outbox-execute.ts —— 领取后单行 outbox 投递管线（与领取/重试/汇总解耦）。
// 从 postback-outbox.ts 抽出：conversionMacroContext / deferMacroUnresolved / retryDelayMs
// 与每行投递体，使表入口文件回落到 <400 行并把单 HTTP 投递逻辑收敛为可单测的聚集函数。
// 语义与前身完全一致：#629 目标内顺序守卫、延迟宏延后重试、众筹 budget、恒定投递顺序等。

import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryOne } from "../infra/db";
import { sendPostbackRequests, type PostbackRequest, type PostbackResult } from "./postback-outbound";
import { MAX_POSTBACK_TARGETS } from "./outbound-url";
import type { OutboxRow } from "./postback-outbox";
import { resolveMacroTarget, type MacroContextFallback } from "./postback-outbox-macros";
import type { CapiSecretEnv } from "./capi/types";
import { deliverCapiOutboxRow } from "./postback-outbox-capi";
import {
  checkOutboundHostBreaker,
  recordOutboundHostFailure,
  recordOutboundHostSuccess,
} from "./outbound-host-breaker";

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
  /** D1 点击上下文缺失时的兜底宏解析器（生产接线 = AE 点击事件）。 */
  macroContextFallback?: MacroContextFallback;
  /** 可选覆盖重试基础退避（ms，默认 15000ms）。 */
  baseRetryDelayMs?: number;
  /** CAPI 渠道出站密钥上下文（#1746 C2-5）。 */
  capiEnv?: CapiSecretEnv;
  /** 可选自定义 fetch（CAPI 单测注入）。 */
  fetchImpl?: typeof fetch;
  /** 确定性时钟下是否启用按 host 熔断器（默认生产启用、deterministic 测试关闭除非显式开启）。 */
  useHostBreaker?: boolean;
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

function retryDelayMs(attempts: number, deterministic = false, baseDelayMs = 15_000): number {
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs >= 1_000 ? baseDelayMs : 15_000;
  const cap = Math.min(safeBase * 2 ** Math.min(Math.max(attempts - 1, 0), 8), 60 * 60 * 1000);
  if (deterministic) return cap;
  return Math.max(1_000, Math.round(Math.random() * cap));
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

/** 时钟预算耗尽：释放租约回 pending、推进 available_at 防空转并回滚一次 attempts（keepalive 语义）。 */
async function deferBudgetExhausted(db: D1Database, row: OutboxRow, deps: OutboxDeliveryDeps): Promise<PostbackResult> {
  const nowMs = deps.now();
  const nowIso = new Date(nowMs).toISOString();
  const availableAt = new Date(nowMs + 30_000).toISOString();
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
      SET state = 'pending', lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1,
          available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds')),
          last_error = 'budget_deferred',
          updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
    [deps.deterministic ? availableAt : null, deps.deterministic ? nowIso : null, row.id, row.lease_token],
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
    ...(update.changes === 1 ? { nextAttemptAt: availableAt } : {}),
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
  const delayMs = retryDelayMs(row.attempts, deps.deterministic, deps.baseRetryDelayMs);
  const nextAttempt = new Date(finishedAtMs + delayMs).toISOString();
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
         SET state = ?, url = ?, available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
             lease_token = NULL, lease_expires_at = NULL,
             last_status = ?, last_error = ?, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
    [
      terminal ? "failed" : "pending",
      result.url,
      deps.deterministic ? nextAttempt : null,
      `+${delayMs / 1000} seconds`,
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

/** 目标 host 熔断中：释放租约回 pending 并延后至熔断窗口结束，避免空转消耗 subrequest（#1746 C2-10）。 */
async function deferHostCircuitOpen(
  db: D1Database,
  row: OutboxRow,
  openUntilMs: number,
  deps: OutboxDeliveryDeps,
): Promise<PostbackResult> {
  const nowMs = deps.now();
  const delaySec = Math.max(1, Math.ceil((openUntilMs - nowMs) / 1000));
  const availableAt = new Date(openUntilMs).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
      SET state = 'pending', lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1,
          available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
          last_error = 'host_circuit_open',
          updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
    [
      deps.deterministic ? availableAt : null,
      `+${delaySec} seconds`,
      deps.deterministic ? nowIso : null,
      row.id,
      row.lease_token,
    ],
  );
  return {
    url: row.url,
    method: row.method,
    latency: 0,
    attempts: row.attempts - 1,
    error: "host_circuit_open",
    queueState: update.changes === 1 ? "deferred" : "lease_lost",
    retryable: update.changes === 1,
    terminal: false,
    ...(update.changes === 1 ? { nextAttemptAt: availableAt } : {}),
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
  const breakerActive = deps.useHostBreaker ?? !deps.deterministic;
  const [result] = await sendPostbackRequests([request], remainingMs, 0);
  const finishedAtMs = deps.now();
  const finishedAt = new Date(finishedAtMs).toISOString();
  const delivered = result.status !== undefined && result.status >= 200 && result.status < 300;
  if (breakerActive) {
    const isTransientHostFault =
      result.error !== "invalid_outbound_url" && (result.status === undefined || result.status >= 500);
    if (isTransientHostFault) recordOutboundHostFailure(request.url, finishedAtMs);
    else recordOutboundHostSuccess(request.url);
  }

  if (delivered) {
    const update = await executeSql(
      db,
      `UPDATE postback_outbox
         SET state = 'delivered', url = ?, lease_token = NULL, lease_expires_at = NULL,
             last_status = ?, last_error = NULL,
             delivered_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
             updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
      [
        request.url,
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

/** 投递单条已领取 outbox 任务（按 channel 分派 s2s / CAPI；scope 校验在入口层）。 */
export async function deliverOutboxRow(
  db: D1Database,
  row: OutboxRow,
  deps: OutboxDeliveryDeps,
): Promise<PostbackResult> {
  if (row.channel && row.channel !== "s2s") {
    return deliverCapiOutboxRow(db, row, deps);
  }
  // Older versions persisted an inbound callback reference as an outbound target.
  if (row.entity_type === "network_id") return failNetworkReference(db, row);
  const remainingMs = Math.min(deps.timeoutMs, deps.deadline - deps.now());
  if (remainingMs <= 0) return deferBudgetExhausted(db, row, deps);

  const guardAtMs = deps.now();
  const guard = await guardNewerDelivery(db, row, deps, guardAtMs);
  if (guard) return guard;

  const macro = await resolveMacroTarget(db, row, deps.macroContextFallback);
  if (macro.kind === "defer") return deferMacroUnresolved(db, row, macro.reason, guardAtMs, deps.deterministic);
  const breakerActive = deps.useHostBreaker ?? !deps.deterministic;
  if (breakerActive) {
    const breaker = checkOutboundHostBreaker(macro.sendUrl, guardAtMs);
    if (breaker.open && breaker.openUntilMs) return deferHostCircuitOpen(db, row, breaker.openUntilMs, deps);
  }
  const request: PostbackRequest = {
    url: macro.sendUrl,
    method: row.method,
    body: row.body ?? undefined,
    idempotencyKey: `${row.conversion_id}:${row.target_index}`,
  };
  return finishSend(db, row, request, remainingMs, deps);
}
