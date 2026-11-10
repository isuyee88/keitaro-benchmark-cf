// routes/clicks.ts —— G6 点击明细 HTTP 端点（只读）。
// GET /api/admin/clicks?since_iso=&limit=&before=&before_id=&campaign_id=&offer_id=&country=&sub_id=
//                             &sort=&order=&offset=&until_iso=      ← #35 服务端排序
// 默认分页游标 = (before, before_id)：同一秒多行时用 before_id 兜底，保证不重不漏。
// sort 模式（白名单键）：LIMIT+OFFSET 分页，before/before_id 忽略；until_iso 冻结窗口上界。
// 注：路径沿用 /api/admin 前缀；FE4 起由 app 层 /api/admin/* 的 requireAdmin 统一守卫。
import { Hono } from "hono";

import type { Env } from "../types";
import { CLICK_SORT_COLUMNS, clickDetailQuery, mapClickRows, type ClickSortKey } from "../lib/clicks";
import { queryReport } from "../lib/report";
import { clickAeDataset } from "../lib/ae-dataset";

export const clicks = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const MAX_OFFSET = 1_000_000;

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
  // #35：服务端排序参数。sort 必须命中白名单键；order 只允许 asc/desc（默认 asc）；
  // offset 为非负整数字面量（AE SQL 限制，不能走绑定参数）；until_iso 为可选 ISO 上界。
  const sortParam = c.req.query("sort") || undefined;
  const sortCol = sortParam && sortParam in CLICK_SORT_COLUMNS ? (sortParam as ClickSortKey) : undefined;
  if (sortParam && !sortCol) {
    return c.json({ ok: false, error: `bad ?sort=, allowed: ${Object.keys(CLICK_SORT_COLUMNS).join(",")}` }, 400);
  }
  const orderRaw = c.req.query("order");
  const sortDir = orderRaw === "asc" || orderRaw === "desc" ? orderRaw : undefined;
  if (orderRaw && !sortDir) return c.json({ ok: false, error: "bad ?order=, asc|desc" }, 400);
  const sortActive = Boolean(sortCol);
  let offset = 0;
  if (sortActive && c.req.query("offset")) {
    offset = Number(c.req.query("offset"));
    if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
      return c.json({ ok: false, error: `bad ?offset=, 0..${MAX_OFFSET}` }, 400);
    }
  }
  const until = c.req.query("until_iso");
  if (until && Number.isNaN(Date.parse(until))) {
    return c.json({ ok: false, error: "bad ?until_iso=, ISO timestamp required" }, 400);
  }
  const campaignId = c.req.query("campaign_id") || undefined;
  const offerId = c.req.query("offer_id") || undefined;
  const country = c.req.query("country") || undefined;
  const subId = c.req.query("sub_id") || undefined;
  for (const v of [campaignId, offerId, country, subId]) {
    if (v && v.length > 128) return c.json({ ok: false, error: "filter too long" }, 400);
  }

  const since = sinceFromQuery(c.req.query("since_iso"));
  try {
    const rows = await queryReport<Record<string, unknown>>(
      c.env.ANALYTICS_SQL,
      clickDetailQuery({
        dataset: clickAeDataset(c.env.ENVIRONMENT),
        sinceISO: since,
        // sort 模式走 OFFSET 分页，before 游标只对固定 ts 排序有效，忽略之。
        beforeISO: sortActive ? undefined : before,
        beforeId: sortActive ? undefined : beforeId,
        campaignId,
        offerId,
        country,
        subId,
        limit,
        sortCol,
        sortDir,
        offset: sortActive ? offset : undefined,
        untilISO: sortActive && until ? until : undefined,
      }),
    );
    const hasMore = rows.length > limit;
    const page = mapClickRows(hasMore ? rows.slice(0, limit) : rows);
    const tail = page[page.length - 1];
    return c.json({
      ok: true,
      since,
      limit,
      rows: page,
      has_more: hasMore,
      next_before: !sortActive && hasMore ? (tail?.ts ?? null) : null,
      next_before_id: !sortActive && hasMore ? (tail?.clickId ?? null) : null,
    });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});
