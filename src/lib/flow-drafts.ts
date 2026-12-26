import type { Context } from "hono";
import type { Env } from "../types";
import { chunkedInQuery, executeBatch, isUniqueError, prepareStmt, queryOne } from "../infra/db";
import { invalidateConfigForEntity } from "./live-config-cache";
import { isSupportedFlowBotUaPattern, parseFlowBotUaPatterns } from "./flow-bot-ua";
import {
  ENTITIES,
  flowSchema,
  flowRowsSchema,
  flowLandingPoolSchema,
  flowOfferPoolSchema,
  insertEntity,
  updateEntity,
  type EntityQuery,
} from "./entities";
import { loadFlowDetail, syncCampaignFlows } from "./flow-config";
import {
  attachFlows,
  detachFlow,
  listFlowCampaigns,
  flowRoutingAssociationQuery,
  type CampaignFlowPatch,
} from "./campaign-flows";
import { buildFlowAutoName } from "../../shared/entity-naming";
import { parseFlowFilters } from "../../shared/flow-filters";
import { inspectFlowSchema, validFlowDirectUrl } from "../../shared/flow-schema";
import { independentActivationError, independentLandingGuard } from "./independent-activation";
import { validateCampaignTransferTarget } from "./campaign-transfer";
import { gatherPreparedFlowTargetReferences, validatePreparedFlowTargets } from "./tracking-readiness";
import { prepareFlowDeliveryRuntime } from "./runtime-publication";
import { guardSharedCampaignRoutes, prepareSourceCampaignRoutes } from "./campaign-lifecycle";
import { flowCampaignIdsSql } from "./flow-visibility";
import { prepareIndependentOfferTargets } from "./independent-offer-targets";
import { prepareOfferUrlTargets } from "./offer-url-targets";
import { combineLandingPublicationGuards, type LandingPublicationGuard } from "./landing-publication-guard";
import {
  parseFlowCreation,
  flowCreationPayload,
  loadFlowCreationReceipt,
  flowCreationStatements,
  MAX_FLOW_CREATION_PAYLOAD_BYTES,
  type FlowCreationResponse,
  type FlowCreationReceipt,
} from "./flow-creation";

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
/** Fields the B2a editor writes on the Flow row that the association also carries. */
const ROUTING_FIELDS = ["weight", "position", "is_default", "state", "collect_clicks"] as const;
const associationRoutingJson = `json_object(${ROUTING_FIELDS.map((field) => `'${field}',${field}`).join(",")})`;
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
      issues: errors.map((e) => ({
        path: [key, ...e.path].filter((part) => part !== "").join("."),
        message: e.message,
      })),
    },
    400,
  );
}

function creationReplay(c: C, receipt: FlowCreationReceipt, payload: string): Response {
  if (receipt.payload_json !== payload)
    return c.json(
      {
        ok: false,
        status: 409,
        code: "flow_create_request_conflict",
        error: "create_request_id was already used with a different Flow configuration",
      },
      409,
    );
  return c.json(JSON.parse(receipt.response_json) as FlowCreationResponse, 201);
}

function creationNotCommitted(c: C, error: string): Response {
  return c.json({ ok: false, status: 409, code: "flow_create_not_committed", error }, 409);
}

async function validTargets(c: C, key: "landing_pool" | "offer_pool", rows: Row[], requireActive = false) {
  const column = key === "landing_pool" ? "landing_id" : "offer_id";
  const table = key === "landing_pool" ? "landings" : "offers";
  const state = key === "landing_pool" ? "state" : "status";
  const ids = rows.map((r) => String(r[column]));
  if (new Set(ids).size !== ids.length) return false;
  if (!ids.length) return true;
  const found = await chunkedInQuery<{ id: unknown }>(
    c.env.DB,
    (ph) =>
      `SELECT id FROM ${table} WHERE archived_at IS NULL AND ${state} ${requireActive ? "= 'active'" : "<> 'archived'"} AND id IN (${ph})`,
    ids,
  );
  return found.length === ids.length;
}

function extractFlowFilterCountries(rawFilters: unknown): string[] {
  if (!rawFilters) return [];
  const parsed = parseFlowFilters(typeof rawFilters === "string" ? rawFilters : JSON.stringify(rawFilters));
  if (!parsed.ok) return [];
  const out: string[] = [];
  for (const row of parsed.config.rows) {
    if (row.type === "country" && row.mode === "IS" && Array.isArray(row.values)) {
      for (const v of row.values) out.push(String(v));
    }
  }
  return out;
}

