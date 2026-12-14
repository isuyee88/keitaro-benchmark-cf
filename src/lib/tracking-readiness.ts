import { campaignTransferTargetId, resolveFlowTarget } from "../../shared/flow-schema";
import { loadFlowDetail, toFlowConfig } from "./flow-config";
import { independentActivationError, independentLandingShapeError } from "./independent-activation";
import { isLandingRedirectTemplate } from "./click-response";
import { prepareIndependentOfferTargets, type IndependentTargetContext } from "./independent-offer-targets";
import { prepareOfferUrlTargets } from "./offer-url-targets";
import { flowCampaignLinkSql } from "./flow-visibility";
import { queryAll, queryOne } from "../infra/db";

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
    : await queryAll<{ id: string | number }>(
        db,
        // Diagnostics must cover the same Flow set the click path resolves, so membership is
        // the association rule; `flows.campaign_id` is a derived mirror naming one arbitrary
        // Campaign and would leave every other Campaign's shared Flows unreported.
        `SELECT f.id AS id FROM flows f
           JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=CAST(f.id AS TEXT)
           WHERE link.campaign_id=? AND f.state='active' AND f.archived_at IS NULL
             AND (link.linked=0 OR link.state='active')
           ORDER BY f.created_at ASC,f.id ASC`,
        [campaignId],
      );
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

/** send_to_campaign 目标需是不同、active、未归档的 Campaign。 */
async function campaignTransferDestinationOk(db: D1Database, targetId: string, campaignId: string): Promise<boolean> {
  if (!targetId || targetId === campaignId) return false;
  const found = await queryOne(db, "SELECT id FROM campaigns WHERE id=? AND state='active' AND archived_at IS NULL", [
    targetId,
  ]);
  return found != null;
}

