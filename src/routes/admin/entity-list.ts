/**
 * @module routes/admin/entity-list
 * @description Paginated list (`GET /`) and single-record fetch (`GET /:id`) handlers for admin entity routes.
 */
import type { Context, Hono } from "hono";
import type { Env } from "../../types";
import { d1BookmarkOf, executeBatch, parseD1Bookmark, prepareStmt, queryAll, queryOne } from "../../infra/db";
import {
  countEntityFiltered,
  getEntityById,
  listEntityPaged,
  readCampaignFlowCounts,
  readDomainCampaignCounts,
  readLandingOfferCounts,
  serializeEntityRow,
  serializeEntityRows,
  sortableColumns,
  workbenchEntityFilter,
  workbenchEntityPage,
  workbenchEntityRows,
  type EntityDef,
  type EntityListFilter,
  type EntityName,
  type WorkbenchEntityName,
} from "../../lib/entities";
import { loadFlowDetail } from "../../lib/flow-config";
import { readOfferCapacities } from "../../lib/offer-capacity";
import { withFlowMembership } from "../../lib/flow-visibility";
import { mayReadAdminObject } from "../../lib/auth";
import { adminReadMode, adminReadSession } from "../../lib/hot-path-session";
import { sortWorkbenchIds, workbenchMetricSort } from "../../lib/entity-metric-sort";
import { readWorkbenchIds, readWorkbenchMetrics, workbenchReadError, workbenchWindow } from "../../lib/report-object";
import { DEFAULT_LIMIT, GROUP_REF_TABLES, MAX_LIMIT } from "./shared";

interface ParsedListParams {
  includeCapacity?: string;
  includeFlowCounts: boolean;
  fresh: boolean;
  limit: number;
  offset: number;
  sort: string;
  order: "asc" | "desc";
  workbenchName?: WorkbenchEntityName;
  metricSort?: ReturnType<typeof workbenchMetricSort>;
  withClicks: boolean;
  filter: EntityListFilter;
}

function parseListFlags(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
):
  | { ok: true; includeCapacity?: string; includeFlowCounts: boolean; fresh: boolean }
  | { ok: false; response: Response } {
  const includeCapacity = c.req.query("include_capacity");
  if (includeCapacity !== undefined && (name !== "offers" || !["0", "1"].includes(includeCapacity)))
    return {
      ok: false,
      response: c.json({ ok: false, status: 400, error: "bad ?include_capacity=, 0|1 (Offers only)" }, 400),
    };
  const rawIncludeFlowCounts = c.req.query("include_flow_counts");
  if (rawIncludeFlowCounts !== undefined && (name !== "campaigns" || !["0", "1"].includes(rawIncludeFlowCounts)))
    return {
      ok: false,
      response: c.json({ ok: false, status: 400, error: "bad ?include_flow_counts=, 0|1 (Campaigns only)" }, 400),
    };
  const rawFresh = c.req.query("fresh");
  if (rawFresh !== undefined && !["0", "1"].includes(rawFresh))
    return { ok: false, response: c.json({ ok: false, status: 400, error: "bad ?fresh=, 0|1" }, 400) };
  return { ok: true, includeCapacity, includeFlowCounts: rawIncludeFlowCounts === "1", fresh: rawFresh === "1" };
}

function parseSortAndOrder(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  def: EntityDef,
):
  | {
      ok: true;
      sort: string;
      order: "asc" | "desc";
      workbenchName?: WorkbenchEntityName;
      metricSort?: ReturnType<typeof workbenchMetricSort>;
    }
  | { ok: false; response: Response } {
  const sort = c.req.query("sort") || "created_at";
  const workbenchName = name === "sources" || name === "networks" ? name : undefined;
  const metricSort = workbenchName ? workbenchMetricSort(workbenchName, sort) : undefined;
  if (!metricSort && !sortableColumns(def).includes(sort))
    return {
      ok: false,
      response: c.json(
        { ok: false, status: 400, error: `bad ?sort=, allowed: ${sortableColumns(def).join(",")}` },
        400,
      ),
    };
  const rawOrder = (c.req.query("order") || "desc").toLowerCase();
  if (rawOrder !== "asc" && rawOrder !== "desc")
    return { ok: false, response: c.json({ ok: false, status: 400, error: "bad ?order=, asc|desc" }, 400) };
  return { ok: true, sort, order: rawOrder, workbenchName, metricSort };
}

