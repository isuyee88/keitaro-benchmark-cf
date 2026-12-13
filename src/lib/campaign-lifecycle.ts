import type { EntityQuery } from "./entities";
import { queryAll, queryOne } from "../infra/db";
import { loadFlowDetail } from "./flow-config";
import { gatherPreparedFlowTargetReferences, validatePreparedFlowTargets } from "./tracking-readiness";
import { independentLandingGuard } from "./independent-activation";
import { prepareFlowDeliveryRuntime, type LandingPublicationEnvironment } from "./runtime-publication";
import { parseFlowFilters } from "../../shared/flow-filters";
import { prepareIndependentOfferTargets, combineIndependentTargetGuards } from "./independent-offer-targets";
import { prepareOfferUrlTargets } from "./offer-url-targets";
import { combineLandingPublicationGuards, type LandingPublicationGuard } from "./landing-publication-guard";
import { flowVisibleForCampaignExprSql, linkedFlowColumns } from "./flow-visibility";
import type { CampaignFlowPatch } from "./campaign-flows";
import { campaignTransferTargetId } from "../../shared/flow-schema";

// Membership is the shared association rule, not `flows.campaign_id`: that column is a derived
// mirror naming one arbitrary link, so enumerating by it made Campaign activation and the Flow-edit
// guard see a different Flow set than the click path. A Campaign whose only route is a shared
// unconditional Default Flow was refused activation ("requires an active default Offer or an
// unconditional active Flow target"), and shared non-default Flows were never validated at all.
// Bind count stays 1 (the campaign id) so both call sites keep their existing parameter lists.
const routing = linkedFlowColumns("f", "cf");
const activeFlows = `SELECT f.id AS id, f.schema_revision AS schema_revision, f.runtime_revision AS runtime_revision,
    ${routing.weight} AS weight, ${routing.isDefault} AS is_default
  FROM flows f
  JOIN campaigns c ON c.id=?
  LEFT JOIN campaign_flows cf ON cf.flow_id=CAST(f.id AS TEXT) AND cf.campaign_id=CAST(c.id AS TEXT)
  WHERE ${flowVisibleForCampaignExprSql("f", "c.id")} AND f.archived_at IS NULL
    AND ${routing.state}='active'
  ORDER BY f.id`;

type RouteCheck = { sql: string; params: unknown[] };
type PreparedRoutes = { checks: RouteCheck[]; guard: (query: EntityQuery) => EntityQuery };

function routeGuards(checks: RouteCheck[], create = false): PreparedRoutes {
  return {
    checks,
    guard(query) {
      const conditions = checks.map((check) => check.sql).join(" AND ");
      return {
        sql: create
          ? query.sql.replace(/ VALUES \((.*)\)$/, ` SELECT $1 WHERE ${conditions}`)
          : `${query.sql} AND ${conditions}`,
        params: [...query.params, ...checks.flatMap((check) => check.params)],
      };
    },
  };
}

/** Group internally generated predicates by shape so shared edits use bounded bindings. */
export function guardSharedCampaignRoutes(query: EntityQuery, checks: RouteCheck[]): EntityQuery {
  const groups = new Map<string, Map<string, unknown[]>>();
  for (const check of checks) {
    const snapshots = groups.get(check.sql) ?? new Map<string, unknown[]>();
    snapshots.set(JSON.stringify(check.params), check.params);
    groups.set(check.sql, snapshots);
  }
  const conditions: string[] = [];
  const params = [...query.params];
  for (const [sql, snapshots] of groups) {
    if (!snapshots.values().next().value?.length) {
      conditions.push(sql);
      continue;
    }
    // These predicates use anonymous placeholders and fixed SQL literals. Snapshot values
    // stay bound as data and are never interpolated in the statement.
    let index = 0;
    const predicate = sql.replace(/\?/g, () => `json_extract(checked_route.value,'$[${index++}]')`);
    conditions.push(`NOT EXISTS (SELECT 1 FROM json_each(?) checked_route WHERE (${predicate}) IS NOT TRUE)`);
    params.push(JSON.stringify([...snapshots.values()]));
  }
  return { sql: query.sql + conditions.map((condition) => ` AND ${condition}`).join(""), params };
}

