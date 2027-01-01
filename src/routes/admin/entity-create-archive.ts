/**
 * @module routes/admin/entity-create-archive
 * @description Single-entity creation and soft-delete (archive) pipelines shared by REST and bulk endpoints.
 */
import type { Context } from "hono";
import type { Env } from "../../types";
import { d1BookmarkOf, dbSession, executeSql, parseD1Bookmark, queryOne } from "../../infra/db";
import { invalidateKvKey } from "../../infra/cache";
import {
  ENTITIES,
  archiveEntity,
  getEntityById,
  insertEntity,
  serializeEntityRow,
  type EntityDef,
  type EntityName,
  type EntityQuery,
} from "../../lib/entities";
import { removeOfferConfig } from "../../lib/offer-config";
import { handleOfferProbeOutcome, isProbeAllowedUrl, probeOfferLink } from "../../lib/offer-link-probe";
import { tombstoneCampaignConfig } from "../../lib/campaign-config";
import { loadFlowDetail, removeCampaignFlows, syncCampaignFlows, syncLandingFlowVersions } from "../../lib/flow-config";
import { writeFlow } from "../../lib/flow-drafts";
import { listFlowCampaigns } from "../../lib/campaign-flows";
import { removeLandingConfig } from "../../lib/landing-config";
import { invalidateLandingAliasIndex } from "../../lib/landing-alias";
import { invalidateLandingAliasEdgeCache } from "../../lib/landing-alias-cache";
import { invalidateHostPolicyCache } from "../../lib/host-policy";
import { invalidateConfigForEntity } from "../../lib/live-config-cache";
import { guardTargetLifecycle } from "../../lib/target-lifecycle";
import { prepareCampaignActivation, prepareSourceCampaignRoutes } from "../../lib/campaign-lifecycle";
import { isLandingRedirectTemplate } from "../../lib/click-response";
import { guardIndependentOfferLifecycle, independentOfferIsReferenced } from "../../lib/independent-offer-targets";
import { isUniqueError } from "../../modules/shared/db-util";
import { compiledLandingKey, invalidateCompiledLandingsForOffer } from "../../lib/landing-offer-inline";
import {
  GROUP_REF_TABLES,
  maybeAutofillEntityName,
  maybeCompileModularLandingHtml,
  syncOfferCache,
  targetLifecycleConflict,
  validationError,
} from "./shared";

function isExternalRedirectValid(c: Context<{ Bindings: Env }>, rawUrl: unknown): boolean {
  const origins = [new URL(c.req.url).origin, ...(c.env.TRACKER_ORIGIN ? [new URL(c.env.TRACKER_ORIGIN).origin] : [])];
  return !origins.some((origin) => !isLandingRedirectTemplate(String(rawUrl), origin));
}

function maybeProbeCreatedOffer(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  serialized: Record<string, unknown> | null,
): void {
  if (name !== "offers" || !serialized || c.env.ENVIRONMENT === "test" || !isProbeAllowedUrl(String(serialized.url))) {
    return;
  }
  try {
    c.executionCtx.waitUntil(
      probeOfferLink(String(serialized.url)).then((probe) =>
        handleOfferProbeOutcome(
          c.env.DB,
          c.env.DOMAIN_CONFIG_CACHE,
          { FEISHU_WEBHOOK_URL: c.env.FEISHU_WEBHOOK_URL },
          {
            id: String(serialized.id),
            name: String(serialized.name),
            url: String(serialized.url),
            on_dead_link: typeof serialized.on_dead_link === "string" ? serialized.on_dead_link : null,
            alternative_offer_id:
              serialized.alternative_offer_id != null ? String(serialized.alternative_offer_id) : null,
          },
          probe,
        ),
      ),
    );
  } catch {
    /* no executionCtx in unit tests */
  }
}

