// routes/conversions.ts —— M4.1 转化明细（只读）。
// GET /api/admin/conversions?since_iso=&before=&before_id=&campaign_id=&offer_id=&status=&conversion_id=&limit=
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复鉴权。
// 缓存：/api/* 兜底 no-store（转化明细含收入/状态，必须实时）。
import { Hono } from "hono";

import type { Env } from "../types";
import { loadEntityLabelsCached } from "../lib/entity-labels-cache";
import { executeBatch, prepareStmt, queryAll } from "../infra/db";
import {
  conversionLogQuery,
  mapConversionRows,
  CONVERSION_SORT_COLUMNS,
  type ConversionSortKey,
  type ConversionStatusFilter,
} from "../lib/conversion-log";
import { importConversions } from "../lib/import-conversions";
import type { ConversionRecord } from "../lib/conversions";
import { isValidSince, sinceFromQuery } from "../lib/time";
import { drainPostbackOutbox, MAX_DRAIN_ITEMS } from "../lib/postback-outbox";
import { createAeMacroContextResolver } from "../lib/click-macro-context-ae";
import { batchInsertAdminLogs, postbackResultsToLogs } from "../lib/admin-logs";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { writeCapacityCache, buildCapacityWritebackFromDb } from "../lib/capacity-cache-writeback";
import { parseFilterRules, type FilterRule } from "../../shared/table-filters";
import { rowEntityLabels } from "../lib/entity-labels";
import { parseLogSearch } from "../lib/log-search";
import { safeQueryError } from "../lib/query-error";

export const conversions = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const MAX_FILTER_LEN = 128;

const STATUS_VALUES = ["approved", "rejected", "sale", "lead", "registration", "deposit", "trash", "custom"] as const;

function isConversionStatus(v: string | undefined): v is ConversionStatusFilter {
  return (STATUS_VALUES as readonly string[]).includes(v ?? "");
}

// 批量导入：前端按 200 行分片串行调用；dryRun 只校验不写。
const IMPORT_MAX_ROWS = 200;

// Numeric row identity avoids placing partner transaction IDs in URL paths.
// History is a live audit view; context_snapshot_iso only freezes visitor context.
const positiveId = (value: string) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

function parseHistoryParams(
  id: string,
  before: string | undefined,
  rawLimit: string,
): { ok: true; limit: number } | { ok: false } {
  if (
    !positiveId(id) ||
    (before !== undefined && !positiveId(before)) ||
    !positiveId(rawLimit) ||
    Number(rawLimit) > 100
  )
    return { ok: false };
  return { ok: true, limit: Number(rawLimit) };
}

async function loadConversionHistory(
  db: Env["DB"],
  conversionRowId: number,
  beforeId: number | undefined,
  limit: number,
): Promise<
  | { kind: "ok"; conversionId: string; rows: Array<Record<string, unknown>>; nextBeforeId: number | null }
  | { kind: "missing" }
  | { kind: "error" }
> {
  try {
    const queries = [
      prepareStmt(db, "SELECT conversion_id FROM conversions WHERE id = ?", [conversionRowId]),
      prepareStmt(
        db,
        `SELECT id,from_status AS fromStatus,from_conversion_type AS fromConversionType,
        from_status_raw AS fromStatusRaw,to_status AS toStatus,to_conversion_type AS toConversionType,
        to_status_raw AS toStatusRaw,source,observed_at AS observedAt
        FROM conversion_status_history WHERE conversion_row_id = ?${beforeId ? " AND id < ?" : ""}
        ORDER BY id DESC LIMIT ?`,
        [conversionRowId, ...(beforeId ? [beforeId] : []), limit + 1],
      ),
    ];
    const result = await executeBatch(db, queries);
    const conversion = result[0]?.results?.[0] as { conversion_id: string } | undefined;
    if (!conversion) return { kind: "missing" };
    const allRows = (result[1]?.results ?? []) as Array<Record<string, unknown>>;
    const rows = allRows.slice(0, limit);
    return {
      kind: "ok",
      conversionId: conversion.conversion_id,
      rows,
      nextBeforeId: allRows.length > limit ? Number(rows.at(-1)?.id) : null,
    };
  } catch {
    return { kind: "error" };
  }
}

