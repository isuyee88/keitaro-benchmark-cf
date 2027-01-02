/**
 * Target Offer (with capacity cache) and Landing HTML resolution for standard flow delivery.
 *
 * @module routes/click/offer-landing-resolve
 */

import type { Ct3TokenPayload } from "../../types";
import type { OfferRecord } from "../../lib/click-legacy-snapshots";
import { loadOffer } from "../../lib/click-legacy-snapshots";
import { bundleReadSource } from "../../infra/cache/bundle-cache";
import { readLandingHtmlCached, type LandingHtmlValue } from "../../lib/live-config-cache";
import { capacityCacheEnabled, resolveCapacityOfferCached, type CapacitySource } from "../../lib/offer-capacity-cache";
import { timedClickPhase as timed } from "../../lib/click-telemetry";
import type { ClickDecisionContext } from "./types";

/** Subset of OfferRecord fields required for standard 302 / landing delivery. */
export type ResolvedOffer = Pick<
  OfferRecord,
  "url" | "status" | "redirectType" | "networkOfferParameters" | "offerName" | "offerValues"
> | null;

async function resolveOfferWithCapacity(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  tokenOffer: OfferRecord | null,
  selectedOfferId: string,
  capState: { src: CapacitySource },
): Promise<{ ok: true; offer: ResolvedOffer; offerId: string } | { ok: false; response: Response }> {
  const { state } = ctx;
  const { env, c, cacheBase, defer, observeConfig, capacityReads, liveConfigsByCampaign, cfgSrc } = state;
  if (!env.DB) {
    const offer = selectedOfferId === payload.offerId ? tokenOffer : await loadOffer(env, selectedOfferId);
    return { ok: true, offer, offerId: selectedOfferId };
  }
  const allowInlineUncapped = cfgSrc !== "d1" || bundleReadSource(env) === "d1_replica";
  const uncapped =
    capacityCacheEnabled(env) && allowInlineUncapped && selectedOfferId
      ? liveConfigsByCampaign.get(payload.campaignId)?.uncappedOffers?.[selectedOfferId]
      : undefined;
  if (uncapped) {
    capState.src = "memo";
    state.offerCapacitySource = "inline";
    return { ok: true, offer: uncapped, offerId: uncapped.offerId };
  }
  try {
    state.mark("pre-capacity-offer");
    const actual = await resolveCapacityOfferCached(
      env,
      selectedOfferId,
      env.DB,
      cacheBase,
      (source) => {
        capState.src = source;
        state.offerCapacitySource = source;
      },
      undefined,
      defer,
      observeConfig(capacityReads),
    );
    state.mark("post-capacity-offer");
    return { ok: true, offer: actual, offerId: actual?.offerId ?? "" };
  } catch {
    return { ok: false, response: c.json({ ok: false, status: 503, error: "Live offer storage unavailable" }, 503) };
  }
}

/**
 * Concurrently resolves Landing HTML and Offer (with capacity enforcement), returning 404/503 on failure.
 *
 * @param ctx Shared click decision context.
 * @param payload Terminal campaign token payload.
 * @param tokenOffer Fallback offer from inbound token.
 * @param selectedOfferId Target offer ID.
 * @param resolvedFlowId Resolved flow ID.
 * @param resolvedLandingId Target landing ID.
 * @param capState Mutable capacity source tracker.
 * @returns Active offer, offer ID, and optional landing HTML, or an error `Response`.
 */
export async function resolveTargetOfferAndLanding(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  tokenOffer: OfferRecord | null,
  selectedOfferId: string,
  resolvedFlowId: string,
  resolvedLandingId: string,
  capState: { src: CapacitySource },
): Promise<
  | { ok: true; offer: NonNullable<ResolvedOffer>; offerId: string; landingHtml: string | null }
  | { ok: false; response: Response }
> {
  const { state, recordClickSystemLog } = ctx;
  const { env, c, cacheBase, defer, timingOn, observeConfig, landingReads } = state;
  const landingTask = timed(timingOn, c, "d1-landing-html", () =>
    readLandingHtmlCached(
      env,
      resolvedLandingId,
      undefined,
      cacheBase,
      defer,
      (s) => {
        state.landingSource = s;
      },
      observeConfig(landingReads),
    ),
  ).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

  const offerRes = await resolveOfferWithCapacity(ctx, payload, tokenOffer, selectedOfferId, capState);
  if (!offerRes.ok) return offerRes;
  const { offer, offerId } = offerRes;
  if (!offer || !offer.url || (offer.status && offer.status !== "active")) {
    recordClickSystemLog({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: !offer || !offer.url ? "Offer not found or missing URL" : `Offer status=${offer.status}`,
      campaignId: payload.campaignId,
      flowId: resolvedFlowId,
      offerId,
    });
    return { ok: false, response: c.json({ ok: false, status: 404 }, 404) };
  }
  const landingOutcome = await landingTask;
  if (!landingOutcome.ok)
    return { ok: false, response: c.json({ ok: false, status: 503, error: "Live Landing storage unavailable" }, 503) };
  const landing: LandingHtmlValue | null = landingOutcome.value;
  if (env.DB && landing && !landing.available) {
    recordClickSystemLog({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: "Landing not found or inactive",
      campaignId: payload.campaignId,
      flowId: resolvedFlowId,
      offerId,
      landingId: resolvedLandingId,
    });
    return { ok: false, response: c.json({ ok: false, status: 404 }, 404) };
  }
  return { ok: true, offer, offerId, landingHtml: landing?.html ?? null };
}
