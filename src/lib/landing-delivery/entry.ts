/**
 * Entry-stage landing delivery runtime (`prepareDeliveryEntry`).
 *
 * @module lib/landing-delivery/entry
 */

import type { Env } from "../../types";
import { buildLandingRedirectUrl, createLandingRedirectResponse } from "../click-response";
import { createCt3 } from "../ct3";
import {
  CTA_TOKEN_MAX_TTL_SECONDS,
  encryptExternalCtaToken,
  signCtaDeliveryToken,
  type CtaDeliveryTokenPayload,
} from "../cta-token";
import { safeIndependentOfferUrl } from "../independent-offer-url";
import { rewriteLandingCta } from "../landing-cta";
import { applyDomainLegalMacros } from "../legal-pages";
import { buildGateHandoffResponse } from "../landing-gate-handoff";
import { isGateEnabled } from "../landing-hmac-gate";
import { fetchPreloadLandingHtml, injectBaseHref } from "../landing-preload";
import { resolveCapacityOfferCached } from "../offer-capacity-cache";
import type { FlowDeliveryVersion, LandingDeliveryVersion } from "../runtime-delivery-versions";
import { loadRuntimeSettings } from "../runtime-settings";
import { loadFlowDeliveryVersionCached } from "../runtime-version-cache";
import { allocateEntry, entryBindingValid, landingFor, observeLanding, referenceFor } from "./allocation";
import { loadCurrentFlowCached } from "./controls";
import {
  controls,
  failure,
  macrosChecked,
  prepareDeliveryOfferResponse,
  primary,
  storage,
  unavailable,
} from "./helpers";
import type { CurrentFlow, DeliveryEntryInput, DeliveryRuntimeResult, LandingGateMeta } from "./types";

const ct3 = createCt3();

type RenderedLandingResponse = {
  response: Response;
  url?: string;
  responseKind: "html" | "http302" | "meta" | "js";
  suppressObserve: boolean;
};

type EntryContext = {
  version: FlowDeliveryVersion;
  current: CurrentFlow;
  flags: ReturnType<typeof controls>;
  target: { landingId: string; offerId: string };
};

function buildCtaPayload(
  input: DeliveryEntryInput,
  version: FlowDeliveryVersion,
  landingId: string,
  landingVersionId: string,
  selectedOfferId: string,
  macros: Record<string, string>,
  flags: ReturnType<typeof controls>,
  nowMs: number,
): CtaDeliveryTokenPayload {
  const issuedAt = Math.floor(nowMs / 1000);
  const before = version.offerSelection === "before_click";
  return {
    v: 2,
    mode: version.mode,
    purpose: "landing-cta",
    aud: input.audience,
    campaignId: version.campaignId,
    flowId: version.flowId,
    schemaRevision: version.schemaRevision,
    flowVersionId: version.flowVersionId,
    landingId,
    landingVersionId,
    rootClickId: input.root.clickId,
    nonce: crypto.randomUUID(),
    stage: version.offerSelection,
    ...(before ? { chosenOfferId: selectedOfferId } : {}),
    sourceId: input.root.sourceId || "",
    macros,
    privacy: flags.privacy,
    collectClicks: flags.collectClicks,
    issuedAt,
    expiresAt: issuedAt + CTA_TOKEN_MAX_TTL_SECONDS,
  };
}

function buildActionLandingResponse(
  delivery: Extract<LandingDeliveryVersion["delivery"], { kind: "action" }>,
): RenderedLandingResponse {
  const { actionType, actionPayload } = delivery;
  if (actionType === "show_404") {
    return {
      suppressObserve: true,
      responseKind: "html",
      response: new Response(JSON.stringify({ ok: false, status: 404 }), {
        status: 404,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
      }),
    };
  }
  if (actionType === "do_nothing") {
    return {
      suppressObserve: true,
      responseKind: "html",
      response: new Response(null, { status: 200, headers: { "Cache-Control": "private, no-store" } }),
    };
  }
  if (actionType === "show_html") {
    return {
      suppressObserve: false,
      responseKind: "html",
      response: new Response(actionPayload ?? "", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
      }),
    };
  }
  return {
    suppressObserve: false,
    responseKind: "html",
    response: new Response(actionPayload ?? "", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
    }),
  };
}