function parseEntityListFilter(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  def: EntityDef,
): { ok: true; filter: EntityListFilter } | { ok: false; response: Response } {
  const campaignId = c.req.query("campaign_id");
  const badCampaign =
    campaignId !== undefined && (!def.fields.includes("campaign_id") || !campaignId.trim() || campaignId.length > 128);
  if (badCampaign) return { ok: false, response: c.json({ ok: false, status: 400, error: "bad ?campaign_id=" }, 400) };
  const rawFavourite = c.req.query("favourite");
  if (rawFavourite !== undefined && (name !== "flows" || !["0", "1"].includes(rawFavourite)))
    return { ok: false, response: c.json({ ok: false, status: 400, error: "bad ?favourite=, 0|1 (Flows only)" }, 400) };
  const trimParam = (key: string) => (c.req.query(key) ?? "").trim().slice(0, 128) || undefined;
  return {
    ok: true,
    filter: {
      ...workbenchEntityFilter((key) => c.req.query(key)),
      source: trimParam("source"),
      network: trimParam("network"),
      landing: name === "offers" ? trimParam("landing") : undefined,
      campaignId,
      favourite: rawFavourite === undefined ? undefined : rawFavourite === "1",
    },
  };
}

function parseListParams(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  def: EntityDef,
): { ok: true; params: ParsedListParams } | { ok: false; response: Response } {
  const flags = parseListFlags(c, name);
  if (!flags.ok) return flags;
  const limit = c.req.query("limit") ? Number(c.req.query("limit")) : DEFAULT_LIMIT;
  const offset = c.req.query("offset") ? Number(c.req.query("offset")) : 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    return { ok: false, response: c.json({ ok: false, status: 400, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400) };
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000)
    return { ok: false, response: c.json({ ok: false, status: 400, error: "bad ?offset=" }, 400) };
  const sortOrder = parseSortAndOrder(c, name, def);
  if (!sortOrder.ok) return sortOrder;
  const parsedFilter = parseEntityListFilter(c, name, def);
  if (!parsedFilter.ok) return parsedFilter;
  return {
    ok: true,
    params: {
      ...flags,
      ...sortOrder,
      limit,
      offset,
      withClicks: name === "sources" && c.req.query("clicks") === "1",
      filter: parsedFilter.filter,
    },
  };
}

async function queryWorkbenchList(
  c: Context<{ Bindings: Env }>,
  db: D1Database,
  workbenchName: WorkbenchEntityName,
  p: ParsedListParams,
): Promise<
  | { ok: true; listRows: Record<string, unknown>[]; total: number; direct?: Response }
  | { ok: false; response: Response }
