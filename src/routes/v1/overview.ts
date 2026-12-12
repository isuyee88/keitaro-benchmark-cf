// src/routes/v1/overview.ts —— 对外只读报表端点（D6 F4，#1192）。
// GET /api/v1/overview —— 须带 `Authorization: Bearer <api-key>`（scope read:overview）。
// 返回**非敏感**的点击 / 转化 / 活动 Campaign 最小汇总；不暴露 admin / 财务 / 敏感字段。
import { Hono } from "hono";

import type { Env } from "../../types";
import { queryOne } from "../../infra/db";
import { API_KEY_SCOPE_READ_OVERVIEW, requireApiKey } from "../../lib/api-key-auth";
import { parseTraceParent } from "../../lib/traffic-channel";

export const overview = new Hono<{ Bindings: Env }>();

overview.use("*", async (c, next) => {
  const trace = parseTraceParent(c.req.header("traceparent"));
  if (trace) {
    c.header("X-Trace-Id", trace.traceId);
  }
  await next();
});

// 整条 v1 路由受 API key 鉴权（read-only，最小 scope）。
overview.use("*", requireApiKey(API_KEY_SCOPE_READ_OVERVIEW));

function todayStartIso(): string {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  return start.toISOString();
}

interface CountRow {
  n: number;
}

overview.get("/", async (c) => {
  try {
    const fullDay = todayStartIso();
    const totals = await queryOne<{ clicks: number; uniques: number }>(
      c.env.DB,
      "SELECT COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(uniques), 0) AS uniques FROM click_stats_hourly",
    );
    const today = await queryOne<{ clicks: number }>(
      c.env.DB,
      "SELECT COALESCE(SUM(clicks), 0) AS clicks FROM click_stats_hourly WHERE hour_utc >= ?",
      [fullDay],
    );
    const campaigns = await queryOne<CountRow>(c.env.DB, "SELECT COUNT(*) AS n FROM campaigns WHERE state = 'active'");
    const conversions = await queryOne<CountRow>(
      c.env.DB,
      "SELECT COUNT(*) AS n FROM conversions WHERE status = 'approved'",
    );

    return c.json({
      ok: true,
      scope: API_KEY_SCOPE_READ_OVERVIEW,
      generated_at: new Date().toISOString(),
      summary: {
        total_clicks: Number(totals?.clicks ?? 0),
        total_uniques: Number(totals?.uniques ?? 0),
        today_clicks: Number(today?.clicks ?? 0),
        active_campaigns: Number(campaigns?.n ?? 0),
        approved_conversions: Number(conversions?.n ?? 0),
      },
    });
  } catch {
    return c.json({ ok: false, error: "overview_unavailable" }, 502);
  }
});
