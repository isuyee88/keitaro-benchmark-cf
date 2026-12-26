/**
 * @module routes/admin/shared
 * @description Shared constants, request body parsers, validation helpers, and cache-sync utilities for admin entity routes.
 */
import type { Context } from "hono";
import type { Env } from "../../types";
import { queryAll, queryOne } from "../../infra/db";
import { buildCampaignAutoName, buildOfferAutoName } from "../../../shared/entity-naming";
import { invalidateKvKey } from "../../infra/cache";
import type { EntityName } from "../../lib/entities";
import { syncNetworkOffers, syncOfferConfig } from "../../lib/offer-config";
import { syncCampaignConfig } from "../../lib/campaign-config";
import { syncCampaignFlows, syncLandingFlowVersions } from "../../lib/flow-config";
import { syncLandingConfig } from "../../lib/landing-config";
import { syncSourceConfig } from "../../lib/source-config";
import { liveTargetReferences } from "../../lib/target-lifecycle";
import { syncLandingOfferRefs } from "../../lib/campaign-offer-pool";
import {
  compiledLandingKey,
  extractLandingReferencedOfferIds,
  invalidateCompiledLandingsForOffer,
} from "../../lib/landing-offer-inline";
import { assembleBuiltInModularLandingHtml } from "../../lib/landing-template-assembler";

/**
 * When a `local` Landing carries `modular_content_json` without explicit `html`,
 * compiles the built-in modular HTML with `{offer}` CTA placeholders so live delivery
 * never silently degrades into a direct-offer redirect.
 */
export async function maybeCompileModularLandingHtml(name: EntityName, data: Record<string, unknown>): Promise<void> {
  if (name !== "landings" || data.type !== "local" || !data.modular_content_json) return;
  const existingHtml = typeof data.html === "string" ? data.html.trim() : "";
  if (existingHtml.length > 0) return;
  const compiled = await assembleBuiltInModularLandingHtml(data.modular_content_json, "{offer}");
  if (compiled) data.html = compiled;
}

function nonEmptyId(raw: unknown): string | null {
  const s = raw != null ? String(raw).trim() : "";
  return s.length > 0 ? s : null;
}

async function autofillOfferName(db: D1Database, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  const validHttpUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : "";
  const netId = nonEmptyId(body.network_id);
  const net = netId
    ? await queryOne<{ name: string }>(db, "SELECT name FROM networks WHERE id = ? AND archived_at IS NULL", [netId])
    : null;
  if (!net?.name && !validHttpUrl) return body;
  const countries =
    typeof body.country === "string" || Array.isArray(body.country) ? (body.country as string | string[]) : null;
  return {
    ...body,
    name: buildOfferAutoName({
      networkName: net?.name,
      url: validHttpUrl,
      countries,
    }),
  };
}

async function autofillCampaignName(db: D1Database, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const offerId = nonEmptyId(body.default_offer_id);
  const sourceId = nonEmptyId(body.default_source_id);
  const [offer, source] = await Promise.all([
    offerId
      ? queryOne<{ name: string; country: string | null }>(
          db,
          "SELECT name, country FROM offers WHERE id = ? AND archived_at IS NULL",
          [offerId],
        )
      : null,
    sourceId
      ? queryOne<{ name: string }>(db, "SELECT name FROM sources WHERE id = ? AND archived_at IS NULL", [sourceId])
      : null,
  ]);
  return {
    ...body,
    name: buildCampaignAutoName({ offerName: offer?.name, sourceName: source?.name, countries: offer?.country }),
  };
}

/**
 * When `body.name` is omitted or blank on Offer/Campaign creation, derives a structured
 * default name from referenced entities (Network/URL/Offer/Source/GEO) so operators can
 * save directly without manual typing.
 */
export async function maybeAutofillEntityName(
  db: D1Database,
  name: EntityName,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (typeof body.name === "string" && body.name.trim().length > 0) return body;
  if (name === "offers") return autofillOfferName(db, body);
  if (name === "campaigns") return autofillCampaignName(db, body);
  return body;
}

/** Default page size for admin entity list endpoints. */
export const DEFAULT_LIMIT = 100;

/** Maximum allowed page size for admin entity list endpoints. */
export const MAX_LIMIT = 1000;

/** Entity tables that reference `groups.name` via `group_name`. */
export const GROUP_REF_TABLES = ["campaigns", "offers", "landings", "domains", "sources", "networks"] as const;

/** Maximum number of IDs accepted in a single bulk operation. */
export const BULK_MAX_IDS = 500;

/** Chunk size for batched D1 queries/statements in bulk operations. */
export const BULK_BATCH_SIZE = 100;