> {
  const window = workbenchWindow(c.req.query("since_iso"), c.req.query("until_iso"));
  if (!window)
    return { ok: false, response: c.json({ ok: false, status: 400, error: "invalid workbench date range" }, 400) };
  try {
    const allIds = await readWorkbenchIds(db, workbenchName, p.filter);
    const dimension = workbenchName === "sources" ? "sourceId" : "networkId";
    const needMetrics = p.metricSort || p.withClicks;
    const allMetrics =
      needMetrics && allIds.length > 0
        ? await readWorkbenchMetrics(c.env, db, workbenchName, allIds, window, p.fresh)
        : [];
    const ids = p.withClicks
      ? allIds.filter((id) =>
          allMetrics.some(
            (m) =>
              String((m as Record<string, unknown>)[dimension]) === id &&
              Number((m as Record<string, unknown>)["clicks"] ?? 0) > 0,
          ),
        )
      : allIds;
    const total = ids.length;
    if (p.offset >= total) return { ok: true, listRows: [], total };
    if (!p.metricSort) {
      const page = workbenchEntityPage(workbenchName, p.filter, ids, p.sort, p.order, p.limit, p.offset);
      const listRows = await queryAll<Record<string, unknown>>(db, page.sql, page.params);
      return {
        ok: true,
        listRows,
        total,
        direct: c.json({ ok: true, limit: p.limit, offset: p.offset, total, rows: serializeEntityRows(listRows) }),
      };
    }
    const pageIds = sortWorkbenchIds(ids, allMetrics, dimension, p.metricSort, p.order).slice(
      p.offset,
      p.offset + p.limit,
    );
    if (!pageIds.length) return { ok: true, listRows: [], total };
    const page = workbenchEntityRows(workbenchName, p.filter, pageIds);
    const results = await queryAll<Record<string, unknown>>(db, page.sql, page.params);
    const byId = new Map(results.map((row) => [String(row.id), row]));
    return { ok: true, listRows: pageIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])), total };
  } catch (error) {
    return { ok: false, response: c.json({ ok: false, status: 502, error: workbenchReadError(error) }, 502) };
  }
}

async function attachGroupOccupancy(db: D1Database, payloadRows: Array<Record<string, unknown>>): Promise<void> {
  try {
    const byEntity: Record<string, Map<string, number>> = {};
    const statements = GROUP_REF_TABLES.map((table) =>
      prepareStmt(db, `SELECT group_name, COUNT(*) AS n FROM ${table} WHERE archived_at IS NULL GROUP BY group_name`),
    );
    const results = await executeBatch(db, statements);
    GROUP_REF_TABLES.forEach((table, index) => {
      const map = new Map<string, number>();
      for (const row of (results[index]?.results ?? []) as Record<string, unknown>[]) {
        if (row.group_name != null) map.set(String(row.group_name), Number(row.n ?? 0));
      }
      byEntity[table] = map;
    });
    for (const row of payloadRows) {
      const groupName = String(row["name"] ?? "");
      let sum = 0;
      const counts: Record<string, number> = {};
      for (const table of GROUP_REF_TABLES) {
        const n = byEntity[table].get(groupName) ?? 0;
        counts[table] = n;
        sum += n;
      }
      row["occupancy"] = { total: sum, byEntity: counts };
    }
  } catch {
    for (const row of payloadRows) row["occupancy_status"] = "unavailable";
  }
}

async function attachCountMap(
  payloadRows: Array<Record<string, unknown>>,
  countKey: string,
  statusKey: string,
  readFn: () => Promise<Map<string, number>>,
): Promise<void> {
  try {
    const counts = await readFn();
    for (const row of payloadRows) row[countKey] = counts.get(String(row["id"]).trim()) ?? 0;
  } catch {
    for (const row of payloadRows) row[statusKey] = "unavailable";
  }
}

async function attachCampaignFlowCounts(
  c: Context<{ Bindings: Env }>,
  db: D1Database,
  rows: Record<string, unknown>[],
  payloadRows: Array<Record<string, unknown>>,
): Promise<void> {
  if (!mayReadAdminObject(c, "flows")) {
    for (const row of payloadRows) row["flow_count_status"] = "denied";
    return;
  }
  try {
    const counts = await readCampaignFlowCounts(db, rows);
    for (const row of payloadRows) {
      const value = counts.get(String(row["id"]).trim());
      if (value === undefined) row["flow_count_status"] = "unavailable";
      else row["flow_count"] = value;
    }
  } catch {
    for (const row of payloadRows) row["flow_count_status"] = "unavailable";
  }
}

