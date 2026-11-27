import { campaignTransferTargetId, resolveFlowTarget } from "../../shared/flow-schema";
import { loadFlowDetail, toFlowConfig } from "./flow-config";
import { independentActivationError, independentLandingShapeError } from "./independent-activation";
import { isLandingRedirectTemplate } from "./click-response";
import { prepareIndependentOfferTargets, type IndependentTargetContext } from "./independent-offer-targets";
import { prepareOfferUrlTargets } from "./offer-url-targets";
import { flowCampaignLinkSql } from "./flow-visibility";

export interface TrackingReadinessIssue {
  flowId: string;
  targetType: "offer" | "landing" | "campaign" | "flow";
  targetId: string;
  reason: string;
}

/** Management diagnostics only; public clicks retain their canonical fail-closed decisions. */
export async function trackingReadiness(
  db: D1Database,
  campaignId: string,
  fallbackOfferId: string,
  explicitFlowId: string,
  requestUrl: string,
  trackerOrigin?: string,
): Promise<TrackingReadinessIssue | null> {
  const flows = explicitFlowId
    ? [{ id: explicitFlowId }]
    : (
        await db
          .prepare(
            // Diagnostics must cover the same Flow set the click path resolves, so membership is
            // the association rule; `flows.campaign_id` is a derived mirror naming one arbitrary
            // Campaign and would leave every other Campaign's shared Flows unreported.
            `SELECT f.id AS id FROM flows f
           JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=CAST(f.id AS TEXT)
           WHERE link.campaign_id=? AND f.state='active' AND f.archived_at IS NULL
             AND (link.linked=0 OR link.state='active')
           ORDER BY f.created_at ASC,f.id ASC`,
          )
          .bind(campaignId)
          .all<{ id: string | number }>()
      ).results;
  if (!flows.length && fallbackOfferId) {
    const fallback = await prepareOfferUrlTargets(db, [fallbackOfferId]);
    if ("error" in fallback)
      return { flowId: "", targetType: "offer", targetId: fallback.offerId, reason: fallback.error };
  }
  for (const entry of flows) {
    const flowId = String(entry.id);
    const detail = await loadFlowDetail(db, flowId);
    if (!detail)
      return { flowId, targetType: "flow", targetId: flowId, reason: "missing or archived; choose an active Flow" };
    const result = await validatePreparedFlowTargets(db, detail, fallbackOfferId, requestUrl, {
      trackerOrigin,
      campaignId,
    });
    if (result) return result;
  }
  return null;
}

