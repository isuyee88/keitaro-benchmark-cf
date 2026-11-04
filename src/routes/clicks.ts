// routes/clicks.ts —— G6 点击明细 HTTP 端点（只读）。
// GET /api/admin/clicks?since_iso=&limit=&before=&before_id=&campaign_id=&offer_id=&country=
// 分页游标 = (before, before_id)：同一秒多行时用 before_id 兜底，保证不重不漏。
// 注：路径沿用 /api/admin 前缀；JWT 鉴权按「鉴权最后」约定在 FE4 同批挂载，当前为公开只读。
// 这是 api-plan 明确记录的临时风险：鉴权落地后立即加 JWT + rate-limit。
import { Hono } from "hono";

import type { Env } from "../types";
import { clickDetailQuery, mapClickRows } from "../lib/clicks";
import { queryReport } from "../lib/report";

export const clicks = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function sinceFromQuery(q: string | undefined, defH = 24): string {
  if (q) return q;
  return new Date(Date.now() - defH * 3600_000).toISOString();
}

clicks.get("/", async (c) => {
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return c.json({ ok: false, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
  }
  const before = c.req.query("before");
  if (before && Number.isNaN(Date.parse(before))) {
    return c.json({ ok: false, error: "bad ?before=, ISO timestamp required" }, 400);
  }
  const beforeId = c.req.query("before_id") || undefined;
  if (beforeId && beforeId.length > 128) return c.json({ ok: false, error: "before_id too long" }, 400);
  const campaignId = c.req.query("campaign_id") || undefined;
  const offerId = c.req.query("offer_id") || undefined;
  const country = c.req.query("country") || undefined;
  for (const v of [campaignId, offerId, country]) {
    if (v && v.length > 128) return c.json({ ok: false, error: "filter too long" }, 400);
  }

  const since = sinceFromQuery(c.req.query("since_iso"));
  try {
    const rows = await queryReport<Record<string, unknown>>(
      c.env.ANALYTICS_SQL,
      clickDetailQuery({ sinceISO: since, beforeISO: before, beforeId, campaignId, offerId, country, limit })
    );
    const hasMore = rows.length > limit;
    const page = mapClickRows(hasMore ? rows.slice(0, limit) : rows);
    const tail = page[page.length - 1];
    return c.json({
      ok: true,
      since,
      limit,
      rows: page,
      next_before: hasMore ? tail?.ts ?? null : null,
      next_before_id: hasMore ? tail?.clickId ?? null : null,
    });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});
