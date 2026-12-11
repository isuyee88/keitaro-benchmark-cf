// src/routes/admin/rum.ts —— #1195 D9 F3 RUM 消费面：只读 admin 端点 GET /api/admin/rum/summary。
//
// 鉴权：/api/admin/* 由 src/app.ts 全局 requireAdmin 覆盖，本路由不再重复。
// 只读：仅折叠 RUM_AE（SELECT），绝不新增写路径、不改动 src/routes/rum.ts 采集。
// 窗口：默认 env RUM_SUMMARY_WINDOW_HOURS（缺省 24h）；允许 ?hours= 逐次覆盖（1..720）。
// 降级：AE 绑定缺失/查询失败/超时 → 503 {ok:false}，绝不返回伪造的空数据。
import { Hono } from "hono";

import type { Env } from "../../types";
import { defaultWindowHours, queryRumSummary } from "../../lib/rum-summary";

export const adminRum = new Hono<{ Bindings: Env }>();

export function parseSummaryHours(raw: string | undefined, envHours?: string): number {
  const n = Number(raw);
  const fallback = defaultWindowHours(envHours);
  if (!Number.isFinite(n) || n < 1 || n > 720) return fallback;
  return Math.round(n);
}

adminRum.get("/summary", async (c) => {
  const hours = parseSummaryHours(c.req.query("hours"), c.env.RUM_SUMMARY_WINDOW_HOURS);
  const summary = await queryRumSummary(c.env, { windowHours: hours });
  if (!summary) {
    return c.json({ ok: false, status: 503, error: "rum_aggregate_unavailable" }, 503);
  }
  return c.json({ ok: true, ...summary }, 200);
});