async function resolveFlowAutoNameIfBlank(db: D1Database, body: Row): Promise<Row> {
  if (typeof body.name === "string" && body.name.trim().length > 0) return body;
  const rowsList = Array.isArray(body.rows) ? body.rows : Array.isArray(body.schema_rows) ? body.schema_rows : [];
  const offerPool = Array.isArray(body.offer_pool) ? body.offer_pool : [];
  const landingPool = Array.isArray(body.landing_pool) ? body.landing_pool : [];
  const firstOfferId =
    (body.offer_id != null && String(body.offer_id).trim()) ||
    (rowsList[0] && (rowsList[0] as Row).offer_id != null && String((rowsList[0] as Row).offer_id).trim()) ||
    (offerPool[0] && (offerPool[0] as Row).offer_id != null && String((offerPool[0] as Row).offer_id).trim()) ||
    null;
  const firstLandingId =
    (body.landing_id != null && String(body.landing_id).trim()) ||
    (rowsList[0] && (rowsList[0] as Row).landing_id != null && String((rowsList[0] as Row).landing_id).trim()) ||
    (landingPool[0] &&
      (landingPool[0] as Row).landing_id != null &&
      String((landingPool[0] as Row).landing_id).trim()) ||
    null;
  const [offer, landing] = await Promise.all([
    firstOfferId
      ? queryOne<{ name: string; country: string | null }>(
          db,
          "SELECT name, country FROM offers WHERE id = ? AND archived_at IS NULL",
          [firstOfferId],
        )
      : null,
    firstLandingId
      ? queryOne<{ name: string }>(db, "SELECT name FROM landings WHERE id = ? AND archived_at IS NULL", [
          firstLandingId,
        ])
      : null,
  ]);
  const generated = buildFlowAutoName({
    offerName: offer?.name,
    landingName: landing?.name,
    flowCountries: extractFlowFilterCountries(body.filters),
    offerCountries: offer?.country,
    isDefault: Number(body.is_default) === 1,
  });
  return { ...body, name: generated };
}

