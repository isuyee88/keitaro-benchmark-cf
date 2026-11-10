import type { Context } from "hono";
import type { Env } from "../types";
import {
  ENTITIES,
  flowSchema,
  flowRowsSchema,
  flowLandingPoolSchema,
  flowOfferPoolSchema,
  insertEntity,
  updateEntity,
} from "./entities";
import { loadFlowDetail, syncCampaignFlows } from "./flow-config";
import { inspectFlowSchema, validFlowDirectUrl } from "../../shared/flow-schema";
import { independentActivationError } from "./independent-activation";
import { validateCampaignTransferTarget } from "./campaign-transfer";

type C = Context<{ Bindings: Env }>;
type Row = Record<string, unknown>;
const owns = (row: Row, key: string) => Object.prototype.hasOwnProperty.call(row, key);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const schemaFields = [
  "campaign_id",
  "landing_offer_mode",
  "offer_id",
  "landing_id",
  "schema_type",
  "offer_selection",
  "direct_url",
  "action_type",
  "action_payload",
];
const collections = [
  {
    key: "rows",
    result: "schema_rows",
    table: "flow_schema_rows",
    columns: ["landing_id", "offer_id", "weight", "position"],
  },
  {
    key: "landing_pool",
    result: "landing_pool",
    table: "flow_landing_pool",
    columns: ["landing_id", "weight", "position"],
  },
  { key: "offer_pool", result: "offer_pool", table: "flow_offer_pool", columns: ["offer_id", "weight", "position"] },
] as const;

function invalid(c: C, error: string, status: 400 | 404 | 409 = 400) {
  return c.json({ ok: false, status, error }, status);
}
function issues(c: C, key: string, errors: { path: PropertyKey[]; message: string }[]) {
  return c.json(
    {
      ok: false,
      status: 400,
      error: "validation failed",
      issues: errors.map((e) => ({ path: [key, ...e.path].filter(Boolean).join("."), message: e.message })),
    },
    400,
  );
}

