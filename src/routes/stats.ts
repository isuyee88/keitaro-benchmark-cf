// routes/stats.ts —— G7 汇总读端点（只读）：AE 点击 + D1 转化/收入。
// GET /api/stats/summary?since_iso=&until_iso=&campaign_id= → clicks/conversions/revenue over [since, until).
// 口径：点击/成本走 AE 采样加权（COUNT()/SUM(double1)/SUM(double2)）；转化/收入走 D1 conversions（只统计 approved）。
// F4：profit = revenue - cost；roi = profit / cost（cost=0 时为 0，不除零）。
import { Hono } from "hono";

import type { Env } from "../types";
import { requireAdmin } from "../lib/auth";
import { edgeCache, observeEdgeCache, serverTimingRecorder } from "../lib/edge-cache";
import { safeQueryError } from "../lib/query-error";
import { isValidCampaignIdParam, loadStatsSummary, parseSummaryBound } from "../lib/stats-summary";
import { sinceFromQuery } from "../lib/time";

export const stats = new Hono<{ Bindings: Env }>();
stats.use("*", requireAdmin);

stats.get("/summary", async (c) => {
  const rawSince = c.req.query("since_iso");
  const since = rawSince === undefined ? sinceFromQuery(undefined) : parseSummaryBound(rawSince);
  if (!since) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const rawUntil = c.req.query("until_iso");
  const until = rawUntil === undefined ? undefined : parseSummaryBound(rawUntil);
  if (until === null) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);
  if (until && Date.parse(until) <= Date.parse(since))
    return c.json({ ok: false, error: "?until_iso= must be after ?since_iso=" }, 400);
  const campaignId = c.req.query("campaign_id");
  if (campaignId !== undefined && !isValidCampaignIdParam(campaignId)) {
    return c.json({ ok: false, error: "bad ?campaign_id= (1..128 characters required)" }, 400);
  }
  const kv = observeEdgeCache(edgeCache(), serverTimingRecorder(c));
  try {
    return c.json(await loadStatsSummary(c.env, { since, until, campaignId }, { kv }));
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});