/** The only writer for Flow parents and all three child collections. */
export async function writeFlow(c: C, body: Row, id?: string): Promise<Response> {
  const effectiveBody = id ? body : await resolveFlowAutoNameIfBlank(c.env.DB, body);
  const envelope = parseFlowCreation(effectiveBody, id !== undefined);
  if (!envelope.success) return issues(c, "", envelope.issues);
  const creation = envelope.creation;
  const before = id ? await loadFlowDetail(c.env.DB, id) : null;
  if (id && !before) return invalid(c, "not found", 404);
  if (!id && owns(effectiveBody, "schema_revision"))
    return invalid(c, "schema_revision is generated for each new Flow");
  if (!id && owns(effectiveBody, "runtime_revision"))
    return invalid(c, "runtime_revision is generated for each new Flow");
  if (before && owns(effectiveBody, "runtime_revision") && effectiveBody.runtime_revision !== before.runtime_revision)
    return invalid(c, "runtime_revision is stale; reload the Flow", 409);
  if (
    before &&
    (before.landing_offer_mode === "independent" ||
      effectiveBody.landing_offer_mode === "independent" ||
      owns(effectiveBody, "schema_revision")) &&
    effectiveBody.schema_revision !== before.schema_revision
  )
    return invalid(c, "schema_revision is missing or stale; reload the Flow", 409);
  const parsed = flowSchema.safeParse({ ...before, ...effectiveBody });
  if (!parsed.success) return issues(c, "", parsed.error.issues);
  const botPatterns = parsed.data.custom_bot_ua_patterns;
  if (
    botPatterns !== before?.custom_bot_ua_patterns &&
    parseFlowBotUaPatterns(botPatterns).some(({ pattern }) => !isSupportedFlowBotUaPattern(pattern))
  ) {
    return issues(c, "custom_bot_ua_patterns", [
      {
        path: [],
        message:
          "Enabled UA rules must use ASCII literals, up to eight alternatives, and optional ^/$ anchors; escape literal regex punctuation.",
      },
    ]);
  }
  const next: Row = { ...parsed.data };
  const poolSchemas = { rows: flowRowsSchema, landing_pool: flowLandingPoolSchema, offer_pool: flowOfferPoolSchema };
  const children: Record<string, Row[]> = {};
  for (const collection of collections) {
    const hasKey = owns(body, collection.key);
    const hasResultAlias = collection.result !== collection.key && owns(body, collection.result);
    const raw = hasKey
      ? body[collection.key]
      : hasResultAlias
        ? body[collection.result]
        : (before?.[collection.result] ?? []);
    const child = poolSchemas[collection.key].safeParse(raw);
    if (!child.success) return issues(c, collection.key, child.error.issues);
    children[collection.key] = child.data as Row[];
  }
  const creationPayload = creation ? flowCreationPayload(next, children, creation) : null;
  if (creation) {
    if (new TextEncoder().encode(creationPayload!).length > MAX_FLOW_CREATION_PAYLOAD_BYTES)
      return c.json(
        {
          ok: false,
          status: 400,
          code: "FLOW_CREATE_PAYLOAD_TOO_LARGE",
          max_bytes: MAX_FLOW_CREATION_PAYLOAD_BYTES,
          error: `Flow creation configuration must be at most ${MAX_FLOW_CREATION_PAYLOAD_BYTES} UTF-8 bytes; reduce the configuration or Monitoring alternative URLs`,
        },
        400,
      );
    const receipt = await loadFlowCreationReceipt(c.env.DB, creation.requestId);
    if (receipt) return creationReplay(c, receipt, creationPayload!);
  }
  const targetChanged =
    !before ||
    schemaFields.some((key) => !equal(before[key], next[key])) ||
    collections.some((collection) => !equal(before[collection.result] ?? [], children[collection.key]));
  const activating = before?.state !== "active" && next.state === "active";
  const checkDelivery =
    next.state === "active" &&
    (targetChanged ||
      activating ||
      (Number(before?.weight) === 0 && Number(next.weight) > 0) ||
      (before?.is_default !== next.is_default && Number(next.is_default) > 0));
  if ((targetChanged || activating) && (next.direct_url || next.action_type) && (next.offer_id || next.landing_id))
    return invalid(
      c,
      "Direct URL and Action cannot contain Offer or Landing targets; clear the previous targets or choose Landings & Offers",
    );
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
  const referenceChecks: { pool: "offer_pool" | "landing_pool"; ids: string[]; active: boolean }[] = (
    ["offer_pool", "landing_pool"] as const
  ).map((pool) => ({
    pool,
    ids: children[pool].map((row) => String(row[pool === "offer_pool" ? "offer_id" : "landing_id"])),
    active: false,
  }));
  if (next.landing_offer_mode === "paired") {
    for (const [column, pool] of [
      ["offer_id", "offer_pool"],
      ["landing_id", "landing_pool"],
    ] as const) {
      // Metadata edits may preserve legacy references so operators can still repair the Flow.
      // Active delivery requires active targets; inactive drafts may retain paused objects.
      const references = [
        ...(!before || activating || !equal(before[column], next[column]) ? [next[column]] : []),
        ...(!before || activating || !equal(before.schema_rows ?? [], children.rows)
          ? children.rows.map((row) => row[column])
          : []),
      ].filter((value) => value !== null && value !== undefined && value !== "");
      const targets = [...new Set(references.map(String))].map((value) => ({ [column]: value }));
      if (!(await validTargets(c, pool, targets, next.state === "active")))
        return invalid(
          c,
          `${column} targets must exist, not be archived${next.state === "active" ? " and be active" : ""}`,
        );
      referenceChecks.push({ pool, ids: targets.map((row) => row[column]), active: next.state === "active" });
    }
  }
  let fallbackOfferId = "";
  let usesCampaignFallback = false;
  if (checkDelivery) {
    if (next.campaign_id) {
      const campaign = await queryOne<{ default_offer_id: string | null }>(
        c.env.DB,
        "SELECT default_offer_id FROM campaigns WHERE id=? AND archived_at IS NULL",
        [next.campaign_id],
      );
      fallbackOfferId = campaign?.default_offer_id ?? "";
    }
    const prepared = {
      ...next,
      id: id ?? "new",
      schema_rows: children.rows,
      landing_pool: children.landing_pool,
      offer_pool: children.offer_pool,
    };
    const problem = await validatePreparedFlowTargets(c.env.DB, prepared, fallbackOfferId, c.req.url, {
      trackerOrigin: c.env.TRACKER_ORIGIN,
    });
    if (problem)
      return invalid(
        c,
        `${problem.targetType} ${problem.targetId || "target"}: ${problem.reason}; choose a runnable target or save this Flow as inactive`,
      );
    if (!next.direct_url && !next.action_type) {
      if (next.landing_offer_mode === "independent") {
        for (const pool of ["offer_pool", "landing_pool"] as const)
          referenceChecks.push({
            pool,
            ids: children[pool]
              .filter((row) => Number(row.weight) > 0)
              .map((row) => String(row[pool === "offer_pool" ? "offer_id" : "landing_id"])),
            active: true,
          });
      } else {
        const positive = children.rows.filter((row) => Number(row.weight) > 0);
        const rows = positive.length ? positive : [{}];
        usesCampaignFallback = rows.some((row) => !row.offer_id && !next.offer_id);
        referenceChecks.push({
          pool: "offer_pool",
          ids: rows.map((row) => String(row.offer_id || next.offer_id || fallbackOfferId)),
          active: true,
        });
        referenceChecks.push({
          pool: "landing_pool",
          ids: rows.map((row) => String(row.landing_id || next.landing_id || "")).filter(Boolean),
          active: true,
        });
      }
    }
  }
  if (next.landing_offer_mode === "independent" && next.state === "active") {
    const error = await independentActivationError(c.env.DB, children.landing_pool, children.offer_pool);
    if (error) return invalid(c, error);
  }
  const changed = targetChanged;
  const revision = changed ? crypto.randomUUID() : String(before!.schema_revision);
  const runtimeRevision = crypto.randomUUID();
  const data = { ...next, schema_revision: revision, runtime_revision: runtimeRevision };
  const sourceChanged =
    before &&
    (targetChanged ||
      before.campaign_id !== next.campaign_id ||
      before.state !== next.state ||
      before.filters !== next.filters ||
      before.weight !== next.weight ||
      before.is_default !== next.is_default);
  const linkedCampaigns = id ? await listFlowCampaigns(c.env.DB, id) : [];
  if (next.action_type === "send_to_campaign" && linkedCampaigns.includes(String(next.action_payload).trim()))
    return invalid(
      c,
      "A Campaign using this Flow would have a self-referencing Transfer; detach it or choose a different target",
      409,
    );
  // Source-route guards protect Campaigns that are losing/changing a route. A Fleet-style
  // legacy move only needs the old Campaign; the new one gains the Flow after this save.
  const campaignScope = [
    ...new Set([...linkedCampaigns, ...(before?.campaign_id ? [String(before.campaign_id)] : [])]),
  ];
  const sourceGuards: EntityQuery[] = [];
  let sourceRoutesError: string | null = null;
  if (sourceChanged) {
    for (const campaignId of campaignScope) {
      // A legacy move must show the old Campaign the Flow is leaving; a shared flow edit keeps
      // the same Campaign on both sides.
      const replacementCampaignId =
        campaignId === String(before?.campaign_id ?? "") ? (next.campaign_id ?? null) : campaignId;
      const snapshot = await queryOne<{ routing: string | null; generation: number | null }>(
        c.env.DB,
        `SELECT
        (SELECT ${associationRoutingJson} FROM campaign_flows WHERE flow_id=? AND campaign_id=?) AS routing,
        (SELECT generation FROM flow_campaign_publications WHERE campaign_id=?) AS generation`,
        [id, campaignId, campaignId],
      );
      const association = snapshot?.routing ? (JSON.parse(snapshot.routing) as Record<string, unknown>) : null;
      sourceGuards.push({
        sql: `(SELECT ${associationRoutingJson} FROM campaign_flows WHERE flow_id=flows.id AND campaign_id=?) IS ?
          AND (SELECT generation FROM flow_campaign_publications WHERE campaign_id=?) IS ?`,
        params: [campaignId, snapshot?.routing ?? null, campaignId, snapshot?.generation ?? null],
      });
      // Project exactly the same field-wise propagation as mirrorFlowRoutingToAssociation.
      // A Campaign override survives even when another inherited field changes in this save.
      const effective: Record<string, unknown> = { ...data };
      if (association) {
        for (const field of ROUTING_FIELDS)
          if (!equal(association[field], before![field])) effective[field] = association[field];
        if (
          Number(effective.is_default) !== 0 &&
          (await queryOne(
            c.env.DB,
            "SELECT 1 FROM campaign_flows WHERE campaign_id=? AND flow_id<>? AND is_default=?",
            [campaignId, id, effective.is_default],
          ))
        )
          effective.is_default = association.is_default;
        effective.state = next.state === "active" && effective.state === "active" ? "active" : "inactive";
      }
      // `before` stays verbatim: the guard's row-level CAS is keyed on the Flow row's own mirror
      // value, while the Campaign being validated is passed separately. Overwriting the mirror
      // here made every non-mirror Campaign unsatisfiable and refused shared-Flow edits with 409.
      const routes = await prepareSourceCampaignRoutes(
        c.env.DB,
        before!,
        c.req.url,
        {
          ...effective,
          id,
          campaign_id: replacementCampaignId,
          schema_rows: children.rows,
          landing_pool: children.landing_pool,
          offer_pool: children.offer_pool,
        },
        c.env.TRACKER_ORIGIN,
        c.env,
        campaignId,
      );
      if ("error" in routes) {
        sourceRoutesError = routes.error;
        break;
      }
      sourceGuards.push(...routes.checks);
    }
  }
  if (sourceRoutesError) return invalid(c, sourceRoutesError, 409);
  const independentActive = next.landing_offer_mode === "independent" && next.state === "active";
  // Runtime preparation needs a Campaign context (domain/default-Offer) to build the immutable
  // version. Preparing only `next.campaign_id` — the derived mirror naming one arbitrary
  // association — scoped that context to a single Campaign: a shared Flow was saved without any
  // other Campaign's domain being consulted, so a Landing serving Campaign 2 could Redirect
  // straight back into Campaign 2's own domain and pass. The KV snapshot path does mint a
  // per-Campaign payload on its own, so the missing version was not the gap; the missing check was.
  // Creating a Flow has no association yet, so a new one is prepared for its own Campaign only.
  const deliveryCampaigns = id
    ? [...new Set([...linkedCampaigns, ...(next.campaign_id ? [String(next.campaign_id)] : [])])]
    : next.campaign_id
      ? [String(next.campaign_id)]
      : [];
  const deliveryActive = next.state === "active" && !next.direct_url && !next.action_type;
  // A prepared immutable payload needs its final public Flow ID before activation.
  // The explicit INSERT remains protected by the primary key under concurrent creates.
  const candidate =
    !id && deliveryActive && deliveryCampaigns.length
      ? await queryOne<{ id: number }>(
          c.env.DB,
          "SELECT MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name='flows'),0),COALESCE((SELECT MAX(id) FROM flows),0))+1 AS id",
        )
      : null;
  const preparedId = id ?? (candidate ? String(candidate.id) : undefined);
  const q = id ? updateEntity(ENTITIES.flows, id, data) : insertEntity(ENTITIES.flows, preparedId, data);
  const guards: string[] = [];
  const guardParams: unknown[] = [];
  if (id) {
    guards.push(`${flowCampaignIdsSql()} = ?`);
    guardParams.push(JSON.stringify(before!.campaign_ids));
  }
  const deliveryGuards: LandingPublicationGuard[] = [];
  if (checkDelivery && next.landing_offer_mode === "paired" && !next.direct_url && !next.action_type) {
    const references = gatherPreparedFlowTargetReferences(
      { ...next, schema_rows: children.rows },
      fallbackOfferId,
      c.req.url,
    );
    const originalOffers = await prepareOfferUrlTargets(
      c.env.DB,
      references.filter((ref) => ref.type === "offer").map((ref) => ref.id),
    );
    if ("error" in originalOffers) return invalid(c, `Offer ${originalOffers.offerId}: ${originalOffers.error}`);
    guards.push(originalOffers.sql);
    guardParams.push(...originalOffers.params);
  }
  if (independentActive) {
    const targetGuard = await prepareIndependentOfferTargets(
      c.env.DB,
      { ...data, offer_pool: children.offer_pool },
      c.req.url,
      { trackerOrigin: c.env.TRACKER_ORIGIN },
    );
    if ("error" in targetGuard) return invalid(c, targetGuard.error);
    guards.push(targetGuard.sql);
    guardParams.push(...targetGuard.params);
  }
  if (deliveryActive) {
    for (const campaignId of deliveryCampaigns) {
      const campaign = await queryOne<Record<string, unknown>>(
        c.env.DB,
        "SELECT * FROM campaigns WHERE id=? AND archived_at IS NULL",
        [campaignId],
      );
      // An archived Campaign holds no live route; its stale association no longer needs a payload.
      if (!campaign) continue;
      let runtimeGuard: LandingPublicationGuard;
      try {
        runtimeGuard = await prepareFlowDeliveryRuntime(
          c.env.DB,
          {
            ...data,
            id: preparedId,
            campaign_id: campaignId,
            schema_rows: children.rows,
            landing_pool: children.landing_pool,
            offer_pool: children.offer_pool,
          },
          {
            requestUrl: c.req.url,
            trackerOrigin: c.env.TRACKER_ORIGIN,
            campaign,
            LANDING_DELIVERY_PUBLISHER: c.env.LANDING_DELIVERY_PUBLISHER,
          },
        );
      } catch (error) {
        // The anti-loop boundary is a caller mistake, not a fault: name the Campaign whose domain
        // the Redirect points back into, exactly as the domain and Landing editors already do.
        if (/Landing Redirect URL/.test(String(error)))
          return invalid(c, `Campaign ${campaignId}: this Landing Redirect points back into its own domain`, 409);
        throw error;
      }
      deliveryGuards.push(runtimeGuard);
    }
  }
  if (next.landing_offer_mode === "independent" && next.state === "active") {
    const contentGuard = await independentLandingGuard(
      c.env.DB,
      children.landing_pool.filter((row) => Number(row.weight ?? 100) > 0).map((row) => String(row.landing_id)),
    );
    if ("error" in contentGuard) return invalid(c, contentGuard.error);
    deliveryGuards.push(contentGuard);
  }
  const deliveryGuard = combineLandingPublicationGuards(deliveryGuards);
  guards.push(deliveryGuard.sql);
  guardParams.push(...deliveryGuard.params);
  for (const reference of referenceChecks) {
    if (!reference.ids.length) continue;
    const table = reference.pool === "offer_pool" ? "offers" : "landings";
    const state = reference.pool === "offer_pool" ? "status" : "state";
    guards.push(
      `NOT EXISTS (SELECT 1 FROM json_each(?) AS ref WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE id=ref.value AND archived_at IS NULL AND ${state} ${reference.active ? "='active'" : "<>'archived'"}))`,
    );
    guardParams.push(JSON.stringify([...new Set(reference.ids)]));
  }
  if (usesCampaignFallback) {
    guards.push("EXISTS (SELECT 1 FROM campaigns WHERE id=? AND archived_at IS NULL AND default_offer_id IS ?)");
    guardParams.push(next.campaign_id, fallbackOfferId);
  }
  if (next.action_type === "send_to_campaign") {
    guards.push("EXISTS (SELECT 1 FROM campaigns WHERE id=? AND id<>? AND state='active' AND archived_at IS NULL)");
    guardParams.push(String(next.action_payload).trim(), String(next.campaign_id ?? ""));
  }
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
  const unguardedParentSql = id
    ? q.sql + " AND schema_revision = ? AND runtime_revision = ?" + guards.map((g) => ` AND ${g}`).join("")
    : guards.length
      ? q.sql.replace(/ VALUES \((.*)\)$/, ` SELECT $1 WHERE ${guards.join(" AND ")}`)
      : q.sql;
  const parentParams = id
    ? [...q.params, before!.schema_revision, before!.runtime_revision, ...guardParams]
    : [...q.params, ...guardParams];
  const parentQuery = guardSharedCampaignRoutes({ sql: unguardedParentSql, params: parentParams }, sourceGuards);
  const statements = [prepareStmt(c.env.DB, parentQuery.sql, parentQuery.params)];
  if (id && before) {
    const propagation = flowRoutingAssociationQuery(
      id,
      before as Partial<CampaignFlowPatch>,
      data,
      ROUTING_FIELDS.filter((field) => !equal(before[field], next[field])),
    );
    if (propagation) statements.push(prepareStmt(c.env.DB, propagation.sql, propagation.params));
  }
  for (const collection of collections) {
    if (before && equal(before[collection.result] ?? [], children[collection.key])) continue;
    // New revision is unique to this successful schema CAS. A loser can never alter children.
    const parent = id
      ? "id = ? AND schema_revision = ? AND archived_at IS NULL"
      : "id = (SELECT MAX(id) FROM flows) AND schema_revision = ?";
    const guardParams = id ? [id, revision] : [revision];
    if (id)
      statements.push(
        prepareStmt(
          c.env.DB,
          `DELETE FROM ${collection.table} WHERE flow_id = ? AND EXISTS (SELECT 1 FROM flows WHERE ${parent})`,
          [id, ...guardParams],
        ),
      );
    for (const row of children[collection.key])
      statements.push(
        prepareStmt(
          c.env.DB,
          `INSERT INTO ${collection.table} (flow_id, ${collection.columns.join(", ")}) SELECT id, ${collection.columns.map(() => "?").join(", ")} FROM flows WHERE ${parent}`,
          [...collection.columns.map((col) => row[col] ?? null), ...guardParams],
        ),
      );
  }
  if (creation) statements.push(...flowCreationStatements(c.env.DB, creation, creationPayload!, revision));
  let results: D1Result<Row>[];
  try {
    results = await executeBatch<Row>(c.env.DB, statements);
  } catch (error) {
    if (creation) {
      // A competing transaction may have committed this request while ours was waiting.
      const receipt = await loadFlowCreationReceipt(c.env.DB, creation.requestId);
      if (receipt) return creationReplay(c, receipt, creationPayload!);
      if (isUniqueError(error))
        return creationNotCommitted(c, "Flow creation conflicted with another insert; refresh targets and retry");
    }
    if (/invalid independent pool target/.test(String(error))) return invalid(c, "pool target changed during save");
    if (isUniqueError(error)) return invalid(c, "unique constraint violated", 409);
    throw error;
  }
  if (!id && Number(results[0].meta.changes) === 0) {
    const error = "Flow targets changed during save; refresh target states and try again, or save as inactive";
    return creation ? creationNotCommitted(c, error) : invalid(c, error, 409);
  }
  if (id && Number(results[0].meta.changes) === 0) {
    if (sourceGuards.length > 0)
      return invalid(
        c,
        `A Campaign using this Flow had its routing change; reload the Campaign, configure a fallback Offer or deactivate it first`,
        409,
      );
    const live = await queryOne<{ id: number; schema_revision: string; runtime_revision: string }>(
      c.env.DB,
      "SELECT id, schema_revision, runtime_revision FROM flows WHERE id = ? AND archived_at IS NULL",
      [id],
    );
    if (live && live.schema_revision === before!.schema_revision && live.runtime_revision === before!.runtime_revision)
      return invalid(
        c,
        "Flow targets or schema children changed during save; reload the Flow and select active targets",
        409,
      );
    return invalid(c, live ? "Flow revision changed during save; reload the Flow" : "not found", live ? 409 : 404);
  }
  const flowId = id ?? String(results[0].meta.last_row_id);
  const created = creation
    ? (JSON.parse(String(results.at(-1)?.results?.[0]?.response_json)) as FlowCreationResponse)
    : null;
  const row = created?.row ?? (await loadFlowDetail(c.env.DB, flowId));
  // Legacy campaign_id keeps working during rollout: moving it moves the legacy association,
  // while the Flow itself becomes independently addressable.
  if (before?.campaign_id && next.campaign_id && String(before.campaign_id) !== String(next.campaign_id))
    await detachFlow(c.env.DB, flowId, String(before.campaign_id));
  if (next.campaign_id) await attachFlows(c.env.DB, flowId, [String(next.campaign_id)]);
  const campaigns = new Set([
    ...linkedCampaigns,
    ...(before?.campaign_id ? [String(before.campaign_id)] : []),
    ...(row?.campaign_id ? [String(row.campaign_id)] : []),
    ...(await listFlowCampaigns(c.env.DB, flowId)),
  ]);
  for (const campaign of campaigns)
    if (campaign)
      try {
        await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, campaign, c.env);
      } catch {
        /* Preserve the previous complete snapshot. */
      }
  // #379 P1：Flow 写库成功后 bump 全局配置版本（best-effort，失败 TTL 兜底）。
  await invalidateConfigForEntity(c.env, "flows", String(flowId), "flow_drafts");
  return c.json(created ?? { ok: true, row }, id ? 200 : 201);
}
