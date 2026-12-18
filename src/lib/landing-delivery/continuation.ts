/**
 * Continuation CTA delivery (`prepareDeliveryContinuation`) and double-meta bridge (`prepareLandingBridge`).
 *
 * @module lib/landing-delivery/continuation
 */

import type { Env } from "../../types";
import { buildLandingRedirectUrl, createLandingRedirectResponse } from "../click-response";
import { decryptExternalCtaToken, type CtaDeliveryTokenPayload } from "../cta-token";
import type { FlowDeliveryVersion, LandingDeliveryVersion } from "../runtime-delivery-versions";
import { loadFlowDeliveryVersionCached } from "../runtime-version-cache";
import { capabilityMatches, continuationOffers, eligible, landingFor, referenceFor } from "./allocation";
import { loadCurrentFlowCached } from "./controls";
import {
  controls,
  failure,
  macrosChecked,
  prepareDeliveryOfferResponse,
  primary,
  seed,
  storage,
  unavailable,
  uniqueIds,
  weighted,
} from "./helpers";
import type {
  CurrentFlow,
  DeliveryContinuationInput,
  DeliveryRuntimeResult,
  DeliveryTargetChoice,
  LandingBridgeInput,
  LandingBridgeResult,
  OfferReference,
} from "./types";

async function loadValidatedContinuationContext(
  env: Env,
  p: CtaDeliveryTokenPayload,
  audience: string,
  transport: "internal" | "external",
  nowMs: number,
): Promise<{ version: FlowDeliveryVersion; current: CurrentFlow; landing: LandingDeliveryVersion } | null> {
  const version = await storage(() =>
    loadFlowDeliveryVersionCached(primary(env.DB), env.DOMAIN_CONFIG_CACHE, p.flowId, p.flowVersionId),
  );
  if (!version || !capabilityMatches(p, version, audience, nowMs)) return null;
  const current = await loadCurrentFlowCached(env, version);
  const reference = referenceFor(version, p.landingId);
  if (!current || !reference || reference.landingVersionId !== p.landingVersionId) return null;
  const landing = (await landingFor(env.DB, reference))?.landing ?? null;
  const expectedTransport =
    landing?.delivery.kind === "local" || landing?.delivery.kind === "preload" ? "internal" : "external";
  if (!landing || transport !== expectedTransport) return null;
  return { version, current, landing };
}

function buildContinuationChoice(
  version: FlowDeliveryVersion,
  p: CtaDeliveryTokenPayload,
  offers: OfferReference[],
  selectedOfferId: string,
  rowSeed: number,
): DeliveryTargetChoice {
  const before = p.stage === "before_click";
  return {
    flowVersionId: version.flowVersionId,
    stage: "cta",
    selectionStage: before ? "before" : "after",
    eligibleLandingIds: [p.landingId],
    eligibleOfferIds: before ? [selectedOfferId] : uniqueIds(offers.map((row) => row.offerId)),
    proposedLandingId: p.landingId,
    proposedOfferId: selectedOfferId,
    ...(version.mode === "paired"
      ? {
          pairedRows: offers.map((row) => ({ landingId: p.landingId, offerId: row.offerId, weight: row.weight })),
          rowSeed,
        }
      : {}),
  };
}

/** The route authenticates the exact internal/external capability before calling this executor. */
export async function prepareDeliveryContinuation(
  env: Env,
  input: DeliveryContinuationInput,
): Promise<DeliveryRuntimeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const p = input.capability;
    const macros = macrosChecked(p.macros);
    const ctx = await loadValidatedContinuationContext(env, p, input.audience, input.transport, nowMs);
    if (!ctx) return unavailable();
    const { version, current } = ctx;
    const candidates = continuationOffers(version, p);
    const active = await eligible(
      env.DB,
      "offer",
      candidates.map((row) => row.offerId),
    );
    const offers = candidates.filter((row) => active.has(row.offerId));
    const rowSeed = seed(`${p.rootClickId}:offer`);
    const selected = weighted(offers, rowSeed);
    if (!selected) return unavailable();
    const flags = controls(current, p);
    const choice = buildContinuationChoice(version, p, offers, selected.offerId, rowSeed);
    const target =
      flags.bind && input.binding ? await input.binding(choice) : { landingId: p.landingId, offerId: selected.offerId };
    if (target.landingId !== p.landingId || !choice.eligibleOfferIds.includes(target.offerId)) return unavailable();
    return await prepareDeliveryOfferResponse(
      flags,
      env,
      input,
      version,
      {
        clickId: p.rootClickId,
        campaignId: p.campaignId,
        flowId: p.flowId,
        landingId: p.landingId,
        offerId: "",
        sourceId: p.sourceId,
        variant: "",
        issuedAt: new Date(nowMs).toISOString(),
      },
      target.offerId,
      p.landingId,
      macros,
      current,
      flags.observe,
      nowMs,
    );
  } catch (error) {
    return failure(error);
  }
}

function capabilityPayloadsEqual(a: CtaDeliveryTokenPayload, b: CtaDeliveryTokenPayload): boolean {
  return Object.keys(a).every(
    (key) =>
      JSON.stringify(a[key as keyof CtaDeliveryTokenPayload]) ===
      JSON.stringify(b[key as keyof CtaDeliveryTokenPayload]),
  );
}

async function loadValidatedBridgeLanding(
  env: Env,
  p: CtaDeliveryTokenPayload,
  audience: string,
  nowMs: number,
): Promise<Extract<LandingDeliveryVersion["delivery"], { kind: "redirect" }> | null> {
  const version = await storage(() =>
    loadFlowDeliveryVersionCached(primary(env.DB), env.DOMAIN_CONFIG_CACHE, p.flowId, p.flowVersionId),
  );
  if (!version || !capabilityMatches(p, version, audience, nowMs) || !continuationOffers(version, p).length)
    return null;
  if (!(await loadCurrentFlowCached(env, version))) return null;
  const reference = referenceFor(version, p.landingId);
  if (!reference || reference.landingVersionId !== p.landingVersionId) return null;
  const landing = (await landingFor(env.DB, reference))?.landing ?? null;
  if (!landing || landing.delivery.kind !== "redirect" || landing.delivery.redirectType !== "double_meta") return null;
  return landing.delivery;
}

/** Double-meta's second hop only verifies its fixed Landing destination; it never allocates or records. */
export async function prepareLandingBridge(env: Env, input: LandingBridgeInput): Promise<LandingBridgeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const p = input.capability;
    const authenticated = await decryptExternalCtaToken(
      input.externalToken,
      env.CLICK_TOKEN_SECRET,
      env.CLICK_TOKEN_SECRET_PREVIOUS,
      { audience: input.audience, now: Math.floor(nowMs / 1000) },
    );
    if (!authenticated || !capabilityPayloadsEqual(authenticated, p)) return unavailable();
    const delivery = await loadValidatedBridgeLanding(env, p, input.audience, nowMs);
    if (!delivery) return unavailable();
    const url = buildLandingRedirectUrl(delivery.url, input.externalToken, input.audience, macrosChecked(p.macros));
    return {
      ok: true,
      url,
      response: createLandingRedirectResponse(url, "double_meta", input.audience, input.externalToken, "bridge"),
    };
  } catch (error) {
    return failure(error);
  }
}