async function validTargets(c: C, key: "landing_pool" | "offer_pool", rows: Row[]) {
  const column = key === "landing_pool" ? "landing_id" : "offer_id";
  const table = key === "landing_pool" ? "landings" : "offers";
  const state = key === "landing_pool" ? "state" : "status";
  const ids = rows.map((r) => String(r[column]));
  if (new Set(ids).size !== ids.length) return false;
  if (!ids.length) return true;
  const result = await c.env.DB.prepare(
    `SELECT id FROM ${table} WHERE archived_at IS NULL AND ${state} <> 'archived' AND id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all();
  return result.results?.length === ids.length;
}

/** The only writer for Flow parents and all three child collections. */
export async function writeFlow(c: C, body: Row, id?: string): Promise<Response> {
  const before = id ? await loadFlowDetail(c.env.DB, id) : null;
  if (id && !before) return invalid(c, "not found", 404);
  if (!id && owns(body, "schema_revision")) return invalid(c, "schema_revision is generated for each new Flow");
  if (!id && owns(body, "runtime_revision")) return invalid(c, "runtime_revision is generated for each new Flow");
  if (before && owns(body, "runtime_revision") && body.runtime_revision !== before.runtime_revision)
    return invalid(c, "runtime_revision is stale; reload the Flow", 409);
  if (
    before &&
    (before.landing_offer_mode === "independent" ||
      body.landing_offer_mode === "independent" ||
      owns(body, "schema_revision")) &&
    body.schema_revision !== before.schema_revision
  )
    return invalid(c, "schema_revision is missing or stale; reload the Flow", 409);
  const parsed = flowSchema.safeParse({ ...before, ...body });
  if (!parsed.success) return issues(c, "", parsed.error.issues);
  const next: Row = { ...parsed.data };
  const poolSchemas = { rows: flowRowsSchema, landing_pool: flowLandingPoolSchema, offer_pool: flowOfferPoolSchema };
  const children: Record<string, Row[]> = {};
  for (const collection of collections) {
    const raw = owns(body, collection.key) ? body[collection.key] : (before?.[collection.result] ?? []);
    const child = poolSchemas[collection.key].safeParse(raw);
    if (!child.success) return issues(c, collection.key, child.error.issues);
    children[collection.key] = child.data as Row[];
  }
  if (next.direct_url && !validFlowDirectUrl(String(next.direct_url), c.req.url))
    return invalid(c, "direct_url must be an external HTTPS URL without credentials");
  if (
    inspectFlowSchema({
      directUrl: next.direct_url as string | null,
      actionType: next.action_type as string | null,
      offerId: next.offer_id as string | null,
      landingId: next.landing_id as string | null,
      landingOfferMode: String(next.landing_offer_mode),
      rows: children.rows,
      landingPool: children.landing_pool,
      offerPool: children.offer_pool,
    }).conflicts
  )
    return invalid(c, "paired targets, independent pools, direct_url and action_type are mutually exclusive");
  if (next.landing_offer_mode === "independent" && next.action_payload)
    return invalid(c, "independent pools cannot contain an Action payload");
  if (next.action_type === "send_to_campaign") {
    const target = await validateCampaignTransferTarget(
      c.env.DB,
      next.action_payload,
      next.campaign_id as string | null,
    );
    if (!target.ok) return invalid(c, "Send to Campaign requires a different, active, unarchived Campaign");
  }
  for (const key of ["landing_pool", "offer_pool"] as const)
    if (!(await validTargets(c, key, children[key])))
      return invalid(c, `${key} targets must be distinct, exist and not be archived`);
  if (next.landing_offer_mode === "independent" && next.state === "active") {
    if (!next.campaign_id) return invalid(c, "active independent Flows require a Campaign");
    const error = await independentActivationError(c.env.DB, children.landing_pool, children.offer_pool);
    if (error) return invalid(c, error);
  }
  const changed =
    !before ||
    schemaFields.some((k) => !equal(before[k], next[k])) ||
    collections.some((x) => !equal(before[x.result] ?? [], children[x.key]));
  const revision = changed ? crypto.randomUUID() : String(before!.schema_revision);
  const runtimeRevision = crypto.randomUUID();
  const data = { ...next, schema_revision: revision, runtime_revision: runtimeRevision };
  const q = id ? updateEntity(ENTITIES.flows, id, data) : insertEntity(ENTITIES.flows, undefined, data);
  const guards: string[] = [];
  if (id) {
    if (
      (next.direct_url || next.action_type || next.landing_offer_mode === "independent") &&
      equal(before!.schema_rows ?? [], children.rows)
    )
      guards.push("NOT EXISTS (SELECT 1 FROM flow_schema_rows WHERE flow_id = flows.id)");
    if (next.landing_offer_mode !== "independent")
      for (const collection of collections.slice(1))
        if (equal(before![collection.result] ?? [], children[collection.key]))
          guards.push(`NOT EXISTS (SELECT 1 FROM ${collection.table} WHERE flow_id = flows.id)`);
  }
  const parentSql = id
    ? q.sql + " AND schema_revision = ? AND runtime_revision = ?" + guards.map((g) => ` AND ${g}`).join("")
    : q.sql;
  const parentParams = id ? [...q.params, before!.schema_revision, before!.runtime_revision] : q.params;
  const statements = [c.env.DB.prepare(parentSql).bind(...parentParams)];
  for (const collection of collections) {
    if (before && equal(before[collection.result] ?? [], children[collection.key])) continue;
    // New revision is unique to this successful schema CAS. A loser can never alter children.
    const parent = id
      ? "id = ? AND schema_revision = ? AND archived_at IS NULL"
      : "id = (SELECT MAX(id) FROM flows) AND schema_revision = ?";
    const guardParams = id ? [id, revision] : [revision];
    if (id)
      statements.push(
        c.env.DB.prepare(
          `DELETE FROM ${collection.table} WHERE flow_id = ? AND EXISTS (SELECT 1 FROM flows WHERE ${parent})`,
        ).bind(id, ...guardParams),
      );
    for (const row of children[collection.key])
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO ${collection.table} (flow_id, ${collection.columns.join(", ")}) SELECT id, ${collection.columns.map(() => "?").join(", ")} FROM flows WHERE ${parent}`,
        ).bind(...collection.columns.map((col) => row[col] ?? null), ...guardParams),
      );
  }
  let results: D1Result[];
  try {
    results = await c.env.DB.batch(statements);
  } catch (error) {
    if (/invalid independent pool target/.test(String(error))) return invalid(c, "pool target changed during save");
    if (/unique constraint/i.test(String(error))) return invalid(c, "unique constraint violated", 409);
    throw error;
  }
  if (id && Number(results[0].meta.changes) === 0) {
    const live = await c.env.DB.prepare(
      "SELECT id, schema_revision, runtime_revision FROM flows WHERE id = ? AND archived_at IS NULL",
    )
      .bind(id)
      .first<{ id: number; schema_revision: string; runtime_revision: string }>();
    if (live && live.schema_revision === before!.schema_revision && live.runtime_revision === before!.runtime_revision)
      return invalid(c, "schema children changed during save; reload the Flow");
    return invalid(c, live ? "Flow revision changed during save; reload the Flow" : "not found", live ? 409 : 404);
  }
  const flowId = id ?? String(results[0].meta.last_row_id);
  const row = await loadFlowDetail(c.env.DB, flowId);
  const campaigns = new Set([before?.campaign_id, row?.campaign_id]);
  for (const campaign of campaigns)
    if (campaign)
      try {
        await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(campaign));
      } catch {
        /* Preserve the previous complete snapshot. */
      }
  return c.json({ ok: true, row }, id ? 200 : 201);
}
