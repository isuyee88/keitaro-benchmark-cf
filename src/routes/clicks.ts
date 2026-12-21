// routes/clicks.ts —— G6 点击明细 HTTP 端点（只读）。
// GET /api/admin/clicks?since_iso=&limit=&before=&before_id=&campaign_id=&offer_id=&country=&sub_id=
//                             &sort=&order=&offset=&until_iso=      ← #35 服务端排序
// 默认分页游标 = (before, before_id)：同一秒多行时用 before_id 兜底，保证不重不漏。
// sort 模式（白名单键）：LIMIT+OFFSET 分页，before/before_id 忽略；until_iso 冻结窗口上界。
// 注：路径沿用 /api/admin 前缀；FE4 起由 app 层 /api/admin/* 的 requireAdmin 统一守卫。
import { Hono, type Context } from "hono";

import type { Env } from "../types";
import { CLICK_SORT_COLUMNS, type ClickSortKey } from "../lib/clicks";
import { loadClicksPage } from "../lib/clicks-query";
import { CLICK_EXPORT_MAX_ROWS, createClicksExportStream, type ClickExportFormat } from "../lib/clicks-export";
import { isValidSince, sinceFromQuery } from "../lib/time";
import { parseFilterRules, type FilterRule } from "../../shared/table-filters";
import { FilterExpansionError, resolveClickNetworkFilters } from "../lib/table-filters";
import { parseLogSearch } from "../lib/log-search";
import { safeQueryError } from "../lib/query-error";
import { adminClaimsOf } from "../lib/auth";
import { recordPiiAuditEvent, redactClicksPageForClaims } from "../lib/pii-redaction";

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

function parseClickDateRange(
  c: Context<{ Bindings: Env }>,
): { ok: true; until?: string; since: string } | { ok: false; error: string } {
  const until = c.req.query("until_iso");
  if (!isValidSince(until)) return { ok: false, error: "bad ?until_iso=, ISO timestamp required" };
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return { ok: false, error: "bad ?since_iso=, ISO timestamp required" };
  const since = sinceFromQuery(rawSince);
  if (until && Date.parse(until) <= Date.parse(since)) {
    return { ok: false, error: "until_iso must be after since_iso" };
  }
  return { ok: true, until: until || undefined, since };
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
  const range = parseClickDateRange(c);
  if (!range.ok) return range;
  const campaignId = c.req.query("campaign_id") || undefined;
  const offerId = c.req.query("offer_id") || undefined;
  const country = c.req.query("country") || undefined;
  const subId = c.req.query("sub_id") || undefined;
  if ([campaignId, offerId, country, subId].some((v) => v && v.length > 128))
    return { ok: false, error: "filter too long" };
  try {
    const filters = parseFilterRules(c.req.query("filters"), "clicks");
    return {
      ok: true,
      data: {
        idSearch,
        before,
        beforeId,
        until: range.until,
        since: range.since,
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
    recordPiiAuditEvent(c, "pii_export", {
      format,
      maxRows,
      since: base.data.since,
      until: base.data.until ?? null,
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

function parseLimitParam(c: Context<{ Bindings: Env }>): { ok: true; limit: number } | { ok: false; error: string } {
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return { ok: false, error: `bad ?limit=, 1..${MAX_LIMIT}` };
  }
  return { ok: true, limit };
}

function parseSortParam(
  c: Context<{ Bindings: Env }>,
): { ok: true; sortCol?: ClickSortKey; sortDir?: "asc" | "desc" } | { ok: false; error: string } {
  const sortParam = c.req.query("sort") || undefined;
  if (sortParam && !Object.hasOwn(CLICK_SORT_COLUMNS, sortParam)) {
    return { ok: false, error: `bad ?sort=, allowed: ${Object.keys(CLICK_SORT_COLUMNS).join(",")}` };
  }
  const sortCol = sortParam ? (sortParam as ClickSortKey) : undefined;
  const orderRaw = c.req.query("order");
  const sortDir = orderRaw === "asc" || orderRaw === "desc" ? orderRaw : undefined;
  if (orderRaw && !sortDir) return { ok: false, error: "bad ?order=, asc|desc" };
  return { ok: true, sortCol, sortDir };
}

function parseOffsetParam(c: Context<{ Bindings: Env }>): number | { ok: false; error: string } {
  const raw = c.req.query("offset");
  if (!raw) return 0;
  const parsedOffset = Number(raw);
  if (!Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > MAX_OFFSET) {
    return { ok: false, error: `bad ?offset=, 0..${MAX_OFFSET}` };
  }
  return parsedOffset;
}

function parseClicksListPagination(
  c: Context<{ Bindings: Env }>,
):
  | { ok: true; limit: number; sortCol?: ClickSortKey; sortDir?: "asc" | "desc"; offset?: number }
  | { ok: false; error: string } {
  const limitParam = parseLimitParam(c);
  if (!limitParam.ok) return limitParam;
  const sortParam = parseSortParam(c);
  if (!sortParam.ok) return sortParam;
  let offset: number | undefined;
  if (sortParam.sortCol) {
    const parsedOffset = parseOffsetParam(c);
    if (typeof parsedOffset !== "number") return parsedOffset;
    offset = parsedOffset;
  }
  return { ok: true, limit: limitParam.limit, sortCol: sortParam.sortCol, sortDir: sortParam.sortDir, offset };
}

clicks.get("/", async (c) => {
  const base = parseBaseClickFilters(c);
  if (!base.ok) return c.json({ ok: false, error: base.error }, 400);
  const page = parseClicksListPagination(c);
  if (!page.ok) return c.json({ ok: false, error: page.error }, 400);
  try {
    const pageData = await loadClicksPage(c.env, {
      ...base.data,
      limit: page.limit,
      sortCol: page.sortCol,
      sortDir: page.sortDir,
      offset: page.offset,
      cacheKeySuffix: c.req.url.split("?")[1] ?? "",
    });
    const redacted = redactClicksPageForClaims(pageData, adminClaimsOf(c));
    recordPiiAuditEvent(c, "pii_read", {
      rowCount: redacted.rows.length,
      piiRedacted: redacted.piiRedacted,
    });
    return c.json(redacted);
  } catch (e: unknown) {
    if (e instanceof FilterExpansionError) return c.json({ ok: false, error: e.message }, 400);
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});
