// routes/stats.ts —— G7 汇总读端点（只读）：AE 点击 + D1 转化/收入。
// GET /api/stats/summary?since_iso= → {clicks, uniques, conversions, rejected, cost, revenue, payout, profit, roi, conversionRate}
// 口径：点击/成本走 AE 采样加权（COUNT()/SUM(double1)/SUM(double2)）；转化/收入走 D1 conversions（只统计 approved）。
// F4：profit = revenue - cost；roi = profit / cost（cost=0 时为 0，不除零）。
import { Hono } from "hono";

import type { Env } from "../types";
import { CACHE_TTL } from "../lib/cache";
import { requireAdmin } from "../lib/auth";
import { isValidSince, sinceFromQuery } from "../lib/time";
import { SUMMARY_CONVERSIONS_SQL, conversionsSummarySql, queryReport, summaryClicksQuery } from "../lib/report";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { clickAeDataset } from "../lib/ae-dataset";

export const stats = new Hono<{ Bindings: Env }>();
stats.use("*", requireAdmin);

interface ClickRow {
  clicks: number | string;
  uniques: number | string;
  cost?: number | string;
}

interface ConversionRow {
  total?: number;
  conversions?: number;
  rejected?: number;
  revenue?: number;
  payout?: number;
}

stats.get("/summary", async (c) => {
  const dataset = clickAeDataset(c.env.ENVIRONMENT);
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const since = sinceFromQuery(rawSince);
  const rawUntil = c.req.query("until_iso");
  if (rawUntil && !isValidSince(rawUntil)) {
    return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);
  }
  const until = rawUntil ? sinceFromQuery(rawUntil) : undefined;
  if (until && Date.parse(until) <= Date.parse(since)) {
    return c.json({ ok: false, error: "?until_iso= must be after ?since_iso=" }, 400);
  }
  const cacheKey = `stats:summary:${since}${until ? `:${until}` : ""}`;
  const kv = c.env.AE_STATS_CACHE;

  // 内部 KV 汇总 TTL 60s；HTTP no-store，且鉴权先于本次缓存读取。
  if (kv) {
    try {
      const hit = await kv.get(cacheKey, "json");
      if (hit) {
        return c.json(hit);
      }
    } catch {
      /* 缓存读失败→回源，不阻汇总 */
    }
  }

  try {
    // #49 口径开关：conversion types 的 includeInConversions / includeInRevenue 接入汇总。
    // 设置读失败回落默认（全 true）→ SQL 与旧 approved 口径等价，不阻汇总。
    // DOMAIN_CONFIG_CACHE 缺失（纯单测环境）时用旧 SQL，indexes.test 的覆盖索引断言不受影响。
    const SUMMARY_SQL = c.env.DOMAIN_CONFIG_CACHE
      ? conversionsSummarySql((await loadRuntimeSettings(c.env)).conversionTypes, !!until)
      : `${SUMMARY_CONVERSIONS_SQL}${until ? "\n  AND created_at < ?" : ""}`;
    const [clickRows, conv] = await Promise.all([
      queryReport<ClickRow>(c.env.ANALYTICS_SQL, summaryClicksQuery(since, until, dataset)),
      c.env.DB.prepare(SUMMARY_SQL)
        .bind(...(until ? [since, until] : [since]))
        .first<ConversionRow>(),
    ]);
    const click = clickRows[0];
    const clicks = Number(click?.clicks) || 0;
    const uniques = Number(click?.uniques) || 0;
    const cost = Number(click?.cost) || 0;
    const conversions = Number(conv?.conversions) || 0;
    const rejected = Number(conv?.rejected) || 0;
    const revenue = Number(conv?.revenue) || 0;
    const payout = Number(conv?.payout) || 0;
    const profit = revenue - cost;
    const body = {
      ok: true,
      since,
      ...(until ? { until } : {}),
      clicks,
      uniques,
      conversions,
      rejected,
      cost,
      revenue,
      payout,
      profit,
      roi: cost > 0 ? Math.round((profit / cost) * 10000) / 10000 : 0,
      conversionRate: clicks > 0 ? Math.round((conversions / clicks) * 10000) / 10000 : 0,
    };
    if (kv) {
      try {
        await kv.put(cacheKey, JSON.stringify(body), { expirationTtl: CACHE_TTL.statsKv });
      } catch {
        /* 缓存写失败不阻汇总返回 */
      }
    }
    return c.json(body);
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});
