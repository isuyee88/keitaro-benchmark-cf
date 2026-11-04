// routes/stats.ts —— G7 汇总读端点（只读）：AE 点击 + D1 转化/收入。
// GET /api/stats/summary?since_iso= → {clicks, uniques, conversions, rejected, revenue, payout, conversionRate}
// 口径：点击走 AE 采样加权（COUNT()/SUM(double1)）；转化/收入走 D1 conversions（只统计 approved）。
import { Hono } from "hono";

import type { Env } from "../types";
import { SUMMARY_CONVERSIONS_SQL, queryReport, summaryClicksQuery } from "../lib/report";

export const stats = new Hono<{ Bindings: Env }>();

interface ClickRow {
  clicks: number | string;
  uniques: number | string;
}

interface ConversionRow {
  total?: number;
  conversions?: number;
  rejected?: number;
  revenue?: number;
  payout?: number;
}

function sinceFromQuery(q: string | undefined, defH = 24): string {
  if (q) return q;
  return new Date(Date.now() - defH * 3600_000).toISOString();
}

stats.get("/summary", async (c) => {
  const since = sinceFromQuery(c.req.query("since_iso"));
  try {
    const [clickRows, conv] = await Promise.all([
      queryReport<ClickRow>(c.env.ANALYTICS_SQL, summaryClicksQuery(since)),
      c.env.DB.prepare(SUMMARY_CONVERSIONS_SQL).bind(since).first<ConversionRow>(),
    ]);
    const click = clickRows[0];
    const clicks = Number(click?.clicks) || 0;
    const uniques = Number(click?.uniques) || 0;
    const conversions = Number(conv?.conversions) || 0;
    const rejected = Number(conv?.rejected) || 0;
    const revenue = Number(conv?.revenue) || 0;
    const payout = Number(conv?.payout) || 0;
    return c.json({
      ok: true,
      since,
      clicks,
      uniques,
      conversions,
      rejected,
      revenue,
      payout,
      conversionRate: clicks > 0 ? Math.round((conversions / clicks) * 10000) / 10000 : 0,
    });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});
