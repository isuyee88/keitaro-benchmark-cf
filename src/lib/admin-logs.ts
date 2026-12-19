// admin-logs.ts —— admin_logs 批量插入辅助（#137 PR-1）
// postback 出站日志落痕（软指标表，失败不阻断主流程）
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { executeBatch, prepareStmt } from "../infra/db";
import type { PostbackResult } from "./postback-outbound";
import { sanitizeLoggedUrl } from "./outbound-url";

export interface AdminLogEntry {
  category: string; // postback|cron|import|maintenance
  entityType?: string; // campaign_id|source_id|network_id
  entityId?: string;
  action: string; // outbound_fetch|rollup|import_conversions
  method?: string; // GET|POST（postback 专用）
  url?: string; // 出站 URL（postback 专用）
  status?: number; // HTTP 状态码（postback 专用）
  error?: string; // 错误信息（timeout|fetch failed）
  latencyMs?: number; // 延迟毫秒（postback 专用）
  metadata?: string; // JSON 格式扩展字段
}

/** 批量插入 admin_logs（postback 出站结果 → 日志行）。
 * 失败不抛错（软指标表，不阻断主流程）；返回插入数。
 */
export async function batchInsertAdminLogs(db: D1Database, entries: AdminLogEntry[]): Promise<number> {
  if (entries.length === 0) return 0;

  const stmts: D1PreparedStatement[] = entries.map((e) =>
    prepareStmt(
      db,
      `INSERT INTO admin_logs
          (category, entity_type, entity_id, action, method, url, status, error, latency_ms, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        e.category,
        e.entityType ?? null,
        e.entityId ?? null,
        e.action,
        e.method ?? null,
        e.url ?? null,
        e.status ?? null,
        e.error ?? null,
        e.latencyMs ?? null,
        e.metadata ?? null,
      ],
    ),
  );

  try {
    await executeBatch(db, stmts);
    return entries.length;
  } catch (err) {
    // 软指标表写入失败不阻断主流程，但不静默：打结构化告警便于运维巡检。
    console.warn("[admin_logs] batch insert failed", {
      count: entries.length,
      actions: entries.map((e) => e.action),
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}

export interface AuditContextLike {
  env: { DB?: D1Database };
  executionCtx?: { waitUntil(promise: Promise<unknown>): void };
}

/**
 * 写入单条/多条审计日志：
 * - 有 executionCtx.waitUntil 时异步挂载（不阻塞主响应）；
 * - 测试环境或无 executionCtx 时直接 await；
 * - 写入失败或 DB 不可用时不阻断主流程，但打印 console.warn 告警（不静默）。
 */
export async function writeAuditLogs(c: AuditContextLike, entries: AdminLogEntry[]): Promise<void> {
  if (entries.length === 0 || !c.env?.DB) return;
  const db = c.env.DB;
  const task = batchInsertAdminLogs(db, entries)
    .then((inserted) => {
      if (inserted === 0) {
        console.warn("[audit] admin_logs write inserted 0 rows", {
          actions: entries.map((e) => e.action),
        });
      }
    })
    .catch((err) => {
      console.warn("[audit] admin_logs write failed", {
        actions: entries.map((e) => e.action),
        error: err instanceof Error ? err.message : String(err),
      });
    });

  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === "function") {
      c.executionCtx.waitUntil(task);
      return;
    }
  } catch {
    // Hono 在无 executionCtx 的测试环境中访问 c.executionCtx 会抛错，回退直接 await。
  }
  await task;
}

/** postback 出站结果 → admin_logs 条目（category=postback, action=outbound_fetch）。 */
export function postbackResultsToLogs(
  results: PostbackResult[],
  fallbackEntityType?: "campaign_id" | "source_id" | "network_id",
  fallbackEntityId?: string,
): AdminLogEntry[] {
  return results.map((r) => ({
    category: "postback",
    entityType: r.entityType ?? fallbackEntityType,
    entityId: r.entityId ?? fallbackEntityId,
    action: "outbound_fetch",
    method: r.method,
    url: sanitizeLoggedUrl(r.url),
    status: r.status,
    error: r.error,
    latencyMs: r.latency,
    metadata: JSON.stringify({
      attempts: r.attempts,
      ...(r.queueState ? { queueState: r.queueState } : {}),
      ...(r.conversionId ? { conversion_id: r.conversionId } : {}),
      ...(r.clickId ? { click_id: r.clickId } : {}),
      ...(r.conversionStatus ? { conversion_status: r.conversionStatus } : {}),
      ...(r.revenue != null ? { revenue: r.revenue } : {}),
      ...(r.payout != null ? { payout: r.payout } : {}),
      ...(r.currency ? { currency: r.currency } : {}),
      ...(r.targetIndex != null ? { target_index: r.targetIndex } : {}),
      ...(r.retryable !== undefined ? { retryable: r.retryable } : {}),
      ...(r.terminal !== undefined ? { terminal: r.terminal } : {}),
      ...(r.failureReason ? { failure_reason: r.failureReason } : {}),
      ...(r.nextAttemptAt ? { next_attempt_at: r.nextAttemptAt } : {}),
    }),
  }));
}
