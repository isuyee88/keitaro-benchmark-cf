// admin-logs.ts —— admin_logs 批量插入辅助（#137 PR-1）
// postback 出站日志落痕（软指标表，失败不阻断主流程）
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { executeBatch, prepareStmt } from "../infra/db";
import type { PostbackResult } from "./postback-outbound";
import { redactOutboundPostbackUrl } from "./outbound-url";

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
  } catch {
    // 软指标表写入失败不阻断主流程（转化已幂等落库）
    return 0;
  }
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
    url: redactOutboundPostbackUrl(r.url),
    status: r.status,
    error: r.error,
    latencyMs: r.latency,
    metadata: JSON.stringify({ attempts: r.attempts, ...(r.queueState ? { queueState: r.queueState } : {}) }),
  }));
}