/**
 * Validates, guards, inserts, and publishes a new entity row.
 * Shared between `POST /api/admin/:name` and `POST /api/admin/:name/bulk-clone`.
 *
 * @param c - Hono request context.
 * @param name - Target entity type.
 * @param body - Unvalidated request payload.
 * @returns HTTP 201 on success or 4xx error response.
 */
const CONFIG_INVALIDATED_ENTITIES = new Set<EntityName>(["campaigns", "offers", "landings", "networks"]);

async function publishCreatedEntity(
  c: Context<{ Bindings: Env }>,
  writeDb: ReturnType<typeof dbSession>,
  name: EntityName,
  def: EntityDef,
  newId: number,
): Promise<Response> {
  const g = getEntityById(def, String(newId));
  const row = await queryOne(writeDb, g.sql, g.params);
  const serialized = row ? serializeEntityRow(row as Record<string, unknown>) : null;
  await syncOfferCache(c, name, serialized);
  if (CONFIG_INVALIDATED_ENTITIES.has(name)) await invalidateConfigForEntity(c.env, name, String(newId), "admin");
  if (name === "landings") await invalidateLandingAliasIndex(c.env);
  if (name === "campaigns" || name === "offers") invalidateLandingAliasEdgeCache(c.env);
  if (name === "domains" && serialized?.hostname) await invalidateHostPolicyCache(c.env, String(serialized.hostname));
  maybeProbeCreatedOffer(c, name, serialized);
  const nextBookmark = d1BookmarkOf(writeDb);
  if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
  return c.json({ ok: true, row: serialized }, 201);
}

async function executeInsertQuery(
  c: Context<{ Bindings: Env }>,
  writeDb: ReturnType<typeof dbSession>,
  q: EntityQuery,
): Promise<{ ok: true; newId: number } | { ok: false; response: Response }> {
  try {
    const result = await executeSql(writeDb, q.sql, q.params);
    if (result.changes === 0)
      return {
        ok: false,
        response: c.json({ ok: false, status: 409, error: "Campaign targets changed; reload before saving" }, 409),
      };
    return { ok: true, newId: result.lastRowId ?? 0 };
  } catch (e) {
    if (isUniqueError(e))
      return { ok: false, response: c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409) };
    throw e;
  }
}

export async function createEntityObject(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  body: Record<string, unknown>,
): Promise<Response> {
  if (name === "flows") return writeFlow(c, body);
  const def: EntityDef = ENTITIES[name];
  const enrichedBody = await maybeAutofillEntityName(c.env.DB, name, body);
  const parsed = def.schema.safeParse(enrichedBody);
  if (!parsed.success) return validationError(c, parsed.error.issues);
  await maybeCompileModularLandingHtml(name, parsed.data as Record<string, unknown>);
  if (name === "landings" && parsed.data.type === "redirect" && !isExternalRedirectValid(c, parsed.data.url))
    return c.json({ ok: false, status: 400, error: "Landing Redirect URL must be external to the tracker" }, 400);
  const activation =
    name === "campaigns" && parsed.data.state === "active"
      ? await prepareCampaignActivation(
          c.env.DB,
          parsed.data,
          c.req.url,
          undefined,
          undefined,
          c.env.TRACKER_ORIGIN,
          c.env,
        )
      : null;
  if (activation && "error" in activation) return c.json({ ok: false, status: 400, error: activation.error }, 400);
  const baseQuery = insertEntity(def, undefined, parsed.data);
  const q = activation ? activation.guard(baseQuery) : baseQuery;
  const writeDb = dbSession(c.env.DB, parseD1Bookmark(c.req.header("x-d1-bookmark")) ?? "first-primary");
  const inserted = await executeInsertQuery(c, writeDb, q);
  if (!inserted.ok) return inserted.response;
  return publishCreatedEntity(c, writeDb, name, def, inserted.newId);
}

