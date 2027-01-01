/**
 * @module routes/admin/entity-update
 * @description Single-entity full replacement (`PUT /api/admin/:name/:id`) pipeline with optimistic concurrency and lifecycle guards.
 */
import type { Context } from "hono";
import type { Env } from "../../types";
import {
  d1BookmarkOf,
  dbSession,
  executeBatch,
  executeSql,
  parseD1Bookmark,
  prepareStmt,
  queryOne,
} from "../../infra/db";
import {
  ENTITIES,
  getEntityById,
  serializeEntityRow,
  updateEntity,
  type EntityDef,
  type EntityName,
  type EntityQuery,
} from "../../lib/entities";
import { writeFlow } from "../../lib/flow-drafts";
import { invalidateLandingAliasIndex } from "../../lib/landing-alias";
import { invalidateLandingAliasEdgeCache } from "../../lib/landing-alias-cache";
import { invalidateHostPolicyCache } from "../../lib/host-policy";
import { invalidateConfigForEntity } from "../../lib/live-config-cache";
import { guardTargetLifecycle } from "../../lib/target-lifecycle";
import { prepareCampaignActivation } from "../../lib/campaign-lifecycle";
import { independentLandingReferences, independentLandingShapeError } from "../../lib/independent-activation";
import { prepareDeliveryDomainEdit, prepareLandingRuntimeUpdate } from "../../lib/runtime-publication";
import { isLandingRedirectTemplate } from "../../lib/click-response";
import {
  guardIndependentOfferLifecycle,
  independentOfferIsReferenced,
  prepareIndependentTargetEdit,
} from "../../lib/independent-offer-targets";
import { isUniqueError } from "../../modules/shared/db-util";
import {
  GROUP_REF_TABLES,
  maybeCompileModularLandingHtml,
  syncOfferCache,
  targetLifecycleConflict,
  validationError,
} from "./shared";

function isExternalRedirectValid(c: Context<{ Bindings: Env }>, rawUrl: unknown): boolean {
  const origins = [new URL(c.req.url).origin, ...(c.env.TRACKER_ORIGIN ? [new URL(c.env.TRACKER_ORIGIN).origin] : [])];
  return !origins.some((origin) => !isLandingRedirectTemplate(String(rawUrl), origin));
}