type RevisionRow = {
  id: number;
  schema_revision: string;
  runtime_revision: string;
  weight: number;
  is_default: number;
};

type ActivationContext = { generation: { generation: number } | null; revisions: RevisionRow[] };

async function loadActivationContext(db: D1Database, campaignId?: string): Promise<ActivationContext> {
  if (!campaignId) return { generation: null, revisions: [] };
  const [generation, revisions] = await Promise.all([
    queryOne<{ generation: number }>(db, "SELECT generation FROM flow_campaign_publications WHERE campaign_id=?", [
      campaignId,
    ]),
    queryAll<RevisionRow>(db, activeFlows, [campaignId]),
  ]);
  return { generation, revisions };
}

type EditSwap = { flowId: string; replacement?: Record<string, unknown> } | undefined;

function collectFlowDetails(
  db: D1Database,
  revisions: RevisionRow[],
  edit: EditSwap,
  campaignId?: string,
): Promise<Array<Record<string, unknown> | null>> {
  const details: Array<Record<string, unknown> | null> = [];
  return (async () => {
    for (const revision of revisions) {
      if (String(revision.id) === edit?.flowId) continue;
      const detail = await loadFlowDetail(db, String(revision.id));
      details.push(detail ? { ...detail, weight: revision.weight, is_default: revision.is_default } : null);
    }
    if (edit?.replacement && edit.replacement.state === "active" && String(edit.replacement.campaign_id) === campaignId)
      details.push(edit.replacement);
    return details;
  })();
}

type OfferGuard = Exclude<Awaited<ReturnType<typeof prepareIndependentOfferTargets>>, { error: string }>;
type CombinedOfferGuard = Exclude<Awaited<ReturnType<typeof combineIndependentTargetGuards>>, { error: string }>;
type OriginalOffers = Exclude<Awaited<ReturnType<typeof prepareOfferUrlTargets>>, { error: string }>;

type FlowValidationResult =
  | {
      ok: true;
      refs: Array<{ type: "offer" | "landing" | "campaign"; id: string }>;
      offerGuards: OfferGuard[];
      independentIds: string[];
      runtimeGuards: LandingPublicationGuard[];
      coversAll: boolean;
    }
  | { ok: false; error: string };

/** 该 Flow 是否无条件覆盖全部流量（default 或无滤独立/强权重），驱动「必须有 fallback 或无条件目标」判定。 */
function coversAllFor(detail: Record<string, unknown>, campaign: Record<string, unknown>): boolean {
  const filters = parseFlowFilters(detail.filters);
  const unconditional = filters.ok && filters.config.rows.length === 0;
  const kind = Number(detail.is_default ?? 0);
  return (
    kind === 1 || (unconditional && (kind === 2 || campaign.flow_rotation !== "weighted" || Number(detail.weight) > 0))
  );
}