async function checkGroupArchiveInUse(c: Context<{ Bindings: Env }>, id: string): Promise<Response | null> {
  const g = await queryOne<{ name: string }>(c.env.DB, "SELECT name FROM groups WHERE id = ? AND archived_at IS NULL", [
    id,
  ]);
  if (!g) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const references: Record<string, number> = {};
  let used = 0;
  for (const t of GROUP_REF_TABLES) {
    const row = await queryOne<{ n: number }>(
      c.env.DB,
      `SELECT COUNT(*) AS n FROM ${t} WHERE group_name = ? AND archived_at IS NULL`,
      [g.name],
    );
    const n = Number(row?.n ?? 0);
    if (n > 0) {
      references[t] = n;
      used += n;
    }
  }
  return used > 0 ? c.json({ ok: false, status: 409, error: "group is in use", references }, 409) : null;
}

function buildArchiveQuery(def: EntityDef, name: EntityName, id: string): EntityQuery {
  const baseQuery = archiveEntity(def, id);
  const guardedTarget = name === "offers" || name === "landings";
  const directTargetQuery = guardedTarget ? guardTargetLifecycle(baseQuery, name, id) : baseQuery;
  const targetQuery = name === "offers" ? guardIndependentOfferLifecycle(directTargetQuery, id) : directTargetQuery;
  if (name !== "flows") return targetQuery;
  return {
    sql: `${targetQuery.sql} AND NOT EXISTS (
      SELECT 1 FROM campaign_flows cf
      JOIN campaigns c ON CAST(c.id AS TEXT) = cf.campaign_id AND c.archived_at IS NULL
      WHERE cf.flow_id = ?
    )`,
    params: [...targetQuery.params, id],
  };
}

async function handleArchiveZeroChanges(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  flowCampaign: string | null,
  hasSourceRoutes: boolean,
): Promise<Response> {
  if (name === "flows") {
    const referencedBy = await listFlowCampaigns(c.env.DB, id);
    if (referencedBy.length > 0)
      return c.json(
        { ok: false, status: 409, error: "Flow is referenced by Campaigns; detach it before archiving", referencedBy },
        409,
      );
  }
  if (hasSourceRoutes)
    return c.json(
      {
        ok: false,
        status: 409,
        error: `Campaign ${flowCampaign} routing changed; reload before removing its Flow, configure a fallback Offer or deactivate the Campaign first`,
      },
      409,
    );
  if (name === "flows" && (await loadFlowDetail(c.env.DB, id)))
    return c.json({ ok: false, status: 409, error: "Flow associations changed; reload before archiving" }, 409);
  if (name === "offers" || name === "landings") {
    const conflict = await targetLifecycleConflict(c, name, id);
    if (conflict) return conflict;
    if (name === "offers" && (await independentOfferIsReferenced(c.env.DB, id)))
      return c.json(
        { ok: false, status: 409, error: "Offer is required by an active independent Flow capacity alternative" },
        409,
      );
  }
  return c.json({ ok: false, status: 404, error: "not found" }, 404);
}

async function publishEntityArchiveCache(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  flowCampaign: string | null,
): Promise<void> {
  if (name === "offers") {
    await removeOfferConfig(c.env.DOMAIN_CONFIG_CACHE, id);
    await invalidateCompiledLandingsForOffer(c.env.LANDING_PAGE_CACHE, c.env.DB, id);
    await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    invalidateLandingAliasEdgeCache(c.env);
  } else if (name === "campaigns") {
    await tombstoneCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, id);
    await removeCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, id);
    invalidateLandingAliasEdgeCache(c.env);
  } else if (name === "flows") {
    await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, flowCampaign, c.env);
  } else if (name === "landings") {
    await removeLandingConfig(c.env.DOMAIN_CONFIG_CACHE, id);
    await syncLandingFlowVersions(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, id, c.env);
    await invalidateLandingAliasIndex(c.env);
    await invalidateKvKey(c.env.LANDING_PAGE_CACHE, compiledLandingKey(id));
    await invalidateKvKey(c.env.LANDING_PAGE_CACHE, `middleware:landing:${id}:v1`);
    await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
  } else if (name === "sources" || name === "networks") {
    await syncOfferCache(c, name, { id, archived_at: new Date().toISOString() });
  }
}