async function buildRedirectLandingResponse(
  env: Env,
  input: DeliveryEntryInput,
  version: FlowDeliveryVersion,
  landingId: string,
  delivery: Extract<LandingDeliveryVersion["delivery"], { kind: "redirect" }>,
  gate: LandingGateMeta,
  payload: CtaDeliveryTokenPayload,
  macros: Record<string, string>,
): Promise<RenderedLandingResponse> {
  const token = await encryptExternalCtaToken(payload, env.CLICK_TOKEN_SECRET);
  const url = buildLandingRedirectUrl(delivery.url, token, input.audience, macros);
  const gateEnabled = isGateEnabled({
    landingId,
    gate_enabled: gate.gate_enabled,
    gate_mode: gate.gate_mode,
  });
  const handoff = gateEnabled
    ? await buildGateHandoffResponse(env, {
        sourceUrl: input.audience,
        targetUrl: url,
        landingId,
        campaignId: version.campaignId,
        clickId: input.root.clickId,
        ttlSec: gate.gate_ttl_seconds ?? undefined,
      })
    : null;
  if (handoff) {
    return { response: handoff, url, responseKind: handoff.status === 302 ? "http302" : "js", suppressObserve: false };
  }
  let middlewareTemplate = "";
  if (delivery.redirectType === "middleware") {
    const rt = await loadRuntimeSettings(env).catch(() => null);
    middlewareTemplate = rt?.main?.redirectionMiddlewareUrl ?? "";
  }
  const response = createLandingRedirectResponse(
    url,
    delivery.redirectType,
    input.audience,
    token,
    "entry",
    middlewareTemplate,
  );
  const responseKind =
    delivery.redirectType === "302" || (delivery.redirectType === "middleware" && response.status === 302)
      ? "http302"
      : delivery.redirectType === "js"
        ? "js"
        : "meta";
  return { response, url, responseKind, suppressObserve: false };
}

async function renderLandingEntryResponse(
  env: Env,
  input: DeliveryEntryInput,
  version: FlowDeliveryVersion,
  landingId: string,
  landing: LandingDeliveryVersion,
  gate: LandingGateMeta,
  payload: CtaDeliveryTokenPayload,
  actual: Awaited<ReturnType<typeof resolveCapacityOfferCached>>,
  macros: Record<string, string>,
): Promise<RenderedLandingResponse | null> {
  if (landing.delivery.kind === "local") {
    const token = await signCtaDeliveryToken(payload, env.CLICK_TOKEN_SECRET);
    const host = new URL(input.audience).hostname;
    return {
      response: rewriteLandingCta(
        applyDomainLegalMacros(landing.delivery.html, host),
        `${input.audience}/cta/${token}`,
        actual,
      ),
      responseKind: "html",
      suppressObserve: false,
    };
  }
  if (landing.delivery.kind === "preload") {
    const fetchedHtml = await fetchPreloadLandingHtml(landing.delivery.url, input.preloadFetch, {
      allowLoopback: true,
    });
    if (fetchedHtml === null) return null;
    const token = await signCtaDeliveryToken(payload, env.CLICK_TOKEN_SECRET);
    const host = new URL(input.audience).hostname;
    const withBase = injectBaseHref(applyDomainLegalMacros(fetchedHtml, host), landing.delivery.url);
    return {
      response: rewriteLandingCta(withBase, `${input.audience}/cta/${token}`, actual),
      responseKind: "html",
      suppressObserve: false,
    };
  }
  if (landing.delivery.kind === "action") return buildActionLandingResponse(landing.delivery);
  return buildRedirectLandingResponse(env, input, version, landingId, landing.delivery, gate, payload, macros);
}