async function validateFlowRoutes(
  db: D1Database,
  details: Array<Record<string, unknown> | null>,
  fallback: string,
  requestUrl: string,
  trackerOrigin: string | undefined,
  campaign: Record<string, unknown>,
  environment: LandingPublicationEnvironment,
): Promise<FlowValidationResult> {
  const refs: Array<{ type: "offer" | "landing" | "campaign"; id: string }> = [];
  if (fallback) refs.push({ type: "offer", id: fallback });
  const offerGuards: OfferGuard[] = [];
  const independentIds: string[] = [];
  const runtimeGuards: LandingPublicationGuard[] = [];
  let coversAll = false;
  for (const detail of details) {
    if (!detail) return { ok: false, error: "Flow changed; reload Campaign before activating" };
    const issue = await validatePreparedFlowTargets(db, detail, fallback, requestUrl, { trackerOrigin, campaign });
    if (issue)
      return { ok: false, error: `Flow ${issue.flowId} ${issue.targetType} ${issue.targetId}: ${issue.reason}` };
    refs.push(...gatherPreparedFlowTargetReferences(detail, fallback, requestUrl));
    if (detail.landing_offer_mode === "independent") {
      const offerGuard = await prepareIndependentOfferTargets(db, detail, requestUrl, { trackerOrigin, campaign });
      if ("error" in offerGuard) return { ok: false, error: offerGuard.error };
      offerGuards.push(offerGuard);
      independentIds.push(
        ...(detail.landing_pool as Array<Record<string, unknown>>)
          .filter((row) => Number(row.weight) > 0)
          .map((row) => String(row.landing_id)),
      );
    }
    if (!detail.direct_url && !detail.action_type)
      runtimeGuards.push(
        await prepareFlowDeliveryRuntime(db, detail, {
          fallbackOfferId: fallback,
          requestUrl,
          trackerOrigin,
          campaign,
          LANDING_DELIVERY_PUBLISHER: environment.LANDING_DELIVERY_PUBLISHER,
        }),
      );
    coversAll = coversAll || coversAllFor(detail, campaign);
  }
  return { ok: true, refs, offerGuards, independentIds, runtimeGuards, coversAll };
}

/** 报错点名引用来源 + 可执行修复提示（默认 Offer vs flow Offer）。 */
function referenceOrigin(ref: { type: string; id: string }, fallback: string): { origin: string; hint: string } {
  const isDefaultOffer = ref.type === "offer" && String(ref.id) === String(fallback);
  return {
    origin: isDefaultOffer ? `Campaign default Offer ${ref.id}` : `${ref.type} ${ref.id}`,
    hint: isDefaultOffer
      ? " — set this Campaign's default Offer to an active Offer, or publish a Flow whose active Offer covers all traffic."
      : " — set this item to active (and not archived), or remove it from the Campaign/Flow.",
  };
}

/** 校验 manifest 中每个引用均在库中 active 且未归档。 */
async function activeReferenceError(
  db: D1Database,
  manifest: Array<{ type: "offer" | "landing" | "campaign"; id: string }>,
  fallback: string,
): Promise<string | null> {
  for (const ref of manifest) {
    const table = ref.type === "offer" ? "offers" : ref.type === "landing" ? "landings" : "campaigns";
    const state = ref.type === "offer" ? "status" : "state";
    if (
      !(await queryOne(db, `SELECT id FROM ${table} WHERE id=? AND ${state}='active' AND archived_at IS NULL`, [
        ref.id,
      ]))
    ) {
      const { origin, hint } = referenceOrigin(ref, fallback);
      return `${origin} target is missing, inactive or archived${hint}`;
    }
  }
  return null;
}

function buildActivationChecks(
  manifest: Array<{ type: "offer" | "landing" | "campaign"; id: string }>,
  deliveryGuard: LandingPublicationGuard,
  offerGuard: CombinedOfferGuard,
  originalOffers: OriginalOffers,
  campaignId: string | undefined,
  generation: { generation: number } | null,
  revisions: RevisionRow[],
): RouteCheck[] {
  const dependencyGuard = `NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE
    (json_extract(ref.value,'$.type')='offer' AND NOT EXISTS (SELECT 1 FROM offers WHERE id=json_extract(ref.value,'$.id') AND status='active' AND archived_at IS NULL)) OR
    (json_extract(ref.value,'$.type')='landing' AND NOT EXISTS (SELECT 1 FROM landings WHERE id=json_extract(ref.value,'$.id') AND state='active' AND archived_at IS NULL)) OR
    (json_extract(ref.value,'$.type')='campaign' AND NOT EXISTS (SELECT 1 FROM campaigns WHERE id=json_extract(ref.value,'$.id') AND state='active' AND archived_at IS NULL)))`;
  const checks: RouteCheck[] = [
    { sql: dependencyGuard, params: [JSON.stringify(manifest)] },
    deliveryGuard,
    offerGuard,
    originalOffers,
  ];
  if (campaignId) {
    checks.push({
      sql: "(SELECT generation FROM flow_campaign_publications WHERE campaign_id=?) IS ?",
      params: [campaignId, generation?.generation ?? null],
    });
    // Generation also covers child-row writes, moves, inserts and deletes during validation.
    checks.push({
      sql: `(SELECT json_group_array(json_array(id,schema_revision,runtime_revision)) FROM (${activeFlows}))=?`,
      params: [campaignId, JSON.stringify(revisions.map((row) => [row.id, row.schema_revision, row.runtime_revision]))],
    });
  }
  return checks;
}

