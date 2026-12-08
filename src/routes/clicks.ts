// routes/clicks.ts —— G6 点击明细 HTTP 端点（只读）。
// GET /api/admin/clicks?since_iso=&limit=&before=&before_id=&campaign_id=&offer_id=&country=&sub_id=
//                             &sort=&order=&offset=&until_iso=      ← #35 服务端排序
// 默认分页游标 = (before, before_id)：同一秒多行时用 before_id 兜底，保证不重不漏。
// sort 模式（白名单键）：LIMIT+OFFSET 分页，before/before_id 忽略；until_iso 冻结窗口上界。
// 注：路径沿用 /api/admin 前缀；FE4 起由 app 层 /api/admin/* 的 requireAdmin 统一守卫。
import { Hono, type Context } from "hono";

import type { Env } from "../types";
import { loadEntityLabelsCached } from "../lib/entity-labels-cache";
import { closedClicksCacheTtlSeconds } from "../lib/env-tuning";
import { CLICK_SORT_COLUMNS, clickDetailQuery, mapClickRows, type ClickSortKey } from "../lib/clicks";
import { CLICK_EXPORT_MAX_ROWS, createClicksExportStream, type ClickExportFormat } from "../lib/clicks-export";
import { queryReport } from "../lib/report";
import { clickAeDataset } from "../lib/ae-dataset";
import { edgeCache, readThroughEdgeJson } from "../infra/cache";
import { isValidSince, sinceFromQuery } from "../lib/time";
import { parseFilterRules, type FilterRule } from "../../shared/table-filters";
import { FilterExpansionError, resolveClickNetworkFilters } from "../lib/table-filters";
import { rowEntityLabels, loadEntityLabels } from "../lib/entity-labels";
import { parseLogSearch } from "../lib/log-search";
import { safeQueryError } from "../lib/query-error";

export const clicks = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const MAX_OFFSET = 1_000_000;

interface ParsedBaseClickFilters {
  idSearch?: string;
  before?: string;
  beforeId?: string;
  until?: string;
  since: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
  filters: FilterRule[];
}