conversions.get("/:id/history", async (c) => {
  const parsed = parseHistoryParams(c.req.param("id"), c.req.query("before_id"), c.req.query("limit") ?? "50");
  if (!parsed.ok) return c.json({ ok: false, error: "positive row/cursor ids and limit 1..100 required" }, 400);
  const id = Number(c.req.param("id"));
  const before = c.req.query("before_id");
  const history = await loadConversionHistory(c.env.DB, id, before ? Number(before) : undefined, parsed.limit);
  if (history.kind === "missing") return c.json({ ok: false, error: "conversion not found" }, 404);
  if (history.kind === "error") return c.json({ ok: false, error: "conversion history unavailable" }, 502);
  return c.json({
    ok: true,
    conversionId: history.conversionId,
    rows: history.rows,
    nextBeforeId: history.nextBeforeId,
  });
});

conversions.post("/import", async (c) => {
  let body: { rows?: unknown; dryRun?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ ok: false, status: 400, error: "body must be JSON" }, 400);
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.rows)) {
    return c.json({ ok: false, status: 400, error: "rows must be an array" }, 400);
  }
  if (body.rows.length === 0) {
    return c.json({ ok: false, status: 400, error: "rows is empty" }, 400);
  }
  if (body.rows.length > IMPORT_MAX_ROWS) {
    return c.json({ ok: false, status: 400, error: `too many rows, max ${IMPORT_MAX_ROWS} per request` }, 400);
  }
  try {
    const dryRun = body.dryRun === true;
    const runtime = await loadRuntimeSettings(c.env);
    // 收集本片实际新增且有目标的 conversionId（私有，不进入响应 JSON；防止无目标的导入去领无关 outbox）。
    const scope: string[] = [];
    const result = await importConversions(
      c.env.DB,
      body.rows,
      dryRun,
      runtime.conversionTypes,
      scope,
      // #666-B/缓存收敛 方案 A：导入转化后同步写回容量缓存键（write-through，真实计数）。
      importWriteback,
      { env: c.env, accountCurrency: runtime.main.currency },
    );
    async function importWriteback(_db: D1Database, rec: ConversionRecord): Promise<void> {
      // 尽力对每个已插入 rec 的 offer 写回真实计数。
      const offerId = rec.offerId;
      if (!offerId) return;
      try {
        const snap = await buildCapacityWritebackFromDb(c.env.DB, offerId, rec);
        if (snap) {
          const task = writeCapacityCache(c.env, offerId, snap, new URL(c.req.url).origin).catch(() => {});
          try {
            c.executionCtx.waitUntil(task);
          } catch {
            /* app.request 测试无 executionCtx */
          }
        }
      } catch {
        /* 写回失败忽略 */
      }
    }
    // #640：只对空集以外的本片真实写入目标做一次受限机会式投递（共享 25 领取上限 + 10s 预算）；
    // 空集合/纯 skipped/dryRun 不触发任何 drain，其余交原 Cron。D1/log 耗时不冒充硬截止。
    if (!dryRun && scope.length > 0) {
      try {
        const drained = await drainPostbackOutbox(c.env.DB, {
          conversionIds: scope,
          maxItems: MAX_DRAIN_ITEMS,
          timeoutMs: Math.min(runtime.main.s2sTimeoutSeconds * 1000, 5000),
          budgetMs: 10_000,
          macroContextFallback: createAeMacroContextResolver(c.env),
        });
        const logs = postbackResultsToLogs(drained.results);
        if (logs.length > 0) await batchInsertAdminLogs(c.env.DB, logs);
      } catch {
        // Imported conversions and their pending outbox rows remain durable if delivery is unavailable.
      }
    }
    return c.json({ ok: true, ...result });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "import failed" }, 502);
  }
});

interface ParsedConversionListQuery {
  idSearch?: string;
  since: string;
  contextSnapshotISO: string;
  until?: string;
  limit: number;
  before?: string;
  beforeId?: number;
  campaignId?: string;
  offerId?: string;
  conversionId?: string;
  status?: ConversionStatusFilter;
  filters: FilterRule[];
  sortCol?: ConversionSortKey;
  sortDir?: "asc" | "desc";
  offset?: number;
}