async function resolveEntryContext(env: Env, input: DeliveryEntryInput): Promise<EntryContext | null> {
  const version = await storage(() =>
    loadFlowDeliveryVersionCached(
      primary(env.DB),
      env.DOMAIN_CONFIG_CACHE,
      input.version.flowId,
      input.version.flowVersionId,
    ),
  );
  if (
    !version ||
    version.campaignId !== input.root.campaignId ||
    (input.root.flowId && version.flowId !== input.root.flowId)
  )
    return null;
  const current = await loadCurrentFlowCached(env, version);
  if (!current) return null;
  const flags = controls(current, input);
  const allocation = await allocateEntry(env.DB, version, input.root.clickId);
  if (!allocation) return null;
  const target =
    flags.bind && input.binding
      ? await input.binding(allocation.choice)
      : { landingId: allocation.landingId, offerId: allocation.offerId };
  if (!entryBindingValid(version, allocation, target)) return null;
  return { version, current, flags, target };
}

async function resolveEntryActualOffer(
  env: Env,
  input: DeliveryEntryInput,
  before: boolean,
  selectedOfferId: string,
  nowMs: number,
): Promise<{ ok: true; actual: Awaited<ReturnType<typeof resolveCapacityOfferCached>> } | { ok: false }> {
  if (!before) return { ok: true, actual: null };
  const actual = await storage(() =>
    resolveCapacityOfferCached(env, selectedOfferId, env.DB, input.audience, undefined, nowMs),
  );
  if (!actual || !safeIndependentOfferUrl(actual.url, input.audience)) return { ok: false };
  return { ok: true, actual };
}

async function prepareLandingTargetEntry(
  env: Env,
  input: DeliveryEntryInput,
  ctx: EntryContext,
  macros: Record<string, string>,
  nowMs: number,
): Promise<DeliveryRuntimeResult> {
  const { version, flags, target } = ctx;
  const { landingId, offerId: selectedOfferId } = target;
  const reference = referenceFor(version, landingId);
  const landingResolved = reference ? await landingFor(env.DB, reference) : null;
  if (!reference || !landingResolved) return unavailable();
  const before = version.offerSelection === "before_click";
  const offerResult = await resolveEntryActualOffer(env, input, before, selectedOfferId, nowMs);
  if (!offerResult.ok) return unavailable();
  const { actual } = offerResult;
  const payload = buildCtaPayload(
    input,
    version,
    landingId,
    reference.landingVersionId,
    selectedOfferId,
    macros,
    flags,
    nowMs,
  );
  const entryToken = await ct3.sign(
    {
      ...input.root,
      campaignId: version.campaignId,
      flowId: version.flowId,
      landingId,
      offerId: actual?.offerId || "",
      issuedAt: new Date(nowMs).toISOString(),
      attributionLocked: true,
    },
    env.CLICK_TOKEN_SECRET,
  );
  const rendered = await renderLandingEntryResponse(
    env,
    input,
    version,
    landingId,
    landingResolved.landing,
    landingResolved.gate,
    payload,
    actual,
    macros,
  );
  if (!rendered) return unavailable();
  if (!rendered.suppressObserve) {
    observeLanding(env, input, version, input.root, landingId, rendered.responseKind, flags.observe, nowMs);
  }
  return {
    ok: true,
    deliveryControls: {
      privacy: flags.privacy,
      observe: !rendered.suppressObserve && flags.observe,
      cookies: !rendered.suppressObserve && flags.bind,
    },
    response: rendered.response,
    landingId,
    selectedOfferId,
    actualOfferId: actual?.offerId || "",
    entryToken,
    ...(rendered.url ? { url: rendered.url } : {}),
    selectionStage: before ? "before" : "after",
  };
}

/** Immutable snapshots control targets; current primary authority controls whether they may execute. */
export async function prepareDeliveryEntry(env: Env, input: DeliveryEntryInput): Promise<DeliveryRuntimeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const macros = macrosChecked(input.macros);
    const ctx = await resolveEntryContext(env, input);
    if (!ctx) return unavailable();
    if (!ctx.target.landingId) {
      return await prepareDeliveryOfferResponse(
        ctx.flags,
        env,
        input,
        ctx.version,
        input.root,
        ctx.target.offerId,
        "",
        macros,
        ctx.current,
        ctx.flags.observe,
        nowMs,
      );
    }
    return await prepareLandingTargetEntry(env, input, ctx, macros, nowMs);
  } catch (error) {
    return failure(error);
  }
}
