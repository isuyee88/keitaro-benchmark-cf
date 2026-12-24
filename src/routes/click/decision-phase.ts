/**
 * Terminal decision reporting, parent transfer AE writes, and delivery dispatch.
 *
 * @module routes/click/decision-phase
 */

import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { isClickKernelShadowEnabled, runClickKernelShadowCompare } from "../../lib/click-kernel-shadow";
import { globalUniqueDoEnabled } from "../../lib/env-tuning";
import { parseFlowBotUaPatterns, matchesFlowBotUa } from "../../lib/flow-bot-ua";
import { resolveFlowTarget } from "../../../shared/flow-schema";
import { markSelectedFlowsSeen } from "./uniqueness-cookies";
import { releaseFlowCap } from "./flow-cap";
import { captureClickObservation } from "./context-capture";
import { deliverV2OrIndependentFlow, type ReportDecisionFn, type StreamUniqueBitFn } from "./delivery-v2";
import { resolvePairedLandingOffer } from "./paired-rows";
import { deliverActionFlow, deliverDirectUrlFlow } from "./delivery";
import { deliverStandardOfferOrLanding } from "./delivery-standard";
import type { ClickDecisionContext, ClickDecisionInfo, FlowSelectionResult, RuntimeSettings } from "./types";

function resolveLegacyShadowOutcome(
  type: ClickDecisionInfo["type"],
  selectedFlow: FlowConfig | undefined,
  offerId: string,
): "action" | "direct" | "offer" | "not_found" {
  if (type === "action" || type === "do_nothing") return "action";
  if (selectedFlow?.directUrl) return "direct";
  return offerId ? "offer" : "not_found";
}

function createShadowDecisionReporter(
  ctx: ClickDecisionContext,
  campaignCfg: CampaignConfig | null,
  selectedFlow: FlowConfig | undefined,
  isBotFinal: boolean,
  canaryActive: boolean,
): ReportDecisionFn {
  const { state, entryPayload, live, clickId, privacyCollectionAllowed, uniqueness, normalizedInput } = ctx;
  return (value) => {
    const evaluated = privacyCollectionAllowed && !state.options.dryRun;
    const streamUniqueness =
      evaluated && value.campaignId === entryPayload.campaignId && Boolean(value.flowId)
        ? (uniqueness.streamPerFlow[value.flowId] ?? null)
        : null;
    state.options.onDecision?.({
      ...value,
      clickId,
      unique: evaluated ? uniqueness.unique : null,
      streamUnique: streamUniqueness,
      globalUnique: evaluated ? uniqueness.globalUnique : null,
      isBot: isBotFinal,
      cookiesTtlSeconds: campaignCfg?.cookiesTtl ?? null,
    });
    if (!state.options.dryRun && !canaryActive && isClickKernelShadowEnabled(state.env)) {
      const legacyOutcome = resolveLegacyShadowOutcome(value.type, selectedFlow, value.offerId);
      state.defer(
        Promise.resolve().then(() => {
          runClickKernelShadowCompare({
            campaignId: value.campaignId,
            clickId,
            liveConfig: live,
            input: normalizedInput,
            filterDeps: {
              unique: evaluated ? uniqueness.unique : null,
              env: state.env,
            },
            legacy: {
              outcome: legacyOutcome,
              flowId: value.flowId || null,
              offerId: value.offerId || null,
              landingId: value.landingId || null,
              directUrl: selectedFlow?.directUrl ?? null,
              actionType: selectedFlow?.actionType ?? null,
            },
          });
        }),
      );
    }
  };
}

function writeParentTransferClicks(
  ctx: ClickDecisionContext,
  parents: readonly FlowSelectionResult[],
  globalUniqueBit: number,
  streamUniqueFor: StreamUniqueBitFn,
): FlowSelectionResult[] {
  const { clickId, sourceId, subId, dims, isBot, uniqueness, collection, writeClick } = ctx;
  const observedParents: FlowSelectionResult[] = [];
  if (!uniqueness.canCollectClick) return observedParents;
  for (const [index, parent] of parents.entries()) {
    if (parent.selectedFlow?.collectClicks === false) continue;
    const kr = parent.kernelRoute;
    const krCtx: Record<string, string> = kr
      ? { kernelFlagSource: kr.flagSource, kernelBundleSource: kr.bundleSource }
      : {};
    writeClick({
      ...collection,
      context: { ...collection.context, ...krCtx },
      campaignId: parent.payload.campaignId,
      clickId,
      offerId: "",
      landingId: "",
      flowId: parent.selectedFlow?.flowId ?? "",
      sourceId,
      subId,
      country: dims.country,
      device: isBot ? "bot" : dims.device,
      os: dims.os,
      browser: dims.browser,
      isBot: isBot ? "1" : "0",
      referrer: dims.referrer,
      ts: new Date().toISOString(),
      isUnique: uniqueness.unique ? 1 : 0,
      streamUnique: streamUniqueFor(parent.payload.campaignId, parent.selectedFlow?.flowId),
      globalUnique: globalUniqueBit,
      cost: index === 0 ? ctx.clickCost : 0,
      revenue: 0,
    });
    observedParents.push(parent);
  }
  return observedParents;
}