/** 每个引用 Landing 的交付检查：类型 local/redirect + 重定向外部域 + 独立/after_click 形状。 */
async function validatePreparedLandings(
  db: D1Database,
  flow: ReturnType<typeof toFlowConfig>,
  refs: ReturnType<typeof gatherPreparedFlowTargetReferences>,
  audiences: readonly string[],
  issue: ReturnType<typeof readOnlyIssue>,
): Promise<TrackingReadinessIssue | null> {
  for (const id of [...new Set(refs.filter((ref) => ref.type === "landing").map((ref) => ref.id))]) {
    const landing = await queryOne<Record<string, unknown>>(
      db,
      "SELECT type,html,url,redirect_type FROM landings WHERE id=?",
      [id],
    );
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
  return null;
}

/** Offer 集合准备：independent → prepareIndependentOfferTargets + 激活错误；否则 paired → prepareOfferUrlTargets。 */
async function resolvePreparedOfferSet(
  db: D1Database,
  flow: ReturnType<typeof toFlowConfig>,
  detail: Record<string, unknown>,
  refs: ReturnType<typeof gatherPreparedFlowTargetReferences>,
  requestUrl: string,
  context: IndependentTargetContext,
  issue: ReturnType<typeof readOnlyIssue>,
): Promise<TrackingReadinessIssue | null> {
  if (flow.landingOfferMode === "independent") {
    const offerTargets = await prepareIndependentOfferTargets(db, detail, requestUrl, context);
    if ("error" in offerTargets) return issue("offer", "", offerTargets.error);
    const independentIssue = await independentActivationError(
      db,
      detail.landing_pool as Array<Record<string, unknown>>,
      detail.offer_pool as Array<Record<string, unknown>>,
    );
    if (independentIssue) return issue("landing", "", independentIssue);
    return null;
  }
  const offers = await prepareOfferUrlTargets(
    db,
    refs.filter((ref) => ref.type === "offer").map((ref) => ref.id),
  );
  if ("error" in offers) return issue("offer", offers.offerId, offers.error);
  return null;
}

/** 构造只读 issue（捕获当前 flowId）。 */
function readOnlyIssue(
  flowId: string,
): (targetType: TrackingReadinessIssue["targetType"], targetId: string, reason: string) => TrackingReadinessIssue {
  return (targetType, targetId, reason) => ({ flowId, targetType, targetId, reason });
}

/** 每个引用对象的激活校验：campaign/offer/landing 各自 active 且未归档。 */
async function resolveActiveReferenceTargets(
  db: D1Database,
  refs: ReturnType<typeof gatherPreparedFlowTargetReferences>,
  issue: ReturnType<typeof readOnlyIssue>,
): Promise<TrackingReadinessIssue | null> {
  for (const ref of refs) {
    const object = !ref.id
      ? null
      : await queryOne(
          db,
          ref.type === "campaign"
            ? "SELECT id FROM campaigns WHERE id=? AND state='active' AND archived_at IS NULL"
            : ref.type === "offer"
              ? "SELECT id FROM offers WHERE id=? AND status='active' AND archived_at IS NULL"
              : "SELECT id FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
          [ref.id],
        );
    if (!object)
      return issue(
        ref.type,
        ref.id,
        "missing, paused or archived; restore this object or select an active replacement",
      );
  }
  return null;
}

/** 重定向审计受众：请求域 + tracker 域 + Campaign 绑定域名（未配置则只取前者）。 */
async function resolveAudienceOrigins(
  db: D1Database,
  requestUrl: string,
  context: IndependentTargetContext,
  campaignId: string,
): Promise<string[]> {
  const campaign =
    context.campaign ??
    (campaignId
      ? await queryOne<Record<string, unknown>>(db, "SELECT domain_id FROM campaigns WHERE id=?", [campaignId])
      : null);
  const domain = campaign?.domain_id
    ? await queryOne<{ hostname: string }>(db, "SELECT hostname FROM domains WHERE id=?", [campaign.domain_id])
    : null;
  return [
    new URL(requestUrl).origin,
    ...(context.trackerOrigin ? [new URL(context.trackerOrigin).origin] : []),
    ...(domain?.hostname ? [new URL(`https://${domain.hostname}`).origin] : []),
  ];
}

/** 校验所用 Campaign id：上下文优先（共享 Flow 的 mirror 不做依据）。 */
function preparedCampaignId(context: IndependentTargetContext, detail: Record<string, unknown>): string {
  return String(context.campaignId ?? context.campaign?.id ?? detail.campaign_id ?? "");
}

/** 目录模式必须为 paired/independent。 */
function preparedFlowModeInvalid(flow: ReturnType<typeof toFlowConfig>): boolean {
  return !["paired", "independent"].includes(flow.landingOfferMode ?? "");
}

/** independent Offer 池是否有正权项。 */
function independentOfferPoolEmpty(detail: Record<string, unknown>): boolean {
  const offers = (detail.offer_pool as Array<Record<string, unknown>>).filter((r) => Number(r.weight) > 0);
  return offers.length === 0;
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
  const campaignId = preparedCampaignId(context, detail);
  const issue = readOnlyIssue(flowId);
  const flow = toFlowConfig(detail);
  const target = resolveFlowTarget(flow, requestUrl);
  if (preparedFlowModeInvalid(flow))
    return issue("flow", flowId, "unsupported target mode; save a supported Flow configuration");
  if (target.mode === "direct") return null;
  if (target.mode === "action") {
    if (target.actionType === "send_to_campaign") {
      const targetId = campaignTransferTargetId(flow.actionPayload) ?? "";
      if (!(await campaignTransferDestinationOk(db, targetId, campaignId)))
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
  if (flow.landingOfferMode === "independent" && independentOfferPoolEmpty(detail))
    return issue("offer", "", "empty independent Offer pool; add an active Offer with positive weight");
  const refIssue = await resolveActiveReferenceTargets(db, refs, issue);
  if (refIssue) return refIssue;
  const audiences = await resolveAudienceOrigins(db, requestUrl, context, campaignId);
  const landingIssue = await validatePreparedLandings(db, flow, refs, audiences, issue);
  if (landingIssue) return landingIssue;
  return resolvePreparedOfferSet(db, flow, detail, refs, requestUrl, context, issue);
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
