/**
 * pii-redaction.ts —— #1198 F5 字段级 PII 脱敏与读取/导出审计。
 *
 * - `administrator` 保留完整 `requestContext`（用于风控排查），并异步记录 `privacy:pii_read` 审计。
 * - 非管理员（如 `member` 只读成员或未显式赋 `role=administrator` 的令牌）自动截断 IP（IPv4 `/24`、IPv6 `/48`）
 *   并脱敏高熵指纹/原始 UA 字段（`ja3`/`ja4`/`user_agent`/`ua`/`raw_ua`/`accept_language`）。
 *
 * @module lib/pii-redaction
 */
import type { Context } from "hono";
import type { Env } from "../types";
import { adminClaimsOf, isAdministratorClaims } from "./auth";
import type { AdminClaims } from "./jwt";
import type { loadClicksPage } from "./clicks-query";
import { truncateIpAddress, type ClickRequestContext } from "./click-request-context";
import { batchInsertAdminLogs } from "./admin-logs";

export type ClicksPageResult = Awaited<ReturnType<typeof loadClicksPage>>;
export type ClickPageRow = ClicksPageResult["rows"][number];

const REDACTED_MARKER = "[redacted]";
const IP_FIELDS = new Set(["ip", "client_ip", "raw_ip"]);
const SENSITIVE_FINGERPRINT_FIELDS = new Set(["ja3", "ja4", "user_agent", "ua", "raw_ua", "accept_language"]);

/** 对单条 `ClickRequestContext` 执行字段级 PII 脱敏（保留国家/ASN/colo/bot_score 等非 PII 维度）。 */
export function redactRequestContext(ctx: ClickRequestContext): ClickRequestContext {
  const out: ClickRequestContext = {};
  for (const [key, value] of Object.entries(ctx)) {
    if (IP_FIELDS.has(key)) {
      out[key] = typeof value === "string" ? (truncateIpAddress(value) ?? REDACTED_MARKER) : REDACTED_MARKER;
      continue;
    }
    if (SENSITIVE_FINGERPRINT_FIELDS.has(key)) {
      out[key] = REDACTED_MARKER;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** 按管理员角色对点击明细页进行字段级 PII 脱敏（fail-closed：仅显式 `administrator` 放行原始 PII）。 */
export function redactClicksPageForClaims(
  page: ClicksPageResult,
  claims: AdminClaims | null | undefined,
): ClicksPageResult & { piiRedacted: boolean } {
  if (isAdministratorClaims(claims)) {
    return { ...page, piiRedacted: false };
  }
  const rows: ClickPageRow[] = page.rows.map((row) => ({
    ...row,
    requestContext: redactRequestContext(row.requestContext),
  }));
  return { ...page, rows, piiRedacted: true };
}

/** 非阻塞记录 PII 读取/导出审计日志（写入 `admin_logs`，`category='privacy'`）。 */
export function recordPiiAuditEvent(
  c: Context<{ Bindings: Env }>,
  action: "pii_read" | "pii_export",
  metadata: Record<string, unknown>,
): void {
  const db = c.env?.DB;
  if (!db || typeof (db as { prepare?: unknown }).prepare !== "function") return;
  const claims = adminClaimsOf(c);
  const actor = claims?.sub ?? "unknown";
  const task = batchInsertAdminLogs(db, [
    {
      category: "privacy",
      entityType: "clicks",
      entityId: actor,
      action,
      status: 200,
      metadata: JSON.stringify({ actor, role: claims?.role ?? "unknown", ...metadata }),
    },
  ]).catch(() => {});
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    /* app.request tests may lack ExecutionContext */
  }
}
