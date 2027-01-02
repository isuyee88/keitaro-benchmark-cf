/**
 * Asynchronous `CLICK_CONTEXT_DO` observation capture and v2 parent campaign re-authorization.
 *
 * @module routes/click/context-capture
 */

import type { FlowConfig } from "../../lib/flow-config";
import { buildClickContext, captureClickContext } from "../../lib/click-context-store";
import { zeroDoHotPathEnabled } from "../../lib/sticky-binding-cookie";
import { shouldCaptureRawClickContext } from "../../lib/env-tuning";
import { ipReputationContext } from "../../lib/ip-reputation";
import { timedClickPhase as timed } from "../../lib/click-telemetry";
import { resolveFlowTarget } from "../../../shared/flow-schema";
import { DEFAULT_IP_REPUTATION_SETTINGS } from "../../../shared/ip-reputation";
import type { ClickDecisionContext, FlowSelectionResult, RuntimeSettings } from "./types";

async function enrichObservationContext(ctx: ClickDecisionContext, ipdbEnabled: boolean): Promise<void> {
  const { state, collection } = ctx;
  if (!ipdbEnabled || state.ipReputationSettled || !state.hasExecutionCtx) return;
  const [rep, carrier] = await Promise.race([
    Promise.all([state.pendingRawIpdbTask, state.pendingRawMobileCarrierTask]),
    new Promise<[null, null]>((resolve) => setTimeout(() => resolve([null, null]), 3_000)),
  ]);
  if (rep) Object.assign(collection.requestContext, ipReputationContext(rep));
  if (carrier && !collection.requestContext.mobileOperator) collection.requestContext.mobileOperator = carrier;
}

function resolveObservationCampaignIds(
  selectedFlow: FlowConfig | undefined,
  requestUrl: URL,
  terminalCampaignId: string,
  terminalAllowed: boolean,
  parentCampaignIds: readonly string[],
): string[] {
  const target = resolveFlowTarget(selectedFlow ?? {}, requestUrl.toString());
  const capturesTerminal =
    terminalAllowed &&
    selectedFlow?.collectClicks !== false &&
    !(target.mode === "action" && ["show_404", "do_nothing"].includes(target.actionType));
  return [...parentCampaignIds, ...(capturesTerminal ? [terminalCampaignId] : [])];
}

function canCaptureObservation(ctx: ClickDecisionContext, runtime: RuntimeSettings, privacyAllowed: boolean): boolean {
  const { state, entryStateTier } = ctx;
  const { env, options } = state;
  return (
    !options.dryRun &&
    !zeroDoHotPathEnabled(env) &&
    entryStateTier.tier !== "edge" &&
    Boolean(env.CLICK_CONTEXT_DO) &&
    privacyAllowed &&
    Boolean(runtime.privacySnapshotConfirmed)
  );
}

/**
 * Captures raw click context to `CLICK_CONTEXT_DO` when privacy and sampling settings allow.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param selectedFlow Terminal selected flow.
 * @param terminalCampaignId Terminal campaign ID.
 * @param parents Parent transfer selections.
 * @param terminalAllowed Whether terminal campaign context may be captured.
 * @param privacyAllowed Whether privacy settings permit capture.
 * @param parentCampaignIds Authorized parent campaign IDs to attach.
 */
export async function captureClickObservation(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  selectedFlow: FlowConfig | undefined,
  terminalCampaignId: string,
  parents: readonly FlowSelectionResult[],
  terminalAllowed = true,
  privacyAllowed = ctx.privacyCollectionAllowed,
  parentCampaignIds: readonly string[] = parents
    .filter((parent) => parent.selectedFlow?.collectClicks !== false)
    .map((parent) => parent.payload.campaignId),
): Promise<void> {
  const { state, clickId, requestUrl, dims, isBot, collection } = ctx;
  const { env, c, input, timingOn } = state;
  if (!canCaptureObservation(ctx, runtime, privacyAllowed)) {
    return;
  }
  if (!shouldCaptureRawClickContext(env, clickId)) return;
  const campaignIds = resolveObservationCampaignIds(
    selectedFlow,
    requestUrl,
    terminalCampaignId,
    terminalAllowed,
    parentCampaignIds,
  );
  if (!campaignIds.length) return;

  const ipReputationSettings = runtime.ipReputation ?? DEFAULT_IP_REPUTATION_SETTINGS;
  let status = "unavailable";
  try {
    await enrichObservationContext(ctx, ipReputationSettings.enabled);
    const observation = await buildClickContext({
      clickId,
      campaignIds,
      capturedAt: new Date().toISOString(),
      network: collection.requestContext,
      client: collection.context,
      subIds: collection.subIds,
      dimensions: {
        country: dims.country,
        device: isBot ? "bot" : dims.device,
        os: dims.os,
        browser: dims.browser,
        referrer: dims.referrer,
        isBot,
      },
      rawCf: input.cf,
    });
    status = (await timed(timingOn, c, "click-context", () => captureClickContext(env, observation))).status;
  } catch {
    /* Invalid/oversize context never breaks the existing click response. */
  }
  collection.context = { ...collection.context, clickContextStatus: status };
  if (status !== "captured") console.warn({ event: "click-context-capture", status });
}

/**
 * Re-authorizes parent campaign IDs against primary side-effect controls for v2 delivery.
 *
 * @param ctx Shared click decision context.
 * @param observedParents Parent selections that emitted AE rows.
 * @returns Authorized parent campaign IDs, or `null` on partial/denied authorization.
 */
export async function loadCurrentParentCampaignIds(
  ctx: ClickDecisionContext,
  observedParents: readonly FlowSelectionResult[],
): Promise<readonly string[] | null> {
  try {
    let campaignIds: readonly string[] = [];
    for (const parent of observedParents) {
      const controls = await ctx.sideEffectControlsFor(parent.payload.campaignId);
      if (controls.status === "partial") return null;
      if (controls.status === "empty") continue;
      if (!controls.privacy) return null;
      if (parent.selectedFlow && controls.collectingFlowIds.includes(parent.selectedFlow.flowId)) {
        campaignIds = [...campaignIds, parent.payload.campaignId];
      }
    }
    return campaignIds;
  } catch {
    return null;
  }
}

/**
 * Captures parent-only raw click context when a v2 flow fails before terminal delivery.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param selectedFlow Terminal selected flow.
 * @param terminalCampaignId Terminal campaign ID.
 * @param parents Parent transfer selections.
 * @param observedParents Parent selections that emitted AE rows.
 */
export async function captureFailedDeliveryParents(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  selectedFlow: FlowConfig | undefined,
  terminalCampaignId: string,
  parents: readonly FlowSelectionResult[],
  observedParents: readonly FlowSelectionResult[],
): Promise<void> {
  const { state } = ctx;
  const { env, c, options, timingOn } = state;
  if (
    selectedFlow?.flowDeliveryVersion !== 2 ||
    options.dryRun ||
    !env.CLICK_CONTEXT_DO ||
    !runtime.privacySnapshotConfirmed ||
    !observedParents.length
  ) {
    return;
  }
  const campaignIds = await timed(timingOn, c, "parent-campaigns", () =>
    loadCurrentParentCampaignIds(ctx, observedParents),
  );
  if (campaignIds) {
    await timed(timingOn, c, "capture-context", () =>
      captureClickObservation(ctx, runtime, selectedFlow, terminalCampaignId, parents, false, true, campaignIds),
    );
  }
}
