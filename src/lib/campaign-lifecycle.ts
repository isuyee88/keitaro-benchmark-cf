import type { EntityQuery } from "./entities";
import { loadFlowDetail } from "./flow-config";
import { gatherPreparedFlowTargetReferences, validatePreparedFlowTargets } from "./tracking-readiness";
import { independentLandingGuard } from "./independent-activation";
import { prepareFlowDeliveryRuntime, type LandingPublicationEnvironment } from "./runtime-publication";
import { parseFlowFilters } from "../../shared/flow-filters";
import { prepareIndependentOfferTargets, combineIndependentTargetGuards } from "./independent-offer-targets";
import { prepareOfferUrlTargets } from "./offer-url-targets";
import { combineLandingPublicationGuards, type LandingPublicationGuard } from "./landing-publication-guard";
import { flowCampaignLinkSql } from "./flow-visibility";

// Membership is the shared association rule, not `flows.campaign_id`: that column is a derived
// mirror naming one arbitrary link, so enumerating by it made Campaign activation and the Flow-edit
// guard see a different Flow set than the click path. A Campaign whose only route is a shared
// unconditional Default Flow was refused activation ("requires an active default Offer or an
// unconditional active Flow target"), and shared non-default Flows were never validated at all.
// Bind count stays 1 (the campaign id) so both call sites keep their existing parameter lists.
const activeFlows = `SELECT f.id AS id, f.schema_revision AS schema_revision, f.runtime_revision AS runtime_revision
  FROM flows f
  JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=CAST(f.id AS TEXT)
  WHERE link.campaign_id=? AND f.state='active' AND f.archived_at IS NULL
    AND (link.linked=0 OR link.state='active')
  ORDER BY f.id`;

