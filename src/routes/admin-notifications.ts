// routes/admin-notifications.ts —— #541 通知中心：只读聚合现有运维信号，不新建写路径。
// GET /api/admin/notifications?limit=20
//   身份：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复鉴权。
//   信号源（全部 SELECT，服务端零写入；未读标记由前端 localStorage 承担，
//   满足 #541 验收「通知读取为只读查询，不引入新的写放大」）：
//     rollup   : rollup_runs.ok = 0（汇总任务失败，Cron 每分钟实际运行，失败行持续可读）
//     postback : admin_logs category=postback action=outbound_fetch
//                且 (error 非空 或 status >= 400)（出站回传失败，URL 经脱敏仅留 origin）
//     domain   : domains.check_status = 'fail' 且未归档（域名健康失败，cron 每小时落点）
//   返回 items 统一信封（id/kind/severity/at/detail/entity），按 at 降序、合计上限 limit。
//   kind 的展示标题/跳转路由属于前端 i18n 职责，API 只给原始事实，避免语言耦合。
import { Hono } from "hono";

import type { Env } from "../types";
import { queryAll } from "../infra/db";
import { edgeCache, readThroughEdgeJson } from "../infra/cache";
import { notificationsCacheTtlSeconds } from "../lib/env-tuning";
import { redactOutboundPostbackUrl } from "../lib/outbound-url";

export const adminNotifications = new Hono<{ Bindings: Env }>();

export type NotificationKind = "rollup" | "postback" | "domain" | "alarm";
export type NotificationSeverity = "error" | "warning";

export interface AdminNotification {
  /** 稳定去重键（如 rollup:2026-11-28T00:00:00.000Z）；同一信号重试不重复展示源。 */
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  /** ISO UTC 时间（各表均为 strftime '%Y-%m-%dT%H:%M:%fZ'，字典序即时间序）。 */
  at: string;
  /** 原始事实文本（服务端语言无关）：rollup=错误信息、postback=脱敏目标+状态、domain=主机名。 */
  detail: string;
  /** 可跳转对象维度；无业务对象时为 null。 */
  entity: { type: string; id: string } | null;
}

export interface NotificationsResponse {
  ok: true;
  generatedAt: string;
  limit: number;
  items: AdminNotification[];
}

/** 每类信号各自取前 N 条，再合并截断，避免单类铺满整个列表。 */
const PER_KIND_LIMIT = 3;

function parseLimit(raw: string | null): number {
  const value = Number(raw);
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value > 50) return 20;
  return value;
}

async function readRollupFailures(db: D1Database, limit: number): Promise<AdminNotification[]> {
  const rows = await queryAll<{ hour_utc: string; error: string | null; updated_at: string }>(
    db,
    "SELECT hour_utc, error, updated_at FROM rollup_runs WHERE ok = 0 ORDER BY updated_at DESC LIMIT ?",
    [limit],
  );
  return rows.map((row) => ({
    id: `rollup:${row.hour_utc}`,
    kind: "rollup" as const,
    severity: "error" as const,
    at: row.updated_at,
    detail: row.error && row.error.trim() ? row.error : row.hour_utc,
    entity: null,
  }));
}

async function readPostbackFailures(db: D1Database, limit: number): Promise<AdminNotification[]> {
  const rows = await queryAll<{
    id: number;
    created_at: string;
    entity_type: string | null;
    entity_id: string | null;
    method: string | null;
    url: string;
    error: string | null;
    status: number | null;
  }>(
    db,
    `SELECT id, created_at, entity_type, entity_id, method, url, error, status
         FROM admin_logs
        WHERE category = 'postback' AND action = 'outbound_fetch'
          AND ((error IS NOT NULL AND error != '') OR (status IS NOT NULL AND status >= 400))
        ORDER BY id DESC LIMIT ?`,
    [limit],
  );
  return rows.map((row) => {
    const parts: string[] = [];
    if (row.method) parts.push(row.method);
    parts.push(redactOutboundPostbackUrl(row.url));
    if (row.status !== null) parts.push(`HTTP ${row.status}`);
    if (row.error && row.error.trim() && row.error !== "http_error") parts.push(row.error);
    return {
      id: `postback:${row.id}`,
      kind: "postback" as const,
      severity: "error" as const,
      at: row.created_at,
      detail: parts.join(" · "),
      entity: row.entity_type && row.entity_id ? { type: row.entity_type, id: row.entity_id } : null,
    };
  });
}

