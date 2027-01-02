/**
 * Standard offer/landing token signing, 302/HTML response builder, and analytics emission.
 *
 * @module routes/click/delivery-standard
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { buildFirstPartyClickCookie } from "../../lib/attribution-extractor";
import { createCt3 } from "../../lib/ct3";
import { emitOutboundSubId } from "../../lib/outbound-subid";
import type { CapacitySource } from "../../lib/offer-capacity-cache";
import { buildOfferRedirectUrl } from "../../lib/click-url";
import { createOfferResponseAsync } from "../../lib/click-response";
import { campaignOutboundParams, decimalClickCost } from "../../lib/runtime-outbound";
import { networkOfferOutboundParams } from "../../lib/network-offer-parameters";
import { rewriteLandingCta } from "../../lib/landing-cta";
import { injectLandingTelemetryResponse } from "../../lib/landing-telemetry-hook";
import { applyDomainLegalMacros } from "../../lib/legal-pages";
import {
  clickPhaseSegments,
  collectClickSpan,
  getClickSpans,
  timedClickPhase as timed,
} from "../../lib/click-telemetry";
import { appendUniquenessAndHistoryCookies } from "./uniqueness-cookies";
import { resolveTargetOfferAndLanding, type ResolvedOffer } from "./offer-landing-resolve";
import type { ReportDecisionFn, StreamUniqueBitFn } from "./delivery-v2";
import type { ClickDecisionContext, FlowSelectionResult, RuntimeSettings } from "./types";

const ct3 = createCt3();

interface SignAndBuildArgs {
  ctx: ClickDecisionContext;
  runtime: RuntimeSettings;
  payload: Ct3TokenPayload;
  campaignCfg: CampaignConfig | null;
  offer: NonNullable<ResolvedOffer>;
  offerId: string;
  resolvedFlowId: string;
  resolvedLandingId: string;
  landingHtml: string | null;
  ts: string;
}

async function buildStandardRedirectOrLanding(args: SignAndBuildArgs, outboundSubId: string) {
  const { ctx, runtime, payload, campaignCfg, offer, offerId, resolvedFlowId, resolvedLandingId, landingHtml } = args;
  const { state, sourceId, subId, keyword, clickCost, normalizedInput, requestUrl } = ctx;
  const { header } = state;
  const outboundParams = campaignOutboundParams(
    campaignCfg,
    requestUrl,
    runtime,
    outboundSubId,
    header("referer"),
    sourceId,
    subId,
    keyword,
    clickCost,
    normalizedInput,
  );
  const netParams = networkOfferOutboundParams(offer.networkOfferParameters, outboundSubId, {
    ...normalizedInput.canonical,
    offer_id: offerId,
    campaign_id: payload.campaignId,
    flow_id: resolvedFlowId,
    landing_id: resolvedLandingId,
    referrer: header("referer"),
    title: keyword,
    source: sourceId,
    cost: decimalClickCost(clickCost),
  });
  const targetUrl = buildOfferRedirectUrl(offer.url, outboundSubId, "subid", outboundParams, netParams);
  if (landingHtml) {
    const routeReadyMs = state.elapsedMs();
    const host = header("host") || new URL(state.c.req.url).hostname;
    const rawResponse = rewriteLandingCta(applyDomainLegalMacros(landingHtml, host), targetUrl, offer);
    const shouldInjectTelemetry =
      !state.options.dryRun && ctx.privacyCollectionAllowed && ctx.uniqueness.canCollectClick;
    const { sub_id_1: subId1, sub_id_2: subId2 } = normalizedInput.canonical;
    const response = shouldInjectTelemetry
      ? await injectLandingTelemetryResponse(rawResponse, {
          secret: state.env.TELEMETRY_SIGNING_SECRET,
          clickId: ctx.clickId,
          campaignId: payload.campaignId,
          sourceId,
          siteIdFields: { subId1, subId2, source: sourceId },
        })
      : rawResponse;
    response.headers.set("Cache-Control", "no-store");
    return { response, targetUrl, routeReadyMs };
  }
  const routeReadyMs = state.elapsedMs();
  return { response: await createOfferResponseAsync(targetUrl, offer.redirectType), targetUrl, routeReadyMs };
}

async function signAndBuildStandardResponse(args: SignAndBuildArgs) {
  const { ctx, runtime, payload, offerId, resolvedFlowId, resolvedLandingId, ts } = args;
  const { state, clickId, sourceId, entryStateTier, entryCampaignCfg } = ctx;
  const { env, c, options, defer, timingOn } = state;
  const clickToken = await ct3.sign(
    {
      ...payload,
      clickId,
      offerId,
      flowId: resolvedFlowId,
      landingId: resolvedLandingId,
      sourceId,
      issuedAt: ts,
      attributionLocked: true,
    },
    env.CLICK_TOKEN_SECRET,
  );
  const outboundSubId = await timed(timingOn, c, "outbound-subid", () =>
    emitOutboundSubId(
      env,
      {
        clickId,
        campaignId: payload.campaignId,
        offerId,
        flowId: resolvedFlowId,
        landingId: resolvedLandingId,
        sourceId,
      },
      clickToken,
      defer,
      options.dryRun,
      runtime.main.attributionWindowMinutes * 60_000,
      entryCampaignCfg?.statePolicy === "edge" && entryStateTier.tier === "edge",
    ),
  );
  state.mark("post-token-sign");
  state.mark("pre-response");
  const built = await buildStandardRedirectOrLanding(args, outboundSubId);
  return { clickToken, ...built };
}

interface StandardClickRowArgs {
  ctx: ClickDecisionContext;
  payload: Ct3TokenPayload;
  selectedFlow: FlowConfig | undefined;
  offer: NonNullable<ResolvedOffer>;
  offerId: string;
  resolvedFlowId: string;
  resolvedLandingId: string;
  landingHtml: string | null;
  targetUrl: string | undefined;
  ts: string;
  routeReadyMs: number;
  workerMs302: number;
  httpStatus: number;
  capSrc: CapacitySource;
  servedFromD1: string[];
  entryCost: number;
  globalUniqueBit: number;
  kernelRouteContext: Record<string, string>;
  streamUniqueFor: StreamUniqueBitFn;
}

function writeStandardClickRow(args: StandardClickRowArgs): void {
  const {
    ctx,
    payload,
    selectedFlow,
    offer,
    offerId,
    resolvedFlowId,
    resolvedLandingId,
    landingHtml,
    targetUrl,
    ts,
    routeReadyMs,
    workerMs302,
    httpStatus,
    capSrc,
    servedFromD1,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
  } = args;
  const { state, clickId, sourceId, subId, dims, isBotFinal, entryStateTier, uniqueness, collection, writeClick } = ctx;
  const { c, cfgSrc } = state;
  if (!uniqueness.canCollectClick || selectedFlow?.collectClicks === false) return;
  const outboundAction = landingHtml
    ? "landing"
    : !offer.redirectType || offer.redirectType === "302"
      ? "redirect"
      : offer.redirectType;
  writeClick({
    routeReadyMs,
    ...collection,
    campaignId: payload.campaignId,
    clickId,
    offerId,
    flowId: resolvedFlowId,
    landingId: resolvedLandingId,
    sourceId,
    subId,
    country: dims.country,
    device: isBotFinal ? "bot" : dims.device,
    os: dims.os,
    browser: dims.browser,
    isBot: isBotFinal ? "1" : "0",
    referrer: dims.referrer,
    ts,
    isUnique: uniqueness.unique ? 1 : 0,
    streamUnique: streamUniqueFor(payload.campaignId, resolvedFlowId),
    globalUnique: globalUniqueBit,
    bridgeTimeMs: workerMs302,
    httpStatus,
    context: {
      ...collection.context,
      ...kernelRouteContext,
      outboundAction,
      offerUrl: offer.url.slice(0, 512),
      ...(targetUrl ? { destinationUrl: targetUrl.slice(0, 512) } : {}),
      cfgSrc,
      capSrc,
      stateTier: entryStateTier.tier,
      ...(servedFromD1.length ? { d1From: servedFromD1.join(",") } : {}),
    },
    ...clickPhaseSegments(c),
    cost: entryCost,
    revenue: 0,
  });
  state.mark("post-ae-write");
}

function recordStandardTimingAndD1Spans(
  ctx: ClickDecisionContext,
  capSrc: CapacitySource,
): { workerMs302: number; servedFromD1: string[] } {
  const { c, t0 } = ctx.state;
  const workerMs302 = Math.max(0, Math.round(performance.now() - t0));
  c.header("Server-Timing", `worker;dur=${workerMs302.toFixed(1)}`);
  const servedFromD1 = getClickSpans(c)
    .filter((s) => s.name === "cfg-src:d1")
    .map((s) => s.name);
  if (capSrc === "d1") servedFromD1.push("cap-src:d1");
  collectClickSpan(c, `cap-src:${capSrc}`, 0);
  return { workerMs302, servedFromD1 };
}

async function emitStandardSuccessAndCookies(
  rowArgs: StandardClickRowArgs,
  runtime: RuntimeSettings,
  terminal: FlowSelectionResult,
  parents: readonly FlowSelectionResult[],
): Promise<void> {
  const { ctx, payload, selectedFlow, offerId, resolvedLandingId } = rowArgs;
  const {
    state,
    entryPayload,
    clickId,
    privacyCollectionAllowed,
    entryHasV2,
    entryDeliveryControls,
    requestUrl,
    uniqueness,
  } = ctx;
  writeStandardClickRow(rowArgs);
  await appendUniquenessAndHistoryCookies(
    state,
    uniqueness,
    entryPayload,
    selectedFlow?.flowId,
    runtime,
    privacyCollectionAllowed,
    entryHasV2,
    entryDeliveryControls,
    parents,
    terminal,
    requestUrl,
    { campaignId: payload.campaignId, offerId, landingId: resolvedLandingId },
  );
  if (privacyCollectionAllowed) {
    const kcfCookie = buildFirstPartyClickCookie(clickId, { secure: requestUrl.protocol === "https:" });
    if (kcfCookie) state.c.header("Set-Cookie", kcfCookie, { append: true });
    state.c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
  }
}

async function buildAndEmitStandardSuccess(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  terminal: FlowSelectionResult,
  parents: readonly FlowSelectionResult[],
  offer: NonNullable<ResolvedOffer>,
  offerId: string,
  resolvedFlowId: string,
  resolvedLandingId: string,
  landingHtml: string | null,
  capSrc: CapacitySource,
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  const { state } = ctx;
  const { payload, campaignCfg, selectedFlow } = terminal;
  state.mark("pre-ae-write");
  const ts = new Date().toISOString();
  const { clickToken, response, targetUrl, routeReadyMs } = await signAndBuildStandardResponse({
    ctx,
    runtime,
    payload,
    campaignCfg,
    offer,
    offerId,
    resolvedFlowId,
    resolvedLandingId,
    landingHtml,
    ts,
  });
  const { workerMs302, servedFromD1 } = recordStandardTimingAndD1Spans(ctx, capSrc);
  if (response.status < 200 || response.status >= 400) return state.c.newResponse(response.body, response);
  await emitStandardSuccessAndCookies(
    {
      ctx,
      payload,
      selectedFlow,
      offer,
      offerId,
      resolvedFlowId,
      resolvedLandingId,
      landingHtml,
      targetUrl,
      ts,
      routeReadyMs,
      workerMs302,
      httpStatus: response.status,
      capSrc,
      servedFromD1,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
    },
    runtime,
    terminal,
    parents,
  );
  reportDecision({
    campaignId: payload.campaignId,
    flowId: resolvedFlowId,
    landingId: resolvedLandingId,
    offerId,
    token: clickToken,
    type: landingHtml ? "landing" : "redirect",
    url: targetUrl,
  });
  markDelivered();
  return state.c.newResponse(response.body, response);
}

/**
 * Resolves the target Offer and Landing HTML concurrently, signs the click token,
 * builds the 302 redirect or Landing HTML response, writes AE, and appends cookies.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param terminal Terminal flow selection.
 * @param parents Parent transfer selections.
 * @param rowOfferId Paired row offer ID if resolved.
 * @param rowLandingId Paired row landing ID if resolved.
 * @param entryCost Cost attributed to the terminal row.
 * @param globalUniqueBit Global uniqueness flag (`0` or `1`).
 * @param kernelRouteContext Kernel A/B observability tags.
 * @param streamUniqueFor Stream uniqueness helper.
 * @param reportDecision Decision callback emitter.
 * @param markDelivered Marks the terminal cap reservation as delivered.
 * @returns Terminal HTTP `Response`.
 */
export async function deliverStandardOfferOrLanding(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  terminal: FlowSelectionResult,
  parents: readonly FlowSelectionResult[],
  rowOfferId: string | null,
  rowLandingId: string | null,
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  const { payload, tokenOffer, boundFlow, selectedFlow } = terminal;
  const selectedOfferId = rowOfferId || selectedFlow?.offerId || payload.offerId;
  const capState: { src: CapacitySource } = { src: "none" };
  const resolvedFlowId = selectedFlow?.flowId ?? (boundFlow ? "" : payload.flowId);
  const resolvedLandingId =
    rowLandingId || (selectedFlow ? (selectedFlow.landingId ?? "") : boundFlow ? "" : payload.landingId);
  const resolved = await resolveTargetOfferAndLanding(
    ctx,
    payload,
    tokenOffer,
    selectedOfferId,
    resolvedFlowId,
    resolvedLandingId,
    capState,
  );
  if (!resolved.ok) return resolved.response;
  return buildAndEmitStandardSuccess(
    ctx,
    runtime,
    terminal,
    parents,
    resolved.offer,
    resolved.offerId,
    resolvedFlowId,
    resolvedLandingId,
    resolved.landingHtml,
    capState.src,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
    reportDecision,
    markDelivered,
  );
}
