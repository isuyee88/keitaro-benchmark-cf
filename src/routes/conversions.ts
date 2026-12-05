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
import { batchInsertAdminLogs, postbackResultsToLogs } from "../lib/admin-logs";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { writeCapacityCache, buildCapacityWritebackFromDb } from "../lib/capacity-cache-writeback";
import { parseFilterRules, type FilterRule } from "../../shared/table-filters";
import { rowEntityLabels, loadEntityLabels } from "../lib/entity-labels";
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
conversions.get("/:id/history", async (c) => {
  const positive = (value: string) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
  const id = c.req.param("id");
  const before = c.req.query("before_id");
  const rawLimit = c.req.query("limit") ?? "50";
  if (!positive(id) || (before !== undefined && !positive(before)) || !positive(rawLimit) || Number(rawLimit) > 100)
    return c.json({ ok: false, error: "positive row/cursor ids and limit 1..100 required" }, 400);
  try {
    const limit = Number(rawLimit);
    const queries = [
      prepareStmt(c.env.DB, "SELECT conversion_id FROM conversions WHERE id = ?", [Number(id)]),
      prepareStmt(
        c.env.DB,
        `SELECT id,from_status AS fromStatus,from_conversion_type AS fromConversionType,
        from_status_raw AS fromStatusRaw,to_status AS toStatus,to_conversion_type AS toConversionType,
        to_status_raw AS toStatusRaw,source,observed_at AS observedAt
        FROM conversion_status_history WHERE conversion_row_id = ?${before ? " AND id < ?" : ""}
        ORDER BY id DESC LIMIT ?`,
        [Number(id), ...(before ? [Number(before)] : []), limit + 1],
      ),
    ];
    const result = await executeBatch(c.env.DB, queries);
    const conversion = result[0]?.results?.[0] as { conversion_id: string } | undefined;
    if (!conversion) return c.json({ ok: false, error: "conversion not found" }, 404);
    const allRows = (result[1]?.results ?? []) as Array<Record<string, unknown>>;
    const rows = allRows.slice(0, limit);
    return c.json({
      ok: true,
      conversionId: conversion.conversion_id,
      rows,
      nextBeforeId: allRows.length > limit ? Number(rows.at(-1)?.id) : null,
    });
  } catch {
    return c.json({ ok: false, error: "conversion history unavailable" }, 502);
  }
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

conversions.get("/", async (c) => {
  let idSearch: string | undefined;
  try {
    idSearch = parseLogSearch(c.req.queries("q"));
  } catch (error) {
    return c.json({ ok: false, status: 400, error: (error as Error).message }, 400);
  }
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) {
    return c.json({ ok: false, status: 400, error: "bad ?since_iso=, ISO timestamp required" }, 400);
  }
  const since = sinceFromQuery(rawSince, 24 * 7);
  const rawContextSnapshot = c.req.query("context_snapshot_iso");
  if (
    rawContextSnapshot &&
    (!/^\d{4}-\d{2}-\d{2}T/.test(rawContextSnapshot) ||
      !Number.isFinite(Date.parse(rawContextSnapshot)) ||
      Date.parse(rawContextSnapshot) > Date.now() + 300_000)
  )
    return c.json({ ok: false, status: 400, error: "bad context_snapshot_iso" }, 400);
  const contextSnapshotISO = rawContextSnapshot ? new Date(rawContextSnapshot).toISOString() : new Date().toISOString();

  // #53 可选窗口上界（左闭右开）：空=不设上界（旧行为）。
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawUntil)) {
    return c.json({ ok: false, status: 400, error: "bad ?until_iso=, ISO timestamp required" }, 400);
  }
  const until = rawUntil || undefined;
  if (until && Date.parse(until) <= Date.parse(since)) {
    return c.json({ ok: false, status: 400, error: "until_iso must be after since_iso" }, 400);
  }

  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return c.json({ ok: false, status: 400, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
  }

  const before = c.req.query("before");
  if (before && Number.isNaN(Date.parse(before))) {
    return c.json({ ok: false, status: 400, error: "bad ?before=, ISO timestamp required" }, 400);
  }

  const rawBeforeId = c.req.query("before_id");
  let beforeId: number | undefined;
  if (rawBeforeId) {
    beforeId = Number(rawBeforeId);
    if (!Number.isSafeInteger(beforeId) || beforeId < 1) {
      return c.json({ ok: false, status: 400, error: "bad ?before_id=, positive integer required" }, 400);
    }
  }

  const campaignId = c.req.query("campaign_id") || undefined;
  const offerId = c.req.query("offer_id") || undefined;
  const conversionId = c.req.query("conversion_id") || undefined;
  for (const [name, value] of [
    ["campaign_id", campaignId],
    ["offer_id", offerId],
    ["conversion_id", conversionId],
  ] as const) {
    if (value && value.length > MAX_FILTER_LEN) {
      return c.json({ ok: false, status: 400, error: `${name} too long` }, 400);
    }
  }

  const rawStatus = c.req.query("status") || undefined;
  let status: ConversionStatusFilter | undefined;
  if (rawStatus) {
    if (!isConversionStatus(rawStatus)) {
      return c.json(
        {
          ok: false,
          status: 400,
          error: "bad ?status=, approved|rejected|sale|lead|registration|deposit|trash|custom",
        },
        400,
      );
    }
    status = rawStatus;
  }

  let filters: FilterRule[];
  try {
    filters = parseFilterRules(c.req.query("filters"), "conversions");
  } catch (error) {
    return c.json({ ok: false, status: 400, error: error instanceof Error ? error.message : "Invalid filters" }, 400);
  }

  // #141-B 服务端排序参数。sort 必须命中白名单键（未知列 400，杜绝 ORDER BY 注入）；
  // order 只允许 asc/desc（缺省 asc）；offset 仅排序模式使用，0..100000 非负整数。
  const sortParam = c.req.query("sort") || undefined;
  const sortCol =
    sortParam && Object.hasOwn(CONVERSION_SORT_COLUMNS, sortParam) ? (sortParam as ConversionSortKey) : undefined;
  if (sortParam && !sortCol) {
    return c.json(
      { ok: false, status: 400, error: `bad ?sort=, allowed: ${Object.keys(CONVERSION_SORT_COLUMNS).join(",")}` },
      400,
    );
  }
  const orderRaw = c.req.query("order");
  const sortDir = orderRaw === "asc" || orderRaw === "desc" ? orderRaw : undefined;
  if (orderRaw && !sortDir) return c.json({ ok: false, status: 400, error: "bad ?order=, asc|desc" }, 400);
  const sortActive = Boolean(sortCol);
  const rawOffset = c.req.query("offset");
  let offset: number | undefined;
  if (rawOffset !== undefined && rawOffset !== "") {
    offset = Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
      return c.json({ ok: false, status: 400, error: "bad ?offset=, integer 0..100000" }, 400);
    }
  }
  try {
    const q = conversionLogQuery({
      contextSnapshotISO,
      sinceISO: since,
      untilISO: until,
      // #141-B：排序模式剔除复合游标——(created_at, id) 游标只对默认 created_at 排序有效，
      // 混用会静默丢行；排序模式改走 OFFSET 分页（与 clicks 路由 #35 同一契约）。
      beforeISO: sortActive ? undefined : before,
      beforeId: sortActive ? undefined : beforeId,
      campaignId,
      offerId,
      status,
      conversionId,
      idSearch,
      filters,
      limit,
      ...(sortActive ? { sortCol, sortDir: sortDir ?? "asc", offset } : {}),
    });
    const rowsRaw = await queryAll<Record<string, unknown>>(c.env.DB, q.sql, q.params);
    // #281 隐私开关：collecting=false 表示当前采集通道关闭，读模型把非 captured 的缺失快照
    // 记作「未采集（privacy_disabled）」，不再显示为会继续推进的 pending。
    const runtime = await loadRuntimeSettings(c.env);
    const collecting = runtime.privacy.allowCollectingData === true;
    const all = mapConversionRows(rowsRaw, { collecting });
    const hasMore = all.length > limit;
    const rows = hasMore ? all.slice(0, limit) : all;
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
      since,
      until: until ?? null,
      limit,
      rows: rows.map((row) => ({ ...row, labels: rowEntityLabels(labels, row) })),
      context_snapshot_iso: contextSnapshotISO,
      next_before: hasMore ? (tail?.createdAt ?? null) : null,
      next_before_id: hasMore ? (tail?.id ?? null) : null,
    });
  } catch {
    return c.json({ ok: false, status: 502, ...safeQueryError(c) }, 502);
  }
});