function parseContextSnapshotIso(raw: string | undefined): { ok: true; value: string } | { ok: false; error: string } {
  if (
    raw &&
    (!/^\d{4}-\d{2}-\d{2}T/.test(raw) || !Number.isFinite(Date.parse(raw)) || Date.parse(raw) > Date.now() + 300_000)
  ) {
    return { ok: false, error: "bad context_snapshot_iso" };
  }
  return { ok: true, value: raw ? new Date(raw).toISOString() : new Date().toISOString() };
}

function parseConversionCursor(
  query: (key: string) => string | undefined,
): { ok: true; before?: string; beforeId?: number } | { ok: false; error: string } {
  const before = query("before");
  if (before && Number.isNaN(Date.parse(before))) return { ok: false, error: "bad ?before=, ISO timestamp required" };
  const rawBeforeId = query("before_id");
  if (!rawBeforeId) return { ok: true, before, beforeId: undefined };
  const beforeId = Number(rawBeforeId);
  if (!Number.isSafeInteger(beforeId) || beforeId < 1)
    return { ok: false, error: "bad ?before_id=, positive integer required" };
  return { ok: true, before, beforeId };
}

function parseConversionTimeAndCursor(query: (key: string) => string | undefined):
  | {
      ok: true;
      since: string;
      until?: string;
      contextSnapshotISO: string;
      before?: string;
      beforeId?: number;
      limit: number;
    }
  | { ok: false; error: string } {
  const rawSince = query("since_iso");
  if (!isValidSince(rawSince)) return { ok: false, error: "bad ?since_iso=, ISO timestamp required" };
  const since = sinceFromQuery(rawSince, 24 * 7);
  const snapshot = parseContextSnapshotIso(query("context_snapshot_iso"));
  if (!snapshot.ok) return snapshot;
  const rawUntil = query("until_iso");
  if (!isValidSince(rawUntil)) return { ok: false, error: "bad ?until_iso=, ISO timestamp required" };
  const until = rawUntil || undefined;
  if (until && Date.parse(until) <= Date.parse(since)) return { ok: false, error: "until_iso must be after since_iso" };
  const rawLimit = query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    return { ok: false, error: `bad ?limit=, 1..${MAX_LIMIT}` };
  const cursor = parseConversionCursor(query);
  if (!cursor.ok) return cursor;
  return { ...cursor, since, until, contextSnapshotISO: snapshot.value, limit, ok: true };
}

function parseConversionDimensionFilters(query: (key: string) => string | undefined):
  | {
      ok: true;
      campaignId?: string;
      offerId?: string;
      conversionId?: string;
      status?: ConversionStatusFilter;
      filters: FilterRule[];
    }
  | { ok: false; error: string } {
  const campaignId = query("campaign_id") || undefined;
  const offerId = query("offer_id") || undefined;
  const conversionId = query("conversion_id") || undefined;
  for (const [name, value] of [
    ["campaign_id", campaignId],
    ["offer_id", offerId],
    ["conversion_id", conversionId],
  ] as const) {
    if (value && value.length > MAX_FILTER_LEN) return { ok: false, error: `${name} too long` };
  }
  const rawStatus = query("status") || undefined;
  let status: ConversionStatusFilter | undefined;
  if (rawStatus) {
    if (!isConversionStatus(rawStatus)) {
      return { ok: false, error: "bad ?status=, approved|rejected|sale|lead|registration|deposit|trash|custom" };
    }
    status = rawStatus;
  }
  try {
    return {
      ok: true,
      campaignId,
      offerId,
      conversionId,
      status,
      filters: parseFilterRules(query("filters"), "conversions"),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid filters" };
  }
}

function parseConversionSorting(
  query: (key: string) => string | undefined,
): { ok: true; sortCol?: ConversionSortKey; sortDir?: "asc" | "desc"; offset?: number } | { ok: false; error: string } {
  const sortParam = query("sort") || undefined;
  const sortCol =
    sortParam && Object.hasOwn(CONVERSION_SORT_COLUMNS, sortParam) ? (sortParam as ConversionSortKey) : undefined;
  if (sortParam && !sortCol) {
    return { ok: false, error: `bad ?sort=, allowed: ${Object.keys(CONVERSION_SORT_COLUMNS).join(",")}` };
  }
  const orderRaw = query("order");
  const sortDir = orderRaw === "asc" || orderRaw === "desc" ? orderRaw : undefined;
  if (orderRaw && !sortDir) return { ok: false, error: "bad ?order=, asc|desc" };
  const rawOffset = query("offset");
  let offset: number | undefined;
  if (rawOffset !== undefined && rawOffset !== "") {
    offset = Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
      return { ok: false, error: "bad ?offset=, integer 0..100000" };
    }
  }
  return { ok: true, sortCol, sortDir, offset };
}