/** Validate the prepared routing and bind its exact dependencies to the eventual write. */
export async function prepareCampaignActivation(
  db: D1Database,
  next: Record<string, unknown>,
  requestUrl: string,
  campaignId?: string,
  edit?: { flowId: string; replacement?: Record<string, unknown> },
  trackerOrigin?: string,
  environment: LandingPublicationEnvironment = {},
): Promise<{ error: string } | PreparedRoutes> {
  const { generation, revisions } = await loadActivationContext(db, campaignId);
  const details = await collectFlowDetails(db, revisions, edit, campaignId);
  const fallback = String(next.default_offer_id || "");
  const flowValidation = await validateFlowRoutes(db, details, fallback, requestUrl, trackerOrigin, next, environment);
  if (!flowValidation.ok) return flowValidation;
  if (!flowValidation.coversAll && !fallback)
    return { error: "Campaign requires an active default Offer or an unconditional active Flow target" };
  const manifest = [...new Map(flowValidation.refs.map((ref) => [`${ref.type}:${ref.id}`, ref])).values()];
  const contentGuard = await independentLandingGuard(db, flowValidation.independentIds);
  if ("error" in contentGuard) return { error: contentGuard.error };
  const deliveryGuard = combineLandingPublicationGuards([...flowValidation.runtimeGuards, contentGuard]);
  const referenceError = await activeReferenceError(db, manifest, fallback);
  if (referenceError) return { error: referenceError };
  const offerGuard = combineIndependentTargetGuards(flowValidation.offerGuards);
  const originalOffers = await prepareOfferUrlTargets(
    db,
    manifest.filter((ref) => ref.type === "offer").map((ref) => ref.id),
  );
  if ("error" in originalOffers) return { error: `Offer ${originalOffers.offerId}: ${originalOffers.error}` };
  return routeGuards(
    buildActivationChecks(manifest, deliveryGuard, offerGuard, originalOffers, campaignId, generation, revisions),
    !campaignId,
  );
}

/**
 * A Flow edit cannot leave its active source Campaign without any complete route.
 *
 * `scopeCampaignId` is the Campaign whose routes get re-validated. It is **not** the same thing as
 * the Flow row's `campaign_id`: that column is the derived mirror naming one arbitrary association,
 * while a shared Flow is edited once and validated against every Campaign that keeps it. Callers
 * must pass the scope separately rather than rewriting `before.campaign_id`, because `guardFlow`
 * binds the Flow row's own columns for the row-level CAS — rewriting the mirror there made the
 * `preserved.campaign_id IS ?` predicate unsatisfiable for every Campaign except the mirror owner,
 * so any routing edit on a Flow attached to two or more Campaigns was refused with 409.
 */