async function attachEntityListExtras(
  c: Context<{ Bindings: Env }>,
  db: D1Database,
  name: EntityName,
  rows: Record<string, unknown>[],
  p: ParsedListParams,
): Promise<Array<Record<string, unknown>>> {
  let capacities: Awaited<ReturnType<typeof readOfferCapacities>> | undefined;
  if (p.includeCapacity === "1") {
    try {
      capacities = await readOfferCapacities(c.env.DB, rows);
    } catch {
      /* Usage failure stays distinct from an available zero. */
    }
  }
  const payloadRows: Array<Record<string, unknown>> =
    p.includeCapacity === "1"
      ? rows.map((row) => ({
          ...row,
          capacity: capacities?.has(String(row.id))
            ? { status: "available", value: capacities.get(String(row.id)) }
            : { status: "unavailable" },
        }))
      : rows;
  if (!payloadRows.length) return payloadRows;
  if (name === "landings")
    await attachCountMap(payloadRows, "offer_count", "offer_count_status", () =>
      readLandingOfferCounts(c.env.DB, rows),
    );
  if (name === "domains")
    await attachCountMap(payloadRows, "campaigns_count", "campaigns_count_status", () =>
      readDomainCampaignCounts(c.env.DB, rows),
    );
  if (name === "groups") await attachGroupOccupancy(c.env.DB, payloadRows);
  if (name === "campaigns" && p.includeFlowCounts) await attachCampaignFlowCounts(c, db, rows, payloadRows);
  return payloadRows;
}

async function handleListEntities(c: Context<{ Bindings: Env }>, name: EntityName, def: EntityDef) {
  const parsed = parseListParams(c, name, def);
  if (!parsed.ok) return parsed.response;
  const p = parsed.params;
  const requestBookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
  const db = p.fresh ? c.env.DB : adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), requestBookmark);
  let listRows: Record<string, unknown>[];
  let total: number;
  if (p.workbenchName && (p.metricSort || p.withClicks)) {
    const wb = await queryWorkbenchList(c, db, p.workbenchName, p);
    if (!wb.ok) return wb.response;
    if (wb.direct) return wb.direct;
    listRows = wb.listRows;
    total = wb.total;
  } else {
    const q = listEntityPaged(def, p.limit + 1, p.offset, p.filter, p.sort, p.order);
    const fetched = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
    const hasMore = fetched.length > p.limit;
    listRows = hasMore ? fetched.slice(0, p.limit) : fetched;
    if (!hasMore && (p.offset === 0 || listRows.length > 0)) {
      total = p.offset + listRows.length;
    } else {
      const cq = countEntityFiltered(def, p.filter);
      const countRow = await queryOne<{ n?: number }>(db, cq.sql, cq.params);
      total = Number(countRow?.n ?? 0);
    }
  }
  const rows = serializeEntityRows(listRows).map((row) => (name === "flows" ? withFlowMembership(row) : row));
  const payloadRows = await attachEntityListExtras(c, db, name, rows, p);
  const nextBookmark = d1BookmarkOf(db);
  if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
  return c.json({ ok: true, limit: p.limit, offset: p.offset, total, rows: payloadRows });
}

async function handleGetEntityById(c: Context<{ Bindings: Env }>, name: EntityName, def: EntityDef) {
  const requestBookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
  const db = requestBookmark
    ? adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), requestBookmark)
    : c.env.DB;
  if (name === "flows") {
    const row = await loadFlowDetail(db, c.req.param("id") ?? "");
    if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    const nextBookmark = d1BookmarkOf(db);
    if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
    return c.json({ ok: true, row });
  }
  const q = getEntityById(def, c.req.param("id") ?? "");
  const row = await queryOne(db, q.sql, q.params);
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const nextBookmark = d1BookmarkOf(db);
  if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
  return c.json({ ok: true, row: serializeEntityRow(row as Record<string, unknown>) });
}

/**
 * Registers `GET /` (paginated list with optional workbench metrics, capacity, and relation counts)
 * and `GET /:id` on an entity Hono router.
 *
 * @param r - Entity sub-router.
 * @param name - Entity name.
 * @param def - Entity definition.
 */
export function registerEntityListRoutes(r: Hono<{ Bindings: Env }>, name: EntityName, def: EntityDef): void {
  r.get("/", (c) => handleListEntities(c, name, def));
  r.get("/:id", (c) => handleGetEntityById(c, name, def));
}