async function updateGroupWithCascade(
  c: Context<{ Bindings: Env }>,
  def: EntityDef,
  id: string,
  data: Record<string, unknown>,
): Promise<Response> {
  const prev = await queryOne<{ name: string }>(
    c.env.DB,
    "SELECT name FROM groups WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (!prev) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const q = updateEntity(def, id, data);
  const nextName = String(data.name);
  const stmts = [prepareStmt(c.env.DB, q.sql, q.params)];
  if (nextName !== prev.name) {
    for (const t of GROUP_REF_TABLES) {
      stmts.push(prepareStmt(c.env.DB, `UPDATE ${t} SET group_name = ? WHERE group_name = ?`, [nextName, prev.name]));
    }
  }
  let results;
  try {
    results = await executeBatch(c.env.DB, stmts);
  } catch (e) {
    if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
    throw e;
  }
  if (Number(results[0]?.meta?.changes ?? 0) === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const g = getEntityById(def, id);
  const row = await queryOne(c.env.DB, g.sql, g.params);
  return c.json({ ok: true, row: serializeEntityRow(row as Record<string, unknown>) });
}

function buildBaseUpdateQuery(
  def: EntityDef,
  name: EntityName,
  id: string,
  data: Record<string, unknown>,
  body: Record<string, unknown>,
): EntityQuery {
  const q = updateEntity(def, id, data);
  if (name === "offers" && Object.prototype.hasOwnProperty.call(body, "status")) {
    const marker = ", updated_at = ";
    const idx = q.sql.indexOf(marker);
    if (idx !== -1) {
      return { sql: `${q.sql.slice(0, idx)}, status_source = 'manual'${q.sql.slice(idx)}`, params: q.params };
    }
  }
  return q;
}

async function readDomainOldHost(db: D1Database, name: EntityName, id: string): Promise<string | null> {
  if (name !== "domains") return null;
  try {
    const drow = await queryOne<{ hostname: string }>(
      db,
      "SELECT hostname FROM domains WHERE id=? AND archived_at IS NULL",
      [id],
    );
    return drow?.hostname ?? null;
  } catch {
    return null;
  }
}

interface UpdateGuardContext {
  query: EntityQuery;
  independentTarget: Awaited<ReturnType<typeof prepareIndependentTargetEdit>> | null;
  preparedLanding: Awaited<ReturnType<typeof prepareLandingRuntimeUpdate>> | null;
  invalidLandingContent: string | false;
  guardedTarget: boolean;
}

const CAMPAIGN_ROUTING_KEYS = ["state", "default_offer_id", "flow_rotation", "bind_visitors", "domain_id"] as const;

type PreparedGuards = {
  invalidLandingContent: string | false;
  activation: Exclude<Awaited<ReturnType<typeof prepareCampaignActivation>>, { error: string }> | null;
  independentTarget: Exclude<Awaited<ReturnType<typeof prepareIndependentTargetEdit>>, { error: string }> | null;
  landingDomainGuard: Exclude<Awaited<ReturnType<typeof prepareDeliveryDomainEdit>>, { error: string }> | null;
  preparedLanding: Awaited<ReturnType<typeof prepareLandingRuntimeUpdate>> | null;
};

async function prepareCampaignAndLandingGuards(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  data: Record<string, unknown>,
  before: Record<string, unknown> | null,
): Promise<
  | {
      ok: true;
      invalidLandingContent: string | false;
      activation: PreparedGuards["activation"];
      preparedLanding: PreparedGuards["preparedLanding"];
    }
  | { ok: false; response: Response }
> {
  const shapeErr =
    name === "landings" ? independentLandingShapeError(data.type, data.html, data.url, data.redirect_type) : false;
  const invalidLandingContent: string | false = shapeErr || false;
  if (invalidLandingContent && data.state === "active") {
    const dependent = await queryOne(c.env.DB, `${independentLandingReferences} LIMIT 1`, [id]);
    if (dependent)
      return { ok: false, response: c.json({ ok: false, status: 400, error: invalidLandingContent }, 400) };
  }
  const routingChanged = Boolean(
    before && CAMPAIGN_ROUTING_KEYS.some((k) => (before[k] ?? null) !== (data[k] ?? null)),
  );
  const activation =
    name === "campaigns" && data.state === "active" && routingChanged
      ? await prepareCampaignActivation(c.env.DB, data, c.req.url, id, undefined, c.env.TRACKER_ORIGIN, c.env)
      : null;
  if (activation && "error" in activation)
    return { ok: false, response: c.json({ ok: false, status: 400, error: activation.error }, 400) };
  const landingOpts = {
    requestUrl: c.req.url,
    trackerOrigin: c.env.TRACKER_ORIGIN,
    LANDING_DELIVERY_PUBLISHER: c.env.LANDING_DELIVERY_PUBLISHER,
  };
  const preparedLanding =
    name === "landings" && data.state === "active"
      ? await prepareLandingRuntimeUpdate(c.env.DB, id, data, landingOpts)
      : null;
  return { ok: true, invalidLandingContent, activation, preparedLanding };
}

async function prepareUpdateGuards(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  data: Record<string, unknown>,
  before: Record<string, unknown> | null,
): Promise<{ ok: true; guards: PreparedGuards } | { ok: false; response: Response }> {
  const base = await prepareCampaignAndLandingGuards(c, name, id, data, before);
  if (!base.ok) return base;
  const independentTarget =
    name === "domains" || (name === "offers" && data.status === "active")
      ? await prepareIndependentTargetEdit(c.env.DB, name, id, data, c.req.url, c.env.TRACKER_ORIGIN)
      : null;
  if (independentTarget && "error" in independentTarget)
    return { ok: false, response: c.json({ ok: false, status: 400, error: independentTarget.error }, 400) };
  const landingDomainGuard =
    name === "domains"
      ? await prepareDeliveryDomainEdit(c.env.DB, id, data, {
          requestUrl: c.req.url,
          trackerOrigin: c.env.TRACKER_ORIGIN,
          LANDING_DELIVERY_PUBLISHER: c.env.LANDING_DELIVERY_PUBLISHER,
        })
      : null;
  if (landingDomainGuard && "error" in landingDomainGuard)
    return { ok: false, response: c.json({ ok: false, status: 400, error: landingDomainGuard.error }, 400) };
  return {
    ok: true,
    guards: {
      invalidLandingContent: base.invalidLandingContent,
      activation: base.activation,
      independentTarget,
      landingDomainGuard,
      preparedLanding: base.preparedLanding,
    },
  };
}

function composeGuardedUpdateSql(
  baseQuery: EntityQuery,
  name: EntityName,
  id: string,
  data: Record<string, unknown>,
  before: Record<string, unknown> | null,
  g: PreparedGuards,
): UpdateGuardContext {
  const guardedTarget =
    (name === "offers" && data.status !== "active") || (name === "landings" && data.state !== "active");
  const directlyGuarded = guardedTarget
    ? guardTargetLifecycle(baseQuery, name as "offers" | "landings", id, true)
    : baseQuery;
  const lifecycleQuery =
    name === "offers" && guardedTarget ? guardIndependentOfferLifecycle(directlyGuarded, id) : directlyGuarded;
  let query: EntityQuery = g.invalidLandingContent
    ? {
        sql: `${lifecycleQuery.sql} AND NOT EXISTS (${independentLandingReferences})`,
        params: [...lifecycleQuery.params, id],
      }
    : lifecycleQuery;
  if (g.preparedLanding)
    query = {
      sql: `${query.sql} AND ${g.preparedLanding.sql}`,
      params: [...query.params, ...g.preparedLanding.params],
    };
  if (g.landingDomainGuard)
    query = {
      sql: `${query.sql} AND ${g.landingDomainGuard.sql}`,
      params: [...query.params, ...g.landingDomainGuard.params],
    };
  if (g.independentTarget) query = g.independentTarget.guard(query);
  if (g.activation) query = g.activation.guard(query);
  if (before) {
    query = {
      sql: `${query.sql} AND state IS ? AND default_offer_id IS ? AND flow_rotation IS ? AND bind_visitors IS ? AND domain_id IS ?`,
      params: [...query.params, ...CAMPAIGN_ROUTING_KEYS.map((k) => before[k])],
    };
  }
  return {
    query,
    independentTarget: g.independentTarget,
    preparedLanding: g.preparedLanding,
    invalidLandingContent: g.invalidLandingContent,
    guardedTarget,
  };
}

async function buildGuardedUpdateQuery(
  c: Context<{ Bindings: Env }>,
  def: EntityDef,
  name: EntityName,
  id: string,
  data: Record<string, unknown>,
  body: Record<string, unknown>,
  before: Record<string, unknown> | null,
): Promise<{ ok: true; ctx: UpdateGuardContext } | { ok: false; response: Response }> {
  const prep = await prepareUpdateGuards(c, name, id, data, before);
  if (!prep.ok) return prep;
  const baseQuery = buildBaseUpdateQuery(def, name, id, data, body);
  return { ok: true, ctx: composeGuardedUpdateSql(baseQuery, name, id, data, before, prep.guards) };
}

async function handleUpdateZeroChanges(
  c: Context<{ Bindings: Env }>,
  def: EntityDef,
  name: EntityName,
  id: string,
  before: Record<string, unknown> | null,
  ctx: UpdateGuardContext,
): Promise<Response> {
  if (ctx.independentTarget) {
    const existing = await queryOne(c.env.DB, `SELECT id FROM ${def.table} WHERE id=? AND archived_at IS NULL`, [id]);
    return existing
      ? c.json(
          {
            ok: false,
            status: 409,
            error: "Offer URL, Campaign domain or dependent independent Flow changed; reload before saving",
          },
          409,
        )
      : c.json({ ok: false, status: 404, error: "not found" }, 404);
  }
  if (ctx.preparedLanding)
    return c.json({ ok: false, status: 409, error: "Landing or dependent Flow changed; reload before saving" }, 409);
  if (ctx.invalidLandingContent) {
    const conflict = await targetLifecycleConflict(c, "landings", id);
    if (conflict) return conflict;
  }
  if (before)
    return c.json({ ok: false, status: 409, error: "Campaign or targets changed; reload before saving" }, 409);
  if (ctx.guardedTarget) {
    const conflict = await targetLifecycleConflict(c, name as "offers" | "landings", id);
    if (conflict) return conflict;
    if (name === "offers" && (await independentOfferIsReferenced(c.env.DB, id)))
      return c.json(
        { ok: false, status: 409, error: "Offer is required by an active independent Flow capacity alternative" },
        409,
      );
  }
  return c.json({ ok: false, status: 404, error: "not found" }, 404);
}

/**
 * Validates, guards, updates, and publishes an existing entity row.
 * Shared between `PUT /api/admin/:name/:id` and internal callers (e.g., offer import, blacklist-rule).
 *
 * @param c - Hono request context.
 * @param name - Target entity type.
 * @param id - Target entity ID.
 * @param body - Unvalidated replacement payload.
 * @returns HTTP 200 `{ ok: true, row }` on success or 4xx error response.
 */
const CONFIG_INVALIDATED_ENTITIES = new Set<EntityName>(["campaigns", "offers", "landings", "networks"]);

async function publishUpdatedEntity(
  c: Context<{ Bindings: Env }>,
  writeDb: ReturnType<typeof dbSession>,
  def: EntityDef,
  name: EntityName,
  id: string,
  domainOldHost: string | null,
): Promise<Response> {
  const g = getEntityById(def, id);
  const row = await queryOne(writeDb, g.sql, g.params);
  const serialized = row ? serializeEntityRow(row as Record<string, unknown>) : null;
  await syncOfferCache(c, name, serialized);
  if (CONFIG_INVALIDATED_ENTITIES.has(name)) await invalidateConfigForEntity(c.env, name, id, "admin");
  if (name === "landings") await invalidateLandingAliasIndex(c.env);
  if (name === "campaigns" || name === "offers") invalidateLandingAliasEdgeCache(c.env);
  if (name === "domains" && serialized?.hostname) {
    const next = String(serialized.hostname);
    await invalidateHostPolicyCache(c.env, next);
    if (domainOldHost && domainOldHost !== next) await invalidateHostPolicyCache(c.env, domainOldHost);
  }
  const nextBookmark = d1BookmarkOf(writeDb);
  if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
  return c.json({ ok: true, row: serialized });
}

export async function updateEntityObject(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  body: Record<string, unknown>,
): Promise<Response> {
  if (name === "flows") return writeFlow(c, body, id);
  const def: EntityDef = ENTITIES[name];
  const parsed = def.schema.safeParse(body);
  if (!parsed.success) return validationError(c, parsed.error.issues);
  await maybeCompileModularLandingHtml(name, parsed.data as Record<string, unknown>);
  if (name === "landings" && parsed.data.type === "redirect" && !isExternalRedirectValid(c, parsed.data.url))
    return c.json({ ok: false, status: 400, error: "Landing Redirect URL must be external to the tracker" }, 400);
  if (name === "groups") return updateGroupWithCascade(c, def, id, parsed.data);
  const before =
    name === "campaigns"
      ? await queryOne<Record<string, unknown>>(
          c.env.DB,
          "SELECT * FROM campaigns WHERE id=? AND archived_at IS NULL",
          [id],
        )
      : null;
  if (name === "campaigns" && !before) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const domainOldHost = await readDomainOldHost(c.env.DB, name, id);
  const guardResult = await buildGuardedUpdateQuery(c, def, name, id, parsed.data, body, before);
  if (!guardResult.ok) return guardResult.response;
  const writeDb = dbSession(c.env.DB, parseD1Bookmark(c.req.header("x-d1-bookmark")) ?? "first-primary");
  let changes: number;
  try {
    changes = (await executeSql(writeDb, guardResult.ctx.query.sql, guardResult.ctx.query.params)).changes;
  } catch (e) {
    if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
    throw e;
  }
  if (!changes) return handleUpdateZeroChanges(c, def, name, id, before, guardResult.ctx);
  return publishUpdatedEntity(c, writeDb, def, name, id, domainOldHost);
}
