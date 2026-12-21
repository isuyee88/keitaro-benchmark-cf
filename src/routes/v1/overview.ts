// src/routes/v1/overview.ts —— 对外只读报表端点（D6 F4，#1192）。
// GET /api/v1/overview —— 须带 `Authorization: Bearer <api-key>`（scope read:overview）。
// 返回**非敏感**的点击 / 转化 / 活动 Campaign 最小汇总；不暴露 admin / 财务 / 敏感字段。
import { Hono } from "hono";

import type { Env } from "../../types";
import { queryOne } from "../../infra/db";
import { API_KEY_SCOPE_READ_OVERVIEW, requireApiKey } from "../../lib/api-key-auth";
import { edgeCache, readThroughEdgeJson } from "../../lib/edge-cache";
import { statsCacheTtlSeconds } from "../../lib/env-tuning";
import { reportCacheKey } from "../../lib/report-cache-key";
import { loadRuntimeSettings } from "../../lib/runtime-settings";
import { validIanaZone } from "../../lib/runtime-settings-parsers";
import { startOfReportDay } from "../../lib/time";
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

async function resolveOverviewTimezone(env: Env, rawTz: string | undefined): Promise<string | null> {
  if (rawTz !== undefined && rawTz.trim() !== "") {
    const trimmed = rawTz.trim();
    return validIanaZone(trimmed) ? trimmed : null;
  }
  if (!env.DOMAIN_CONFIG_CACHE) return "Asia/Shanghai";
  try {
    return (await loadRuntimeSettings(env)).main.reportTimezone;
  } catch {
    return "Asia/Shanghai";
  }
}

interface CountRow {
  n: number;
}

overview.get("/", async (c) => {
  const reportTimezone = await resolveOverviewTimezone(c.env, c.req.query("timezone"));
  if (!reportTimezone) {
    return c.json({ ok: false, error: "invalid_timezone" }, 400);
  }

  try {
    const fullDay = startOfReportDay(Date.now(), reportTimezone);
    const cacheKey = await reportCacheKey("v1-overview", c.env.ENVIRONMENT, [reportTimezone, fullDay]);
    const summary = await readThroughEdgeJson(edgeCache(), cacheKey, statsCacheTtlSeconds(c.env), async () => {
      const [totals, today, campaigns, conversions] = await Promise.all([
        queryOne<{ clicks: number; uniques: number }>(
          c.env.DB,
          "SELECT COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(uniques), 0) AS uniques FROM click_stats_hourly",
        ),
        queryOne<{ clicks: number }>(
          c.env.DB,
          "SELECT COALESCE(SUM(clicks), 0) AS clicks FROM click_stats_hourly WHERE hour_utc >= ?",
          [fullDay],
        ),
        queryOne<CountRow>(c.env.DB, "SELECT COUNT(*) AS n FROM campaigns WHERE state = 'active'"),
        queryOne<CountRow>(c.env.DB, "SELECT COUNT(*) AS n FROM conversions WHERE status = 'approved'"),
      ]);
      return {
        total_clicks: Number(totals?.clicks ?? 0),
        total_uniques: Number(totals?.uniques ?? 0),
        today_clicks: Number(today?.clicks ?? 0),
        active_campaigns: Number(campaigns?.n ?? 0),
        approved_conversions: Number(conversions?.n ?? 0),
      };
    });

    return c.json({
      ok: true,
      scope: API_KEY_SCOPE_READ_OVERVIEW,
      timezone: reportTimezone,
      generated_at: new Date().toISOString(),
      summary,
    });
  } catch {
    return c.json({ ok: false, error: "overview_unavailable" }, 502);
  }
});