async function dispatchSchemaTargetDelivery(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  terminal: FlowSelectionResult,
  parents: readonly FlowSelectionResult[],
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  const { payload, campaignCfg, selectedFlow } = terminal;
  const schemaTarget = resolveFlowTarget(selectedFlow ?? {}, ctx.requestUrl.toString());
  let rowOfferId: string | null = null;
  let rowLandingId: string | null = null;
  if (selectedFlow && schemaTarget.mode === "landings") {
    const paired = await resolvePairedLandingOffer(ctx, runtime, payload, campaignCfg, selectedFlow);
    if (!paired.ok) return paired.response;
    rowOfferId = paired.rowOfferId;
    rowLandingId = paired.rowLandingId;
  }
  if (selectedFlow && schemaTarget.mode === "direct") {
    return deliverDirectUrlFlow(
      ctx,
      runtime,
      payload,
      campaignCfg,
      selectedFlow,
      schemaTarget.directUrl,
      parents,
      terminal,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
      reportDecision,
      markDelivered,
    );
  }
  if (selectedFlow && schemaTarget.mode === "action" && schemaTarget.actionType !== "send_to_campaign") {
    return deliverActionFlow(
      ctx,
      runtime,
      payload,
      schemaTarget.actionType,
      selectedFlow,
      parents,
      terminal,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
      reportDecision,
      markDelivered,
    );
  }
  return deliverStandardOfferOrLanding(
    ctx,
    runtime,
    terminal,
    parents,
    rowOfferId,
    rowLandingId,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
    reportDecision,
    markDelivered,
  );
}

async function dispatchTerminalDelivery(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  terminal: FlowSelectionResult,
  parents: readonly FlowSelectionResult[],
  observedParents: readonly FlowSelectionResult[],
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  const { payload, campaignCfg, selectedFlow } = terminal;
  if (selectedFlow && (selectedFlow.flowDeliveryVersion === 2 || selectedFlow.landingOfferMode === "independent")) {
    return deliverV2OrIndependentFlow(
      ctx,
      runtime,
      payload,
      campaignCfg,
      selectedFlow,
      parents,
      observedParents,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
      reportDecision,
      markDelivered,
    );
  }
  return dispatchSchemaTargetDelivery(
    ctx,
    runtime,
    terminal,
    parents,
    entryCost,
    globalUniqueBit,
    kernelRouteContext,
    streamUniqueFor,
    reportDecision,
    markDelivered,
  );
}

function resolveFinalBotAndGlobalUnique(
  ctx: ClickDecisionContext,
  selectedFlow: FlowConfig | undefined,
): Promise<void> | void {
  const { state, isBot, ua, uniqueness } = ctx;
  let isBotFinal = isBot;
  if (!isBotFinal && selectedFlow?.customBotUaPatterns) {
    const flowPatterns = parseFlowBotUaPatterns(selectedFlow.customBotUaPatterns);
    if (flowPatterns.length > 0 && matchesFlowBotUa(ua, flowPatterns)) isBotFinal = true;
  }
  ctx.isBotFinal = isBotFinal;
  if (state.options.onDecision) return uniqueness.resolveGlobalUnique().then(() => undefined);
  if (
    uniqueness.unique &&
    !uniqueness.shortCircuitedByCookie &&
    !uniqueness.globalUniqueResolved &&
    globalUniqueDoEnabled(state.env) &&
    state.env.GLOBAL_UNIQUE_DO
  ) {
    uniqueness.globalUnique = true;
    state.defer(uniqueness.globalUniquePromise.catch(() => null));
  }
  return undefined;
}

/**
 * Executes terminal bot-UA checks, global/stream uniqueness resolution, parent transfer AE writes,
 * and dispatches the selected flow to its terminal delivery builder.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param terminal Terminal flow selection.
 * @param parents Parent transfer selections.
 * @param entryKernelRoute Kernel route info from the entry campaign if canary was active.
 * @returns Terminal HTTP `Response`.
 */
export async function runDecisionAndDeliveryPhase(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  terminal: FlowSelectionResult,
  parents: readonly FlowSelectionResult[],
  entryKernelRoute: FlowSelectionResult["kernelRoute"],
): Promise<Response> {
  const { state, entryPayload, ua, uniqueness } = ctx;
  const { payload, campaignCfg, selectedFlow, kernelRoute } = terminal;
  const activeRoute = kernelRoute ?? entryKernelRoute;
  const kernelRouteContext: Record<string, string> = activeRoute
    ? { kernelFlagSource: activeRoute.flagSource, kernelBundleSource: activeRoute.bundleSource }
    : {};
  let terminalDelivered = false;
  const markDelivered = () => {
    terminalDelivered = true;
  };
  try {
    await resolveFinalBotAndGlobalUnique(ctx, selectedFlow);
    const streamUniqueFor: StreamUniqueBitFn = (campaignId, flowId) =>
      campaignId === entryPayload.campaignId && flowId && uniqueness.streamPerFlow[flowId] !== undefined
        ? uniqueness.streamPerFlow[flowId]
          ? 1
          : 0
        : 0;
    markSelectedFlowsSeen(
      state.c,
      uniqueness,
      entryPayload.campaignId,
      parents,
      payload.campaignId,
      selectedFlow?.flowId,
      ctx.ip,
      ua,
    );
    if (selectedFlow?.flowDeliveryVersion !== 2) {
      state.defer(captureClickObservation(ctx, runtime, selectedFlow, payload.campaignId, parents).catch(() => {}));
    }
    const entryCost = parents.length ? 0 : ctx.clickCost;
    const globalUniqueBit = uniqueness.globalUnique === true ? 1 : 0;
    const reportDecision = createShadowDecisionReporter(
      ctx,
      campaignCfg,
      selectedFlow,
      ctx.isBotFinal,
      Boolean(terminal.kernelRoute),
    );
    const observedParents = writeParentTransferClicks(ctx, parents, globalUniqueBit, streamUniqueFor);
    return await dispatchTerminalDelivery(
      ctx,
      runtime,
      terminal,
      parents,
      observedParents,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
      reportDecision,
      markDelivered,
    );
  } finally {
    if (!terminalDelivered)
      await releaseFlowCap(state, payload.campaignId, selectedFlow?.flowId ?? "", terminal.capReservationId);
  }
}
