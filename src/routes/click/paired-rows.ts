/**
 * Paired landing/offer row eligibility filtering and `sl`/`slo` visitor affinity binding.
 *
 * @module routes/click/paired-rows
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { pairedRows, pairedVisitorBinding, pickPairedRow } from "../../lib/paired-visitor-binding";
import { loadEligiblePairedRows } from "../../lib/paired-candidate-eligibility";
import { hash32, visitorShardName } from "../../lib/click-flow-select";
import { visitorCookie, type VisitorBundleStub } from "../../lib/visitor-binding";
import { timedClickPhase as timed } from "../../lib/click-telemetry";
import type { ClickDecisionContext, RuntimeSettings } from "./types";

async function filterEligiblePairedRows(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  selectedFlow: FlowConfig,
): Promise<{ ok: true; eligibleRows: ReturnType<typeof pairedRows> } | { ok: false; response: Response }> {
  const { env, c, timingOn, liveConfigsByCampaign } = ctx.state;
  const originalRows = pairedRows(selectedFlow, payload.offerId);
  const cachedElig = liveConfigsByCampaign.get(payload.campaignId)?.pairedEligibility;
  const canFilterInMemory =
    Boolean(cachedElig) &&
    originalRows.every(
      (row) =>
        (!row.landingId || cachedElig!.checkedLandingIds.includes(row.landingId)) &&
        (!row.offerId || cachedElig!.checkedOfferIds.includes(row.offerId)),
    );
  if (canFilterInMemory && cachedElig) {
    const activeLandings = new Set(cachedElig.activeLandingIds);
    const activeOffers = new Set(cachedElig.activeOfferIds);
    return {
      ok: true,
      eligibleRows: originalRows.filter(
        (row) => (!row.landingId || activeLandings.has(row.landingId)) && activeOffers.has(row.offerId),
      ),
    };
  }
  try {
    const eligibleRows = env.DB
      ? await timed(timingOn, c, "d1-paired-eligibility", () => loadEligiblePairedRows(env.DB, originalRows))
      : originalRows;
    return { ok: true, eligibleRows };
  } catch {
    return {
      ok: false,
      response: c.json({ ok: false, status: 503, error: "Live paired target storage unavailable" }, 503),
    };
  }
}

async function applyPairedVisitorBinding(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig,
  selectedFlow: FlowConfig,
  eligibleRows: ReturnType<typeof pairedRows>,
): Promise<{ ok: true; rowOfferId: string | null; rowLandingId: string | null } | { ok: false; response: Response }> {
  const { state, clickId, privacyCollectionAllowed, requestContext, identity } = ctx;
  const { env, c } = state;
  if (!campaignCfg.bindingGeneration) return { ok: false, response: c.json({ ok: false, status: 404 }, 404) };
  try {
    const browser = await identity();
    const pair = await pairedVisitorBinding(
      env.UNIQUE_DO.get(
        env.UNIQUE_DO.idFromName(
          visitorShardName(payload.campaignId, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE),
        ),
      ) as unknown as VisitorBundleStub,
      {
        visitorKey: browser.visitorKey,
        generation: campaignCfg.bindingGeneration,
        flowId: selectedFlow.flowId,
        policy: campaignCfg.bindVisitors,
        ttlSeconds: campaignCfg.cookiesTtl,
        privacy: privacyCollectionAllowed,
        trackingCookies: runtime.main.trackingCookies,
      },
      selectedFlow,
      payload.offerId,
      hash32(`${clickId}:row`),
      eligibleRows,
    );
    if (privacyCollectionAllowed) c.header("Set-Cookie", visitorCookie(browser.token), { append: true });
    return { ok: true, rowOfferId: pair.offerId, rowLandingId: pair.landingId };
  } catch (error) {
    console.error({ event: "paired_row_selection_error", flowId: selectedFlow.flowId, error: String(error) });
    return { ok: false, response: c.json({ ok: false, status: 503 }, 503) };
  }
}

/**
 * Resolves a paired landing/offer row from flow schema rows, applying in-memory or D1 eligibility
 * filtering and optional `sl`/`slo` visitor affinity binding.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param payload Terminal campaign token payload.
 * @param campaignCfg Terminal campaign configuration.
 * @param selectedFlow Selected flow configuration.
 * @returns Resolved `rowOfferId`/`rowLandingId` or an error `Response`.
 */
export async function resolvePairedLandingOffer(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  selectedFlow: FlowConfig,
): Promise<{ ok: true; rowOfferId: string | null; rowLandingId: string | null } | { ok: false; response: Response }> {
  const { state, clickId, uniqueness } = ctx;
  const filtered = await filterEligiblePairedRows(ctx, payload, selectedFlow);
  if (!filtered.ok) return filtered;
  if (!filtered.eligibleRows.length) return { ok: false, response: state.c.json({ ok: false, status: 404 }, 404) };
  const picked = pickPairedRow(filtered.eligibleRows, hash32(`${clickId}:row`));
  const shouldBind =
    Boolean(campaignCfg?.bindingGeneration) &&
    runtime.main.trackingCookies &&
    Boolean(uniqueness.uniqueStub) &&
    (campaignCfg?.bindVisitors === "sl" || campaignCfg?.bindVisitors === "slo");
  if (shouldBind && campaignCfg) {
    return applyPairedVisitorBinding(ctx, runtime, payload, campaignCfg, selectedFlow, filtered.eligibleRows);
  }
  return { ok: true, rowOfferId: picked.offerId, rowLandingId: picked.landingId };
}