/** Entity types supporting `POST /bulk-clone`. */
export const BULK_CLONE_ENTITIES: ReadonlySet<EntityName> = new Set(["campaigns", "offers", "landings", "sources"]);

/** Entity types supporting `POST /bulk-delete`. */
export const BULK_DELETE_ENTITIES: ReadonlySet<EntityName> = new Set([
  "campaigns",
  "offers",
  "landings",
  "sources",
  "domains",
]);

/** State/status column and inactive value mapping for `POST /bulk-state`. */
export const BULK_STATE_ENTITIES: Readonly<Partial<Record<EntityName, { column: "state" | "status"; off: string }>>> = {
  campaigns: { column: "state", off: "inactive" },
  offers: { column: "status", off: "paused" },
  landings: { column: "state", off: "paused" },
  sources: { column: "status", off: "paused" },
};

/**
 * Parses a JSON request body as a plain non-array object.
 *
 * @param c - Hono request context.
 * @returns Parsed object record, or `null` if invalid or non-object JSON.
 */
export async function readObject(c: Context<{ Bindings: Env }>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Formats a standardized HTTP 400 validation error response from Zod issues.
 *
 * @param c - Hono request context.
 * @param issues - Array of Zod validation issues.
 * @returns JSON 400 response.
 */
export function validationError(c: Context<{ Bindings: Env }>, issues: { path: PropertyKey[]; message: string }[]) {
  return c.json(
    {
      ok: false,
      status: 400,
      error: "validation failed",
      issues: issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    },
    400,
  );
}

/**
 * Validates and deduplicates `ids` from a bulk endpoint request body.
 *
 * @param body - Parsed JSON request body.
 * @returns Deduplicated ID list or a 400 error descriptor.
 */
export function validateBulkIds(body: unknown): { ids: string[]; error?: { status: number; error: string } } {
  const rawIds = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > BULK_MAX_IDS) {
    return { ids: [], error: { status: 400, error: `ids must be an array of 1..${BULK_MAX_IDS} strings` } };
  }
  if (!rawIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128)) {
    return { ids: [], error: { status: 400, error: "ids must be non-empty strings (max 128 chars)" } };
  }
  return { ids: [...new Set(rawIds as string[])] };
}

/**
 * Publishes updated entity snapshots to KV caches after a D1 write succeeds.
 * Errors are logged and deferred to periodic reconciliation rather than failing the write.
 *
 * @param c - Hono request context.
 * @param name - Entity name.
 * @param row - Serialized entity row.
 */
export async function syncOfferCache(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  row: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!row) return;
  try {
    if (name === "offers") {
      await syncOfferConfig(c.env.DOMAIN_CONFIG_CACHE, row, c.env.DB);
      await invalidateCompiledLandingsForOffer(c.env.LANDING_PAGE_CACHE, c.env.DB, String(row.id));
      await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    } else if (name === "networks") await syncNetworkOffers(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(row.id));
    else if (name === "campaigns") await syncCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "flows")
      await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, row.campaign_id as string | null, c.env);
    else if (name === "landings") {
      await syncLandingFlowVersions(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(row.id), c.env);
      await syncLandingConfig(c.env.DOMAIN_CONFIG_CACHE, row);
      const offerRefs = extractLandingReferencedOfferIds(
        typeof row.html === "string" ? row.html : null,
        typeof row.routing_rules === "string" ? row.routing_rules : null,
      );
      await syncLandingOfferRefs(c.env.DB, String(row.id), offerRefs, "html");
      await invalidateKvKey(c.env.LANDING_PAGE_CACHE, compiledLandingKey(String(row.id)));
      await invalidateKvKey(c.env.LANDING_PAGE_CACHE, `middleware:landing:${String(row.id)}:v1`);
      await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    } else if (name === "sources") await syncSourceConfig(c.env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    console.warn("[runtime] snapshot publication deferred", { entity: name, id: String(row.id) });
  }
}

/**
 * Checks whether an offer or landing is currently referenced by active delivery and returns a 409 response if so.
 *
 * @param c - Hono request context.
 * @param name - Target entity type (`offers` or `landings`).
 * @param id - Target entity ID.
 * @returns HTTP 409 JSON response if referenced, or `null` if safe to disable/archive.
 */
export async function targetLifecycleConflict(c: Context<{ Bindings: Env }>, name: "offers" | "landings", id: string) {
  const query = liveTargetReferences(name, id);
  const references = await queryAll<{ campaignId: string; flowId: string }>(c.env.DB, query.sql, query.params);
  if (!references.length) return null;
  return c.json(
    {
      ok: false,
      status: 409,
      error: `${name === "offers" ? "Offer" : "Landing"} ${id} is used by active delivery. Replace its target or stop the listed Flow/Campaign before disabling or archiving it.`,
      references,
    },
    409,
  );
}
