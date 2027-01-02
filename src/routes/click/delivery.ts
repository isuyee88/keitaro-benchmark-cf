/**
 * Direct-URL and action flow response builders for the click hot path.
 *
 * @module routes/click/delivery
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { buildFirstPartyClickCookie } from "../../lib/attribution-extractor";
import { createCt3 } from "../../lib/ct3";
import { emitOutboundSubId } from "../../lib/outbound-subid";
import { buildOfferRedirectUrl } from "../../lib/click-url";
import { campaignOutboundParams } from "../../lib/runtime-outbound";
import { clickPhaseSegments, timedClickPhase as timed } from "../../lib/click-telemetry";
import { appendUniquenessAndHistoryCookies } from "./uniqueness-cookies";
import type { ReportDecisionFn, StreamUniqueBitFn } from "./delivery-v2";
import type { ClickDecisionContext, FlowSelectionResult, RuntimeSettings } from "./types";

const ct3 = createCt3();

interface FinalizeClickInput {
  ctx: ClickDecisionContext;
  runtime: RuntimeSettings;
  payload: Ct3TokenPayload;
  flow: FlowConfig;
  parents: readonly FlowSelectionResult[];
  terminal: FlowSelectionResult;
  outboundAction: string;
  httpStatus: number;
  ts: string;
  routeReadyMs: number;
  workerMs: number;
  entryCost: number;
  globalUniqueBit: number;
  kernelRouteContext: Record<string, string>;
  streamUniqueFor: StreamUniqueBitFn;
  extraContext: Record<string, string>;
}

function writeDirectOrActionRow(args: FinalizeClickInput): void {
  const {
    ctx,
    payload,
    flow,
    outboundAction,
    httpStatus,
    ts,
    routeReadyMs,
    workerMs,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
    extraContext,
  } = args;
  const { state, clickId, sourceId, subId, dims, isBotFinal, uniqueness, collection, writeClick } = ctx;
  if (!uniqueness.canCollectClick || flow.collectClicks === false) return;
  writeClick({
    routeReadyMs,
    ...collection,
    context: { ...collection.context, ...kernelRouteContext, outboundAction, ...extraContext },
    campaignId: payload.campaignId,
    clickId,
    offerId: "",
    flowId: flow.flowId,
    landingId: "",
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
    streamUnique: streamUniqueFor(payload.campaignId, flow.flowId),
    globalUnique: globalUniqueBit,
    bridgeTimeMs: workerMs,
    httpStatus,
    ...clickPhaseSegments(state.c),
    cost: entryCost,
    revenue: 0,
  });
}

async function finalizeDirectOrActionResponse(args: FinalizeClickInput): Promise<void> {
  const { ctx, runtime, payload, flow, parents, terminal, workerMs } = args;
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
  const { c } = state;
  writeDirectOrActionRow(args);
  await appendUniquenessAndHistoryCookies(
    state,
    uniqueness,
    entryPayload,
    flow.flowId,
    runtime,
    privacyCollectionAllowed,
    entryHasV2,
    entryDeliveryControls,
    parents,
    terminal,
    requestUrl,
    { campaignId: payload.campaignId },
  );
  if (privacyCollectionAllowed) {
    c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
    const kcfCookie = buildFirstPartyClickCookie(clickId, { secure: requestUrl.protocol === "https:" });
    if (kcfCookie) c.header("Set-Cookie", kcfCookie, { append: true });
  }
  c.header("Server-Timing", `worker;dur=${workerMs.toFixed(1)}`);
}

async function signAndEmitDirectToken(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  selectedFlow: FlowConfig,
  ts: string,
) {
  const { state, clickId, sourceId, entryStateTier, entryCampaignCfg } = ctx;
  const { env, c, options, defer, timingOn } = state;
  const directToken = await ct3.sign(
    { ...payload, clickId, offerId: "", flowId: selectedFlow.flowId, landingId: "", issuedAt: ts },
    env.CLICK_TOKEN_SECRET,
  );
  const outboundSubId = await timed(timingOn, c, "outbound-subid", () =>
    emitOutboundSubId(
      env,
      { clickId, campaignId: payload.campaignId, offerId: "", flowId: selectedFlow.flowId, landingId: "", sourceId },
      directToken,
      defer,
      options.dryRun,
      runtime.main.attributionWindowMinutes * 60_000,
      entryCampaignCfg?.statePolicy === "edge" && entryStateTier.tier === "edge",
    ),
  );
  return { directToken, outboundSubId };
}

/**
 * Handles `direct_url` flow delivery with outbound subid attribution, AE write, and 302 redirect.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param payload Terminal campaign token payload.
 * @param campaignCfg Terminal campaign configuration.
 * @param selectedFlow Selected flow configuration.
 * @param directUrl Validated external target URL.
 * @param parents Parent transfer selections.
 * @param terminal Terminal flow selection.
 * @param entryCost Cost attributed to the terminal row.
 * @param globalUniqueBit Global uniqueness flag (`0` or `1`).
 * @param kernelRouteContext Kernel A/B observability tags.
 * @param streamUniqueFor Stream uniqueness helper.
 * @param reportDecision Decision callback emitter.
 * @param markDelivered Marks the terminal cap reservation as delivered.
 * @returns 302 redirect `Response`.
 */