/** Validate the prepared routing and bind its exact dependencies to the eventual write. */
export async function prepareCampaignActivation(
  db: D1Database,
  next: Record<string, unknown>,
  requestUrl: string,
  campaignId?: string,
  edit?: { flowId: string; replacement?: Record<string, unknown> },
  trackerOrigin?: string,
  environment: LandingPublicationEnvironment = {},
): Promise<{ error: string } | { guard: (query: EntityQuery) => EntityQuery }> {
  const generation = campaignId
    ? await db
        .prepare("SELECT generation FROM flow_campaign_publications WHERE campaign_id=?")
        .bind(campaignId)
        .first<{ generation: number }>()
    : null;
  const revisions = campaignId
    ? (
        await db
          .prepare(activeFlows)
          .bind(campaignId)
          .all<{ id: number; schema_revision: string; runtime_revision: string }>()
      ).results
    : [];
  const refs: Array<{ type: "offer" | "landing" | "campaign"; id: string }> = [];
  const fallback = String(next.default_offer_id || "");
  if (fallback) refs.push({ type: "offer", id: fallback });
  let coversAll = false;
  const independentIds: string[] = [];
  const runtimeGuards: LandingPublicationGuard[] = [];
  const offerGuards: Array<Exclude<Awaited<ReturnType<typeof prepareIndependentOfferTargets>>, { error: string }>> = [];
  const details: Array<Record<string, unknown> | null> = [];
  for (const revision of revisions) {
    if (String(revision.id) === edit?.flowId) continue;
    details.push(await loadFlowDetail(db, String(revision.id)));
  }
  if (edit?.replacement?.state === "active" && String(edit.replacement.campaign_id) === campaignId)
    details.push(edit.replacement);
  for (const detail of details) {
    if (!detail) return { error: "Flow changed; reload Campaign before activating" };
    const issue = await validatePreparedFlowTargets(db, detail, fallback, requestUrl, {
      trackerOrigin,
      campaign: next,
    });
    if (issue) return { error: `Flow ${issue.flowId} ${issue.targetType} ${issue.targetId}: ${issue.reason}` };
    refs.push(...gatherPreparedFlowTargetReferences(detail, fallback, requestUrl));
    if (detail.landing_offer_mode === "independent") {
      const offerGuard = await prepareIndependentOfferTargets(db, detail, requestUrl, {
        trackerOrigin,
        campaign: next,
      });
      if ("error" in offerGuard) return offerGuard;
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
          campaign: next,
          LANDING_DELIVERY_PUBLISHER: environment.LANDING_DELIVERY_PUBLISHER,
        }),
      );
    const filters = parseFlowFilters(detail.filters);
    const unconditional = filters.ok && filters.config.rows.length === 0;
    const kind = Number(detail.is_default ?? 0);
    if (kind === 1 || (unconditional && (kind === 2 || next.flow_rotation !== "weighted" || Number(detail.weight) > 0)))
      coversAll = true;
  }
  if (!coversAll && !fallback)
    return { error: "Campaign requires an active default Offer or an unconditional active Flow target" };
  const manifest = [...new Map(refs.map((ref) => [`${ref.type}:${ref.id}`, ref])).values()];
  const contentGuard = await independentLandingGuard(db, independentIds);
  if ("error" in contentGuard) return { error: contentGuard.error };
  const deliveryGuard = combineLandingPublicationGuards([...runtimeGuards, contentGuard]);
  for (const ref of manifest) {
    const table = ref.type === "offer" ? "offers" : ref.type === "landing" ? "landings" : "campaigns";
    const state = ref.type === "offer" ? "status" : "state";
    if (
      !(await db
        .prepare(`SELECT id FROM ${table} WHERE id=? AND ${state}='active' AND archived_at IS NULL`)
        .bind(ref.id)
        .first())
    )
      return { error: `${ref.type} ${ref.id} target is missing, inactive or archived` };
  }
  const dependencyGuard = `NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE
    (json_extract(ref.value,'$.type')='offer' AND NOT EXISTS (SELECT 1 FROM offers WHERE id=json_extract(ref.value,'$.id') AND status='active' AND archived_at IS NULL)) OR
    (json_extract(ref.value,'$.type')='landing' AND NOT EXISTS (SELECT 1 FROM landings WHERE id=json_extract(ref.value,'$.id') AND state='active' AND archived_at IS NULL)) OR
    (json_extract(ref.value,'$.type')='campaign' AND NOT EXISTS (SELECT 1 FROM campaigns WHERE id=json_extract(ref.value,'$.id') AND state='active' AND archived_at IS NULL)))`;
  const offerGuard = combineIndependentTargetGuards(offerGuards);
  const originalOffers = await prepareOfferUrlTargets(
    db,
    manifest.filter((ref) => ref.type === "offer").map((ref) => ref.id),
  );
  if ("error" in originalOffers) return { error: `Offer ${originalOffers.offerId}: ${originalOffers.error}` };
  return {
    guard(query) {
      const predicates = [dependencyGuard, deliveryGuard.sql, offerGuard.sql, originalOffers.sql];
      const params: unknown[] = [
        JSON.stringify(manifest),
        ...deliveryGuard.params,
        ...offerGuard.params,
        ...originalOffers.params,
      ];
      if (campaignId) {
        predicates.push("(SELECT generation FROM flow_campaign_publications WHERE campaign_id=?) IS ?");
        params.push(campaignId, generation?.generation ?? null);
        // Revisions express the exact checked Flow set; publication generation also
        // covers child-row writes, moves, inserts and deletes during validation.
        predicates.push(
          `(SELECT json_group_array(json_array(id,schema_revision,runtime_revision)) FROM (${activeFlows}))=?`,
        );
        params.push(
          campaignId,
          JSON.stringify(revisions.map((row) => [row.id, row.schema_revision, row.runtime_revision])),
        );
      }
      const sql = campaignId
        ? `${query.sql} AND ${predicates.join(" AND ")}`
        : query.sql.replace(/ VALUES \((.*)\)$/, ` SELECT $1 WHERE ${predicates.join(" AND ")}`);
      return { sql, params: [...query.params, ...params] };
    },
  };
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
): Promise<{ error: string; campaignId: string } | { guard: (query: EntityQuery) => EntityQuery }> {
  const campaignId = scopeCampaignId || String(before.campaign_id || "");
  const guardFlow = (query: EntityQuery): EntityQuery => ({
    sql: `${query.sql} AND EXISTS (SELECT 1 FROM flows preserved WHERE preserved.id=? AND preserved.state IS ? AND preserved.campaign_id IS ? AND preserved.schema_revision IS ? AND preserved.runtime_revision IS ? AND preserved.archived_at IS NULL)`,
    params: [
      ...query.params,
      before.id,
      before.state,
      before.campaign_id,
      before.schema_revision,
      before.runtime_revision,
    ],
  });
  if (!campaignId || before.state !== "active") return { guard: guardFlow };
  const campaign = await db
    .prepare("SELECT * FROM campaigns WHERE id=? AND archived_at IS NULL")
    .bind(campaignId)
    .first<Record<string, unknown>>();
  if (!campaign) return { guard: guardFlow };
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
      : { guard: (query: EntityQuery) => query };
  if ("error" in remaining)
    return {
      campaignId,
      error: `Campaign ${campaignId} must retain an executable route; configure an active fallback Offer or deactivate the Campaign first. ${remaining.error}`,
    };
  return {
    guard(query) {
      const guarded = remaining.guard(guardFlow(query));
      return {
        sql: `${guarded.sql} AND EXISTS (SELECT 1 FROM campaigns WHERE id=? AND state IS ? AND default_offer_id IS ? AND flow_rotation IS ? AND bind_visitors IS ? AND domain_id IS ? AND archived_at IS NULL)`,
        params: [
          ...guarded.params,
          campaignId,
          campaign.state,
          campaign.default_offer_id,
          campaign.flow_rotation,
          campaign.bind_visitors,
          campaign.domain_id,
        ],
      };
    },
  };
}
