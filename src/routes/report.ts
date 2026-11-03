// routes/report.ts —— M3.3 AE 报表读引擎 HTTP 路由（只读，外部/投流查询用）。
// GET /api/report?campaign=<campaignId>   → 单 campaign 按 offer 聚合
// GET /api/report/over      ?dim=campaignId|offerId|... → 全局某维度聚合
// 仅测试/运维入口；数值走 AE 采样加权口径（report.ts）。
import { Hono } from "hono";
import type { Env } from "../types";
import { campaignReportQuery, dimensionReportQuery, queryReport, mapRows, type ReportRow, type Dim, DIMS } from "../lib/report";

export const report = new Hono<{ Bindings: Env }>();

function sinceFromQuery(q: string | undefined, defH = 24): string {
  // 默认近 24h；允许 ?since_iso= 显式覆盖（ISO 带 T/Z）。
  if (q) return q;
  return new Date(Date.now() - defH * 3600_000).toISOString();
}

report.get("/", async (c) => {
  const campaign = c.req.query("campaign");
  if (!campaign) return c.json({ ok: false, error: "need ?campaign=" }, 400);
  const since = sinceFromQuery(c.req.query("since_iso"));
  try {
    const rows = await queryReport<ReportRow>(c.env.ANALYTICS_SQL, campaignReportQuery(campaign, since));
    return c.json({ ok: true, campaign, since, rows: mapRows(rows) });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});

report.get("/over", async (c) => {
  const dim = c.req.query("dim") as Dim | undefined;
  if (!dim || !DIMS.includes(dim)) return c.json({ ok: false, error: `need ?dim= one of ${DIMS.join(",")}` }, 400);
  const since = sinceFromQuery(c.req.query("since_iso"));
  try {
    const rows = await queryReport<ReportRow>(c.env.ANALYTICS_SQL, dimensionReportQuery(dim, since));
    return c.json({ ok: true, dim, since, rows: mapRows(rows) });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});