export async function deliverDirectUrlFlow(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  selectedFlow: FlowConfig,
  directUrl: string,
  parents: readonly FlowSelectionResult[],
  terminal: FlowSelectionResult,
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  const { state, sourceId, subId, keyword, clickCost, normalizedInput, requestUrl } = ctx;
  const { c, header, t0 } = state;
  const ts = new Date().toISOString();
  const { directToken, outboundSubId } = await signAndEmitDirectToken(ctx, runtime, payload, selectedFlow, ts);
  const workerMs = Math.max(0, Math.round(performance.now() - t0));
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
  const targetUrl = buildOfferRedirectUrl(directUrl, outboundSubId, "subid", outboundParams);
  const routeReadyMs = state.elapsedMs();
  await finalizeDirectOrActionResponse({
    ctx,
    runtime,
    payload,
    flow: selectedFlow,
    parents,
    terminal,
    outboundAction: "direct_redirect",
    httpStatus: 302,
    ts,
    routeReadyMs,
    workerMs,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
    extraContext: { offerUrl: directUrl.slice(0, 512), destinationUrl: targetUrl.slice(0, 512) },
  });
  reportDecision({
    campaignId: payload.campaignId,
    flowId: selectedFlow.flowId,
    landingId: "",
    offerId: "",
    token: directToken,
    type: "redirect",
    url: targetUrl,
  });
  state.mark("pre-redirect");
  markDelivered();
  return c.redirect(targetUrl, 302);
}

function handleNoopAction(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  actionType: "show_404" | "do_nothing",
  actionFlow: FlowConfig,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Response {
  const { state, clickId, privacyCollectionAllowed, recordClickSystemLog } = ctx;
  const { c, t0 } = state;
  if (actionType === "show_404") {
    recordClickSystemLog({
      category: "click_404",
      action: "show_404",
      status: 404,
      error: "Flow action: show_404",
      campaignId: payload.campaignId,
      flowId: actionFlow.flowId,
    });
    reportDecision({
      campaignId: payload.campaignId,
      flowId: actionFlow.flowId,
      landingId: "",
      offerId: "",
      token: null,
      type: "action",
    });
    markDelivered();
    return c.json({ ok: false, status: 404 }, 404);
  }
  recordClickSystemLog({
    category: "click_404",
    action: "do_nothing",
    status: 200,
    error: "Flow action: do_nothing",
    campaignId: payload.campaignId,
    flowId: actionFlow.flowId,
  });
  if (privacyCollectionAllowed) {
    c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
    const kcfCookie = buildFirstPartyClickCookie(clickId, { secure: ctx.requestUrl.protocol === "https:" });
    if (kcfCookie) c.header("Set-Cookie", kcfCookie, { append: true });
  }
  c.header("Server-Timing", `worker;dur=${(performance.now() - t0).toFixed(1)}`);
  reportDecision({
    campaignId: payload.campaignId,
    flowId: actionFlow.flowId,
    landingId: "",
    offerId: "",
    token: null,
    type: "do_nothing",
  });
  markDelivered();
  return c.body(null, 200);
}

/**
 * Handles flow `action` schemas (`show_404`, `do_nothing`, `show_text`, `show_html`).
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param payload Terminal campaign token payload.
 * @param actionType Resolved action type.
 * @param actionFlow Flow owning the action.
 * @param parents Parent transfer selections.
 * @param terminal Terminal flow selection.
 * @param entryCost Cost attributed to the terminal row.
 * @param globalUniqueBit Global uniqueness flag (`0` or `1`).
 * @param kernelRouteContext Kernel A/B observability tags.
 * @param streamUniqueFor Stream uniqueness helper.
 * @param reportDecision Decision callback emitter.
 * @param markDelivered Marks the terminal cap reservation as delivered.
 * @returns Action HTTP `Response`.
 */
export async function deliverActionFlow(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  actionType: "show_404" | "do_nothing" | "show_text" | "show_html",
  actionFlow: FlowConfig,
  parents: readonly FlowSelectionResult[],
  terminal: FlowSelectionResult,
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  if (actionType === "show_404" || actionType === "do_nothing") {
    return handleNoopAction(ctx, payload, actionType, actionFlow, reportDecision, markDelivered);
  }
  const { c, t0 } = ctx.state;
  const ts = new Date().toISOString();
  const workerMs = Math.max(0, Math.round(performance.now() - t0));
  await finalizeDirectOrActionResponse({
    ctx,
    runtime,
    payload,
    flow: actionFlow,
    parents,
    terminal,
    outboundAction: actionType,
    httpStatus: 200,
    ts,
    routeReadyMs: workerMs,
    workerMs,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
    extraContext: {},
  });
  reportDecision({
    campaignId: payload.campaignId,
    flowId: actionFlow.flowId,
    landingId: "",
    offerId: "",
    token: null,
    type: "action",
  });
  markDelivered();
  return actionType === "show_html"
    ? c.html(actionFlow.actionPayload ?? "", 200)
    : c.text(actionFlow.actionPayload ?? "", 200);
}