/** Accepts an unsaved next Flow plus schema_rows/landing_pool/offer_pool; does not write. */
export async function validatePreparedFlowTargets(
  db: D1Database,
  detail: Record<string, unknown>,
  fallbackOfferId: string,
  requestUrl: string,
  context: IndependentTargetContext = {},
): Promise<TrackingReadinessIssue | null> {
  const flowId = String(detail.id ?? "new");
  // The Campaign the route is being validated for wins over `detail.campaign_id`, which is the
  // derived mirror: for a shared Flow the mirror names one arbitrary Campaign, so the
  // send_to_campaign self-reference check and the domain audience would both be wrong.
  const campaignId = String(context.campaignId ?? context.campaign?.id ?? detail.campaign_id ?? "");
  const issue = (
    targetType: TrackingReadinessIssue["targetType"],
    targetId: string,
    reason: string,
  ): TrackingReadinessIssue => ({ flowId, targetType, targetId, reason });
  const flow = toFlowConfig(detail);
  const target = resolveFlowTarget(flow, requestUrl);
  if (!["paired", "independent"].includes(flow.landingOfferMode ?? ""))
    return issue("flow", flowId, "unsupported target mode; save a supported Flow configuration");
  if (target.mode === "direct") return null;
  if (target.mode === "action") {
    if (target.actionType === "send_to_campaign") {
      const targetId = campaignTransferTargetId(flow.actionPayload) ?? "";
      const destination =
        targetId && targetId !== campaignId
          ? await db
              .prepare("SELECT id FROM campaigns WHERE id=? AND state='active' AND archived_at IS NULL")
              .bind(targetId)
              .first()
          : null;
      if (!destination)
        return issue(
          "campaign",
          targetId,
          "missing, inactive or self-referencing; choose an active destination Campaign",
        );
    }
    return null;
  }
  if (flow.directUrl || detail.action_type)
    return issue("flow", flowId, "invalid Direct URL or Action; correct the configured target");
  const refs = gatherPreparedFlowTargetReferences(detail, fallbackOfferId, requestUrl);
  if (flow.landingOfferMode === "independent") {
    const offers = (detail.offer_pool as Array<Record<string, unknown>>).filter((r) => Number(r.weight) > 0);
    if (!offers.length)
      return issue("offer", "", "empty independent Offer pool; add an active Offer with positive weight");
  }
  for (const ref of refs) {
    const object = !ref.id
      ? null
      : await db
          .prepare(
            ref.type === "campaign"
              ? "SELECT id FROM campaigns WHERE id=? AND state='active' AND archived_at IS NULL"
              : ref.type === "offer"
                ? "SELECT id FROM offers WHERE id=? AND status='active' AND archived_at IS NULL"
                : "SELECT id FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
          )
          .bind(ref.id)
          .first();
    if (!object)
      return issue(
        ref.type,
        ref.id,
        "missing, paused or archived; restore this object or select an active replacement",
      );
  }
  const campaign =
    context.campaign ??
    (campaignId
      ? await db.prepare("SELECT domain_id FROM campaigns WHERE id=?").bind(campaignId).first<Record<string, unknown>>()
      : null);
  const domain = campaign?.domain_id
    ? await db.prepare("SELECT hostname FROM domains WHERE id=?").bind(campaign.domain_id).first<{ hostname: string }>()
    : null;
  const audiences = [
    new URL(requestUrl).origin,
    ...(context.trackerOrigin ? [new URL(context.trackerOrigin).origin] : []),
    ...(domain?.hostname ? [new URL(`https://${domain.hostname}`).origin] : []),
  ];
  for (const id of [...new Set(refs.filter((ref) => ref.type === "landing").map((ref) => ref.id))]) {
    const landing = await db
      .prepare("SELECT type,html,url,redirect_type FROM landings WHERE id=?")
      .bind(id)
      .first<Record<string, unknown>>();
    if (!landing) return issue("landing", id, "Landing is unavailable");
    if (!["local", "redirect"].includes(String(landing.type)))
      return issue("landing", id, "unsupported Landing delivery type");
    if (
      landing.type === "redirect" &&
      audiences.some((audience) => typeof landing.url !== "string" || !isLandingRedirectTemplate(landing.url, audience))
    )
      return issue("landing", id, "Redirect URL must be external to the tracker and Campaign domains");
    if (
      (flow.landingOfferMode === "independent" || flow.offerSelection === "after_click") &&
      independentLandingShapeError(landing.type, landing.html, landing.url, landing.redirect_type)
    )
      return issue("landing", id, "use local HTML with an explicit CTA or a valid Redirect URL");
  }
  if (flow.landingOfferMode === "independent") {
    const offerTargets = await prepareIndependentOfferTargets(db, detail, requestUrl, context);
    if ("error" in offerTargets) return issue("offer", "", offerTargets.error);
    const independentIssue = await independentActivationError(
      db,
      detail.landing_pool as Array<Record<string, unknown>>,
      detail.offer_pool as Array<Record<string, unknown>>,
    );
    if (independentIssue) return issue("landing", "", independentIssue);
  } else {
    const offers = await prepareOfferUrlTargets(
      db,
      refs.filter((ref) => ref.type === "offer").map((ref) => ref.id),
    );
    if ("error" in offers) return issue("offer", offers.offerId, offers.error);
  }
  return null;
}

/** Effective dependencies shared by diagnostics and atomic management write guards. */
export function gatherPreparedFlowTargetReferences(
  detail: Record<string, unknown>,
  fallbackOfferId: string,
  requestUrl: string,
): Array<{ type: "offer" | "landing" | "campaign"; id: string }> {
  const flow = toFlowConfig(detail);
  const target = resolveFlowTarget(flow, requestUrl);
  if (target.mode === "direct") return [];
  if (target.mode === "action")
    return target.actionType === "send_to_campaign"
      ? [{ type: "campaign", id: campaignTransferTargetId(flow.actionPayload) ?? "" }]
      : [];
  const refs: Array<{ type: "offer" | "landing"; id: string }> = [];
  if (flow.landingOfferMode === "independent") {
    for (const row of (detail.landing_pool as Array<Record<string, unknown>>).filter((row) => Number(row.weight) > 0))
      refs.push({ type: "landing", id: String(row.landing_id) });
    for (const row of (detail.offer_pool as Array<Record<string, unknown>>).filter((row) => Number(row.weight) > 0))
      refs.push({ type: "offer", id: String(row.offer_id) });
  } else {
    const positive = (detail.schema_rows as Array<Record<string, unknown>>).filter((row) => Number(row.weight) > 0);
    for (const row of positive.length ? positive : [{}]) {
      const landingId = String(row.landing_id || flow.landingId || "");
      if (landingId) refs.push({ type: "landing", id: landingId });
      refs.push({ type: "offer", id: String(row.offer_id || flow.offerId || fallbackOfferId) });
    }
  }
  return refs;
}