async function publishArchiveInvalidations(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  flowCampaign: string | null,
  domainHostname: string | null,
  deferInvalidation?: boolean,
): Promise<void> {
  try {
    await publishEntityArchiveCache(c, name, id, flowCampaign);
  } catch {
    console.warn("[runtime] archive publication deferred", { entity: name, id });
  }
  const invalidateVersion = !deferInvalidation && (CONFIG_INVALIDATED_ENTITIES.has(name) || name === "flows");
  if (invalidateVersion) await invalidateConfigForEntity(c.env, name, id, "admin");
  if (name === "domains" && domainHostname) await invalidateHostPolicyCache(c.env, domainHostname);
}

/**
 * Guards, soft-deletes (archives), and invalidates caches for a single entity row.
 * Shared between `DELETE /api/admin/:name/:id` and `POST /api/admin/:name/bulk-delete`.
 *
 * @param c - Hono request context.
 * @param name - Target entity type.
 * @param id - Target entity ID.
 * @param opts - Optional flags (`deferInvalidation` batches cache invalidation in bulk delete).
 * @returns HTTP 200 `{ ok: true, archived: true }` or 4xx error response.
 */
async function readArchivePreconditions(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
): Promise<
  | { ok: true; flowCampaign: string | null; flowBefore: Record<string, unknown> | null; domainHostname: string | null }
  | { ok: false; response: Response }
> {
  if (name === "groups") {
    const groupErr = await checkGroupArchiveInUse(c, id);
    if (groupErr) return { ok: false, response: groupErr };
  }
  if (name === "flows") {
    const flowBefore = await loadFlowDetail(c.env.DB, id);
    const flowCampaign = (flowBefore?.campaign_id as string | null) ?? null;
    const referencedBy = await listFlowCampaigns(c.env.DB, id);
    if (referencedBy.length > 0)
      return {
        ok: false,
        response: c.json(
          {
            ok: false,
            status: 409,
            error: "Flow is referenced by Campaigns; detach it before archiving",
            referencedBy,
          },
          409,
        ),
      };
    return { ok: true, flowCampaign, flowBefore, domainHostname: null };
  }
  if (name !== "domains") return { ok: true, flowCampaign: null, flowBefore: null, domainHostname: null };
  try {
    const drow = await queryOne<{ hostname: string }>(c.env.DB, "SELECT hostname FROM domains WHERE id=?", [id]);
    return { ok: true, flowCampaign: null, flowBefore: null, domainHostname: drow?.hostname ?? null };
  } catch {
    return { ok: true, flowCampaign: null, flowBefore: null, domainHostname: null };
  }
}

export async function archiveEntityObject(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  opts: { deferInvalidation?: boolean } = {},
): Promise<Response> {
  const def: EntityDef = ENTITIES[name];
  const pre = await readArchivePreconditions(c, name, id);
  if (!pre.ok) return pre.response;
  const { flowCampaign, flowBefore, domainHostname } = pre;
  const sourceRoutes =
    flowBefore && flowCampaign
      ? await prepareSourceCampaignRoutes(c.env.DB, flowBefore, c.req.url, undefined, c.env.TRACKER_ORIGIN, c.env)
      : null;
  if (sourceRoutes && "error" in sourceRoutes)
    return c.json({ ok: false, status: 409, error: sourceRoutes.error }, 409);
  const archiveQuery = buildArchiveQuery(def, name, id);
  const q = sourceRoutes ? sourceRoutes.guard(archiveQuery) : archiveQuery;
  const res = await executeSql(c.env.DB, q.sql, q.params);
  if (res.changes === 0) return handleArchiveZeroChanges(c, name, id, flowCampaign, Boolean(sourceRoutes));
  await publishArchiveInvalidations(c, name, id, flowCampaign, domainHostname, opts.deferInvalidation);
  return c.json({ ok: true, archived: true });
}