function parseBaseClickFilters(
  c: Context<{ Bindings: Env }>,
): { ok: true; data: ParsedBaseClickFilters } | { ok: false; error: string } {
  let idSearch: string | undefined;
  try {
    idSearch = parseLogSearch(c.req.queries("q"));
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
  const before = c.req.query("before");
  if (before && Number.isNaN(Date.parse(before))) return { ok: false, error: "bad ?before=, ISO timestamp required" };
  const beforeId = c.req.query("before_id") || undefined;
  if (beforeId && beforeId.length > 128) return { ok: false, error: "before_id too long" };
  const until = c.req.query("until_iso");
  if (!isValidSince(until)) return { ok: false, error: "bad ?until_iso=, ISO timestamp required" };
  const campaignId = c.req.query("campaign_id") || undefined;
  const offerId = c.req.query("offer_id") || undefined;
  const country = c.req.query("country") || undefined;
  const subId = c.req.query("sub_id") || undefined;
  for (const v of [campaignId, offerId, country, subId]) {
    if (v && v.length > 128) return { ok: false, error: "filter too long" };
  }
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return { ok: false, error: "bad ?since_iso=, ISO timestamp required" };
  const since = sinceFromQuery(rawSince);
  if (until && Date.parse(until) <= Date.parse(since)) {
    return { ok: false, error: "until_iso must be after since_iso" };
  }
  try {
    const filters = parseFilterRules(c.req.query("filters"), "clicks");
    return {
      ok: true,
      data: {
        idSearch,
        before,
        beforeId,
        until: until || undefined,
        since,
        campaignId,
        offerId,
        country,
        subId,
        filters,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid filters" };
  }
}

clicks.get("/export", async (c) => {
  const formatRaw = (c.req.query("format") || "csv").toLowerCase();
  if (formatRaw !== "csv" && formatRaw !== "html") {
    return c.json({ ok: false, error: "bad ?format=, csv|html required" }, 400);
  }
  const format = formatRaw as ClickExportFormat;
  const rawMaxRows = c.req.query("max_rows");
  const maxRows = rawMaxRows ? Number(rawMaxRows) : CLICK_EXPORT_MAX_ROWS;
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > CLICK_EXPORT_MAX_ROWS) {
    return c.json({ ok: false, error: `bad ?max_rows=, 1..${CLICK_EXPORT_MAX_ROWS}` }, 400);
  }
  const base = parseBaseClickFilters(c);
  if (!base.ok) return c.json({ ok: false, error: base.error }, 400);
  try {
    const networkFilters = await resolveClickNetworkFilters(c.env.DB, base.data.filters);
    const stream = createClicksExportStream(c.env.ANALYTICS_SQL, c.env.DB, {
      environment: c.env.ENVIRONMENT,
      ...base.data,
      networkFilters,
      format,
      maxRows,
    });
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "text/html; charset=utf-8",
        "Content-Disposition": `attachment; filename="clicks-${stamp}.${format}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e: any) {
    if (e instanceof FilterExpansionError) return c.json({ ok: false, error: e.message }, 400);
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

const CLOSED_HOUR_BUFFER_MS = 70 * 60_000;

function isClosedClickPage(before?: string, until?: string): boolean {
  const cutoff = Date.now() - CLOSED_HOUR_BUFFER_MS;
  const b = before ? Date.parse(before) : NaN;
  const u = until ? Date.parse(until) : NaN;
  return (Number.isFinite(b) && b <= cutoff) || (Number.isFinite(u) && u <= cutoff);
}

clicks.get("/", async (c) => {
  const base = parseBaseClickFilters(c);
  if (!base.ok) return c.json({ ok: false, error: base.error }, 400);
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return c.json({ ok: false, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
  }
  // #35：服务端排序参数。sort 必须命中白名单键；order 只允许 asc/desc（默认 asc）；
  // offset 为非负整数字面量（AE SQL 限制，不能走绑定参数）；until_iso 为可选 ISO 上界。
  const sortParam = c.req.query("sort") || undefined;
  const sortCol = sortParam && Object.hasOwn(CLICK_SORT_COLUMNS, sortParam) ? (sortParam as ClickSortKey) : undefined;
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
  const { idSearch, before, beforeId, until, since, campaignId, offerId, country, subId, filters } = base.data;
  try {
    const networkFilters = await resolveClickNetworkFilters(c.env.DB, filters);
    const dataset = clickAeDataset(c.env.ENVIRONMENT);
    const runAe = () =>
      queryReport<Record<string, unknown>>(
        c.env.ANALYTICS_SQL,
        clickDetailQuery({
          dataset,
          sinceISO: since,
          // sort 模式走 OFFSET 分页，before 游标只对固定 ts 排序有效，忽略之。
          beforeISO: sortActive ? undefined : before,
          beforeId: sortActive ? undefined : beforeId,
          campaignId,
          offerId,
          country,
          subId,
          idSearch,
          filters,
          networkFilters,
          limit,
          sortCol,
          sortDir,
          offset: sortActive ? offset : undefined,
          untilISO: until || undefined,
        }),
      );
    const closed = isClosedClickPage(sortActive ? undefined : before, until);
    const rows = closed
      ? await readThroughEdgeJson(
          edgeCache(),
          `clicks-page:${dataset}:${c.req.url.split("?")[1] ?? ""}`,
          closedClicksCacheTtlSeconds(c.env),
          runAe,
        )
      : await runAe();
    const hasMore = rows.length > limit;
    const page = mapClickRows(hasMore ? rows.slice(0, limit) : rows);
    const tail = page[page.length - 1];
    const labels = await loadEntityLabelsCached(c.env, {
      campaigns: page.map((row) => row.campaignId),
      offers: page.map((row) => row.offerId),
      flows: page.map((row) => row.flowId ?? ""),
      landings: page.map((row) => row.landingId ?? ""),
      sources: page.map((row) => row.sourceId ?? ""),
    });
    return c.json({
      ok: true,
      since,
      limit,
      rows: page.map((row) => ({ ...row, labels: rowEntityLabels(labels, row) })),
      has_more: hasMore,
      next_before: !sortActive && hasMore ? (tail?.ts ?? null) : null,
      next_before_id: !sortActive && hasMore ? (tail?.clickId ?? null) : null,
    });
  } catch (e: any) {
    if (e instanceof FilterExpansionError) return c.json({ ok: false, error: e.message }, 400);
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});