async function readDomainFailures(db: D1Database, limit: number): Promise<AdminNotification[]> {
  const rows = await queryAll<{
    id: number | string;
    hostname: string;
    last_checked_at: string;
    error_note: string | null;
  }>(
    db,
    `SELECT id, hostname, last_checked_at, error_note
         FROM domains
        WHERE archived_at IS NULL AND check_status = 'fail' AND last_checked_at IS NOT NULL
        ORDER BY last_checked_at DESC LIMIT ?`,
    [limit],
  );
  return rows.map((row) => {
    // 错误摘要可能较长（≤500），截断到可读长度；主机名是主事实，摘要仅作补充。
    const summary = row.error_note?.trim() ? `：${row.error_note.trim().slice(0, 120)}` : "";
    return {
      id: `domain:${row.id}`,
      kind: "domain" as const,
      severity: "warning" as const,
      at: row.last_checked_at,
      detail: `${row.hostname}${summary}`,
      entity: { type: "domain", id: String(row.id) },
    };
  });
}

async function readAlarmNotifications(db: D1Database, limit: number): Promise<AdminNotification[]> {
  const rows = await queryAll<{
    id: number;
    created_at: string;
    entity_id: string | null;
    metadata: string | null;
  }>(
    db,
    `SELECT id, created_at, entity_id, metadata
       FROM admin_logs
      WHERE category = 'alarm' AND action = 'rule_fired'
      ORDER BY id DESC LIMIT ?`,
    [limit],
  );
  return rows.map((row) => {
    let detail = row.entity_id ?? "alarm";
    let severity: NotificationSeverity = "warning";
    if (row.metadata) {
      try {
        const parsed = JSON.parse(row.metadata) as { metric?: string; message?: string; targetLabel?: string };
        // #1185 D4 F4：作用域化告警带目标标签（如 Campaign 42），通知中心与飞书同口径展示。
        if (parsed.message) detail = parsed.targetLabel ? `[${parsed.targetLabel}] ${parsed.message}` : parsed.message;
        if (parsed.metric === "capHit") severity = "error";
      } catch {
        /* 保持默认文案 */
      }
    }
    return {
      id: `alarm:${row.id}`,
      kind: "alarm" as const,
      severity,
      at: row.created_at,
      detail,
      entity: row.entity_id ? { type: "alarm_rule", id: row.entity_id } : null,
    };
  });
}

adminNotifications.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const limit = parseLimit(new URL(c.req.url).searchParams.get("limit"));
  const perKind = Math.min(limit, PER_KIND_LIMIT);
  const cacheKey = `notifications:v1:${c.env.ENVIRONMENT || "production"}:${limit}`;
  // #974(S1) 通知轮询边际降读：默认 30s，可通过 Worker 环境变量 NOTIFICATIONS_CACHE_TTL 调整。
  const ttlSeconds = notificationsCacheTtlSeconds(c.env);
  const payload = await readThroughEdgeJson(edgeCache(), cacheKey, ttlSeconds, async () => {
    const [rollup, postback, domain, alarm] = await Promise.all([
      readRollupFailures(c.env.DB, perKind),
      readPostbackFailures(c.env.DB, perKind),
      readDomainFailures(c.env.DB, perKind),
      readAlarmNotifications(c.env.DB, perKind),
    ]);
    // ISO UTC 字典序即时间序；同 at 时按 id 保持稳定顺序。
    const items = [...rollup, ...postback, ...domain, ...alarm]
      .sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1))
      .slice(0, limit);
    return { ok: true, generatedAt: new Date().toISOString(), limit, items } satisfies NotificationsResponse;
  });
  return c.json(payload);
});