function parseConversionListQuery(
  query: (key: string) => string | undefined,
  queries: (key: string) => string[] | undefined,
): { ok: true; data: ParsedConversionListQuery } | { ok: false; error: string } {
  let idSearch: string | undefined;
  try {
    idSearch = parseLogSearch(queries("q"));
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
  const time = parseConversionTimeAndCursor(query);
  if (!time.ok) return time;
  const dims = parseConversionDimensionFilters(query);
  if (!dims.ok) return dims;
  const sort = parseConversionSorting(query);
  if (!sort.ok) return sort;
  return {
    ok: true,
    data: {
      idSearch,
      since: time.since,
      contextSnapshotISO: time.contextSnapshotISO,
      until: time.until,
      limit: time.limit,
      before: time.before,
      beforeId: time.beforeId,
      campaignId: dims.campaignId,
      offerId: dims.offerId,
      conversionId: dims.conversionId,
      status: dims.status,
      filters: dims.filters,
      sortCol: sort.sortCol,
      sortDir: sort.sortDir,
      offset: sort.offset,
    },
  };
}

conversions.get("/", async (c) => {
  const parsed = parseConversionListQuery(
    (k) => c.req.query(k),
    (k) => c.req.queries(k),
  );
  if (!parsed.ok) return c.json({ ok: false, status: 400, error: parsed.error }, 400);
  const p = parsed.data;
  const sortActive = Boolean(p.sortCol);
  try {
    const q = conversionLogQuery({
      contextSnapshotISO: p.contextSnapshotISO,
      sinceISO: p.since,
      untilISO: p.until,
      beforeISO: sortActive ? undefined : p.before,
      beforeId: sortActive ? undefined : p.beforeId,
      campaignId: p.campaignId,
      offerId: p.offerId,
      status: p.status,
      conversionId: p.conversionId,
      idSearch: p.idSearch,
      filters: p.filters,
      limit: p.limit,
      ...(sortActive ? { sortCol: p.sortCol, sortDir: p.sortDir ?? "asc", offset: p.offset } : {}),
    });
    const rowsRaw = await queryAll<Record<string, unknown>>(c.env.DB, q.sql, q.params);
    // #281 隐私开关：collecting=false 表示当前采集通道关闭，读模型把非 captured 的缺失快照
    // 记作「未采集（privacy_disabled）」，不再显示为会继续推进的 pending。
    const runtime = await loadRuntimeSettings(c.env);
    const collecting = runtime.privacy.allowCollectingData === true;
    const all = mapConversionRows(rowsRaw, { collecting });
    const hasMore = all.length > p.limit;
    const rows = hasMore ? all.slice(0, p.limit) : all;
    const tail = rows[rows.length - 1];
    const labels = await loadEntityLabelsCached(c.env, {
      campaigns: rows.map((row) => row.campaignId ?? ""),
      offers: rows.map((row) => row.offerId ?? ""),
      flows: rows.map((row) => row.flowId ?? ""),
      landings: rows.map((row) => row.landingId ?? ""),
      sources: rows.map((row) => row.sourceId ?? ""),
    });
    return c.json({
      ok: true,
      since: p.since,
      until: p.until ?? null,
      limit: p.limit,
      rows: rows.map((row) => ({ ...row, labels: rowEntityLabels(labels, row) })),
      context_snapshot_iso: p.contextSnapshotISO,
      next_before: hasMore ? (tail?.createdAt ?? null) : null,
      next_before_id: hasMore ? (tail?.id ?? null) : null,
    });
  } catch {
    return c.json({ ok: false, status: 502, ...safeQueryError(c) }, 502);
  }
});