export async function prepareSourceCampaignRoutes(
  db: D1Database,
  before: Record<string, unknown>,
  requestUrl: string,
  replacement?: Record<string, unknown>,
  trackerOrigin?: string,
  environment: LandingPublicationEnvironment = {},
  scopeCampaignId?: string,
): Promise<{ error: string; campaignId: string } | PreparedRoutes> {
  const campaignId = scopeCampaignId || String(before.campaign_id || "");
  const guardFlow: RouteCheck = {
    sql: `EXISTS (SELECT 1 FROM flows preserved WHERE preserved.id=? AND preserved.state IS ? AND preserved.campaign_id IS ? AND preserved.schema_revision IS ? AND preserved.runtime_revision IS ? AND preserved.archived_at IS NULL)`,
    params: [before.id, before.state, before.campaign_id, before.schema_revision, before.runtime_revision],
  };
  if (!campaignId || before.state !== "active") return routeGuards([guardFlow]);
  const campaign = await queryOne<Record<string, unknown>>(
    db,
    "SELECT * FROM campaigns WHERE id=? AND archived_at IS NULL",
    [campaignId],
  );
  if (!campaign) return routeGuards([guardFlow]);
  const remaining =
    campaign.state === "active"
      ? await prepareCampaignActivation(
          db,
          campaign,
          requestUrl,
          campaignId,
          {
            flowId: String(before.id),
            replacement,
          },
          trackerOrigin,
          environment,
        )
      : { checks: [] };
  if ("error" in remaining)
    return {
      campaignId,
      error: `Campaign ${campaignId} must retain an executable route; configure an active fallback Offer or deactivate the Campaign first. ${remaining.error}`,
    };
  return routeGuards([
    guardFlow,
    ...remaining.checks,
    {
      sql: "EXISTS (SELECT 1 FROM campaigns WHERE id=? AND state IS ? AND default_offer_id IS ? AND flow_rotation IS ? AND bind_visitors IS ? AND domain_id IS ? AND archived_at IS NULL)",
      params: [
        campaignId,
        campaign.state,
        campaign.default_offer_id,
        campaign.flow_rotation,
        campaign.bind_visitors,
        campaign.domain_id,
      ],
    },
  ]);
}

/** Validate the effective per-Campaign route and bind that snapshot to an association write. */
export async function prepareCampaignFlowAssociation(
  db: D1Database,
  flowId: string,
  campaignId: string,
  requestUrl: string,
  patch: CampaignFlowPatch | undefined,
  trackerOrigin?: string,
  environment: LandingPublicationEnvironment = {},
): Promise<{ ok: false; status: 404 | 409; error: string } | { ok: true; guard: (query: EntityQuery) => EntityQuery }> {
  const before = await loadFlowDetail(db, flowId);
  if (!before) return { ok: false, status: 404, error: "Flow is not attached to this Campaign" };
  const association = await queryOne<CampaignFlowPatch & { generation: number | null }>(
    db,
    `SELECT
    COALESCE(cf.weight,f.weight) AS weight, COALESCE(cf.position,f.position) AS position,
    COALESCE(cf.is_default,f.is_default) AS is_default, COALESCE(cf.state,f.state) AS state,
    COALESCE(cf.collect_clicks,f.collect_clicks) AS collect_clicks,
    (SELECT generation FROM flow_campaign_publications WHERE campaign_id=?) AS generation
    FROM flows f JOIN campaigns c ON c.id=? AND c.archived_at IS NULL
    LEFT JOIN campaign_flows cf ON cf.flow_id=CAST(f.id AS TEXT) AND cf.campaign_id=CAST(c.id AS TEXT)
    WHERE f.id=? AND f.archived_at IS NULL AND ${flowVisibleForCampaignExprSql("f", "c.id")}`,
    [campaignId, campaignId, flowId],
  );
  if (!association) return { ok: false, status: 404, error: "Flow is not attached to this Campaign" };
  const next: Record<string, unknown> | undefined = patch
    ? {
        ...before,
        ...association,
        ...patch,
        campaign_id: campaignId,
        state: before.state === "active" && (patch.state ?? association.state) === "active" ? "active" : "inactive",
      }
    : undefined;
  if (next) {
    if (next.action_type === "send_to_campaign" && campaignTransferTargetId(next.action_payload) === campaignId)
      return { ok: false, status: 409, error: `Campaign ${campaignId} cannot use a self-referencing Transfer Flow` };
  }
  const routes = await prepareSourceCampaignRoutes(
    db,
    before,
    requestUrl,
    next,
    trackerOrigin,
    environment,
    campaignId,
  );
  if ("error" in routes) return { ok: false, status: 409, error: routes.error };
  return {
    ok: true,
    guard(query) {
      const guarded = routes.guard(query);
      return {
        sql: `${guarded.sql} AND (SELECT generation FROM flow_campaign_publications WHERE campaign_id=?) IS ?`,
        params: [...guarded.params, campaignId, association.generation],
      };
    },
  };
}
