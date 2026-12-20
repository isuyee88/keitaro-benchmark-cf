/**
 * Flow filtering, rotation, visitor-binding, and cap-reservation selection logic.
 *
 * @module routes/click/flow-selection
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import { flowRuntimeUnavailable, type OfferRecord } from "../../lib/click-legacy-snapshots";
import { pickRandom, pickWeighted, visitorShardName } from "../../lib/click-flow-select";
import { resolveBundleEpochFromConfigReads, trySelectFlowWithClickKernelFromKv } from "../../lib/click-kernel-canary";
import { fetchFlowClickCounts, ZERO_FLOW_CLICKS, type FlowClickCountMap } from "../../lib/flow-click-counts";
import { matchesNormalizedFlow } from "../../lib/flow-filter-match";
import type { FlowRecentVisits } from "../../lib/flow-filter-runtime";
import { parseFlowFilters } from "../../../shared/flow-filters";
import { bindingTtlSeconds, visitorCookie } from "../../lib/visitor-binding";
import { collectClickSpan, timedClickPhase as timed } from "../../lib/click-telemetry";
import { reserveFlowCap } from "./flow-cap";
import type {
  ClickDecisionContext,
  ClickRuntimeState,
  ClickUniquenessState,
  FlowSelectionResult,
  RuntimeSettings,
  UniqueStub,
} from "./types";

const MAX_CAP_RESELECTIONS = 8;

/**
 * Builds the `FlowRecentVisits` filter input from a parsed `uc` uniqueness cookie state.
 *
 * @param uniqueness Resolved uniqueness state.
 * @returns Active campaign/offer visit timestamps, or `undefined` when no history exists.
 */
export function buildCookieRecentVisits(uniqueness: ClickUniquenessState): FlowRecentVisits | undefined {
  const state = uniqueness.preEvaluatedCookieState ?? uniqueness.cookieState;
  if (!state || (Object.keys(state.c).length === 0 && Object.keys(state.o).length === 0)) return undefined;
  const nowSec = Math.floor(Date.now() / 1000);
  const campaigns: Record<string, number> = {};
  const offers: Record<string, number> = {};
  for (const [k, v] of Object.entries(state.c)) if (v.x > nowSec) campaigns[k] = v.t;
  for (const [k, v] of Object.entries(state.o)) if (v.x > nowSec) offers[k] = v.t;
  return { campaigns, offers };
}

/**
 * Checks whether delivery side-effect controls authorize writing visitor history for a flow.
 *
 * @param controls Delivery side-effect controls for the campaign.
 * @param flow Candidate flow configuration.
 * @returns `true` if history cookies may be written.
 */
export function historyAuthorized(controls: DeliverySideEffectControls | null, flow?: FlowConfig): boolean {
  return (
    controls?.status === "ok" &&
    controls.privacy === true &&
    controls.cookies === true &&
    Boolean(flow) &&
    controls.collectingFlowIds.includes(flow!.flowId)
  );
}

async function tryKernelCanarySelection(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  flows: FlowConfig[],
  tokenOffer: OfferRecord | null,
  boundFlow: FlowConfig | undefined,
  cookieRecentVisits: FlowRecentVisits | undefined,
  bundleEpoch: string | null | undefined,
  capped: ReadonlySet<string>,
): Promise<FlowSelectionResult | null> {
  if (boundFlow || capped.size || payload.flowId) return null;
  const { state, clickId, normalizedInput, uniqueness } = ctx;
  const { env, c, configReads, liveConfigsByCampaign } = state;
  const canary = await trySelectFlowWithClickKernelFromKv({
    env,
    kv: env.DOMAIN_CONFIG_CACHE,
    epoch: bundleEpoch === undefined ? resolveBundleEpochFromConfigReads(configReads) : bundleEpoch,
    campaignId: payload.campaignId,
    clickId,
    liveConfig: liveConfigsByCampaign.get(payload.campaignId) ?? ctx.live,
    input: normalizedInput,
    flows,
    filterDeps: { unique: uniqueness.unique, recentVisits: cookieRecentVisits, env: c.env },
    flagshipContext: {
      host: new URL(c.req.url).hostname,
      country: normalizedInput.values.country?.state === "available" ? normalizedInput.values.country.value : undefined,
    },
  });
  if (!canary) return null;
  if (canary.selectedFlow && flowRuntimeUnavailable(canary.selectedFlow)) return null;
  collectClickSpan(c, `kernel:canary:${canary.bundleSource}:${canary.flagSource}`, 0);
  return {
    payload,
    campaignCfg,
    flows,
    tokenOffer,
    boundFlow,
    selectedFlow: canary.selectedFlow,
    capReservationId: null,
    historyAllowed:
      canary.selectedFlow?.collectClicks !== false && ctx.privacyCollectionAllowed && runtime.main.trackingCookies,
    kernelRoute: { flagSource: canary.flagSource, bundleSource: canary.bundleSource },
  };
}

async function loadFlowCountsForCampaign(
  state: ClickRuntimeState,
  campaignId: string,
  flows: FlowConfig[],
): Promise<FlowClickCountMap | null> {
  const { env, c, hasExecutionCtx } = state;
  const lifetimeFlows = flows
    .filter((flow) => {
      if (flow.state !== "active" || flow.isDefault === 1) return false;
      const parsed = parseFlowFilters(flow.filters);
      return (
        parsed.ok &&
        parsed.config.rows.some((row) => row.type === "limit_clicks" && row.window === "all_time" && row.values.length)
      );
    })
    .map((flow) => ({ flowId: flow.flowId, createdAt: flow.createdAt ?? "" }));
  const hasLimitClicksFlows = flows.some((flow) => {
    if (flow.state !== "active" || flow.isDefault === 1) return false;
    const parsed = parseFlowFilters(flow.filters);
    return parsed.ok && parsed.config.rows.some((row) => row.type === "limit_clicks" && row.values.length);
  });
  if (!hasLimitClicksFlows) return null;
  return fetchFlowClickCounts(env, campaignId, {
    bypassCache: false,
    deadlineMs: hasExecutionCtx ? 60 : 200,
    allowStaleOnFailure: true,
    warnOnFailure: true,
    lifetimeFlows,
    waitUntil: (task) => {
      try {
        c.executionCtx.waitUntil(task);
      } catch {
        /* app.request tests have no execution context; the promise handles its own errors. */
      }
    },
  });
}

function buildEffectiveCountsFn(
  state: ClickRuntimeState,
  rawFlowClickCounts: FlowClickCountMap | null,
  degradedFlowIds: Set<string>,
): (f: FlowConfig) => FlowClickCountMap | null {
  return (f: FlowConfig) => {
    if (rawFlowClickCounts !== null) return rawFlowClickCounts;
    if (!state.env.UNIQUE_DO) return null;
    const parsed = parseFlowFilters(f.filters);
    if (!parsed.ok || parsed.config.mode === "OR") return null;
    const hasIsNot = parsed.config.rows.some(
      (row) => row.type === "limit_clicks" && row.mode === "IS_NOT" && row.values.length > 0,
    );
    if (hasIsNot) return null;
    const hasPos = parsed.config.rows.some(
      (row) => row.type === "limit_clicks" && row.mode !== "IS_NOT" && row.values.length > 0,
    );
    if (!hasPos) return null;
    degradedFlowIds.add(f.flowId);
    return new Map([[f.flowId, ZERO_FLOW_CLICKS]]);
  };
}

function isSideEffectBindingAllowed(sideEffectControls: DeliverySideEffectControls | null): boolean {
  if (!sideEffectControls) return true;
  if (sideEffectControls.status === "partial") return false;
  return sideEffectControls.privacy !== false && sideEffectControls.cookies !== false;
}

function isVisitorBindingEnabled(
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  forcedFlow: FlowConfig | undefined,
  uniqueStub: UniqueStub | null,
  runtime: RuntimeSettings,
  sideEffectControls: DeliverySideEffectControls | null,
  rotation: string,
): boolean {
  const blocked = Boolean(payload.flowId) || Boolean(forcedFlow) || !uniqueStub || !runtime.main.trackingCookies;
  if (blocked || rotation !== "weighted") return false;
  if (!campaignCfg?.bindingGeneration || campaignCfg.campaignId !== payload.campaignId) return false;
  if (!isSideEffectBindingAllowed(sideEffectControls)) return false;
  return campaignCfg.bindVisitors === "s" || campaignCfg.bindVisitors === "sl" || campaignCfg.bindVisitors === "slo";
}

async function resolveVisitorBindingRegular(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig,
  flows: FlowConfig[],
  pickedRegular: FlowConfig | null,
  sideEffectControls: DeliverySideEffectControls | null,
  capped: ReadonlySet<string>,
): Promise<FlowConfig | null> {
  const { state, entryPayload, uniqueness, requestContext, privacyCollectionAllowed, identity } = ctx;
  const { env, c, timingOn } = state;
  const bindingAllowed = (flow: FlowConfig) =>
    flow.flowDeliveryVersion !== 2 ||
    (sideEffectControls?.status === "ok" && sideEffectControls.collectingFlowIds.includes(flow.flowId));
  if (!uniqueness.uniqueStub || !campaignCfg.bindingGeneration || (pickedRegular && !bindingAllowed(pickedRegular))) {
    return pickedRegular;
  }
  if (pickedRegular && flowRuntimeUnavailable(pickedRegular)) throw new Error("Flow unavailable");
  const browser = await identity();
  const ttlSeconds = bindingTtlSeconds(campaignCfg.cookiesTtl);
  const eligible = flows.filter(
    (flow) =>
      flow.campaignId === payload.campaignId &&
      flow.state === "active" &&
      flow.isDefault === 0 &&
      !capped.has(flow.flowId) &&
      bindingAllowed(flow) &&
      !flowRuntimeUnavailable(flow),
  );
  const bindingStub =
    payload.campaignId === entryPayload.campaignId
      ? uniqueness.uniqueStub
      : (env.UNIQUE_DO.get(
          env.UNIQUE_DO.idFromName(
            visitorShardName(payload.campaignId, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE),
          ),
        ) as unknown as UniqueStub);
  const bindingGeneration = campaignCfg.bindingGeneration;
  const result = await timed(timingOn, c, "do-visitor-binding", () =>
    bindingStub.selectVisitorFlow({
      visitorKey: browser.visitorKey,
      generation: bindingGeneration,
      eligibleFlowIds: eligible.map((flow) => flow.flowId),
      newFlowId: pickedRegular?.flowId ?? null,
      ttlSeconds,
    }),
  );
  const chosen = eligible.find((flow) => flow.flowId === result.flowId) ?? null;
  if (chosen && privacyCollectionAllowed) c.header("Set-Cookie", visitorCookie(browser.token), { append: true });
  return chosen;
}

function pickRegularFlow(rotation: string, rotationPool: FlowConfig[], clickId: string): FlowConfig | null {
  if (rotation === "sequential") return rotationPool[0] ?? null;
  if (rotation === "random") return pickRandom(rotationPool, clickId);
  return pickWeighted(rotationPool, clickId);
}

async function loadV2ControlsForSelection(
  ctx: ClickDecisionContext,
  campaignId: string,
  flows: FlowConfig[],
): Promise<{ hasV2: boolean; controls: DeliverySideEffectControls | null }> {
  const hasV2 = flows.some((flow) => flow.flowDeliveryVersion === 2);
  if (!hasV2) return { hasV2: false, controls: null };
  try {
    return { hasV2: true, controls: await ctx.sideEffectControlsFor(campaignId) };
  } catch (error) {
    ctx.state.routingStorageUnavailable = true;
    throw error;
  }
}

async function maybeReserveOrReselect(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  cookieRecentVisits: FlowRecentVisits | undefined,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  flows: FlowConfig[],
  tokenOffer: OfferRecord | null,
  bundleEpoch: string | null | undefined,
  depth: number,
  capped: ReadonlySet<string>,
  boundFlow: FlowConfig | undefined,
  selectedFlow: FlowConfig | undefined,
  degradedFlowIds: ReadonlySet<string>,
): Promise<{ reselect: FlowSelectionResult } | { capReservationId: string | null }> {
  const shouldReserve =
    Boolean(selectedFlow) &&
    selectedFlow !== boundFlow &&
    selectedFlow?.isDefault !== 1 &&
    depth < MAX_CAP_RESELECTIONS &&
    !capped.has(selectedFlow!.flowId);
  if (!shouldReserve || !selectedFlow) return { capReservationId: null };
  const cap = await reserveFlowCap(
    ctx.state,
    payload.campaignId,
    selectedFlow,
    degradedFlowIds.has(selectedFlow.flowId),
  );
  if (cap.reached) {
    return {
      reselect: await selectFlowForCampaign(
        ctx,
        runtime,
        cookieRecentVisits,
        payload,
        campaignCfg,
        flows,
        tokenOffer,
        bundleEpoch,
        depth + 1,
        new Set([...capped, selectedFlow.flowId]),
      ),
    };
  }
  return { capReservationId: cap.reservationId };
}

async function selectTerminalFlowCandidate(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  cookieRecentVisits: FlowRecentVisits | undefined,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  flows: FlowConfig[],
  boundFlow: FlowConfig | undefined,
  capped: ReadonlySet<string>,
  degradedFlowIds: Set<string>,
) {
  const { state, clickId, flowInput, uniqueness } = ctx;
  const rawFlowClickCounts = await loadFlowCountsForCampaign(state, payload.campaignId, flows);
  const effectiveCountsForFlow = buildEffectiveCountsFn(state, rawFlowClickCounts, degradedFlowIds);
  const activeMatching = flows
    .filter(
      (f) =>
        f.state === "active" &&
        f.isDefault !== 1 &&
        !capped.has(f.flowId) &&
        matchesNormalizedFlow(
          f,
          flowInput,
          uniqueness.unique,
          effectiveCountsForFlow(f),
          cookieRecentVisits,
          state.c.env,
        ),
    )
    .sort((a, b) => a.position - b.position || a.flowId.localeCompare(b.flowId));
  const forcedFlow = activeMatching.find((f) => f.isDefault === 2);
  const defaultFlow = flows.find((f) => f.isDefault === 1 && f.state === "active");
  const regulars = activeMatching.filter((f) => f.isDefault === 0);
  const rotation = campaignCfg?.flowRotation ?? "weighted";
  const { hasV2, controls: sideEffectControls } = await loadV2ControlsForSelection(ctx, payload.campaignId, flows);
  const bindingEnabled = isVisitorBindingEnabled(
    payload,
    campaignCfg,
    forcedFlow,
    uniqueness.uniqueStub,
    runtime,
    sideEffectControls,
    rotation,
  );
  const rotationPool = bindingEnabled ? regulars.filter((flow) => flow.campaignId === payload.campaignId) : regulars;
  const pickedRegular = pickRegularFlow(rotation, rotationPool, clickId);
  const selectedRegular =
    bindingEnabled && campaignCfg
      ? await resolveVisitorBindingRegular(ctx, payload, campaignCfg, flows, pickedRegular, sideEffectControls, capped)
      : pickedRegular;
  const selectedFlow =
    (boundFlow?.state === "active" ? boundFlow : undefined) ?? forcedFlow ?? selectedRegular ?? defaultFlow;
  if (selectedFlow && flowRuntimeUnavailable(selectedFlow)) throw new Error("Flow unavailable");
  return { selectedFlow, hasV2, sideEffectControls };
}

/**
 * Selects an active flow for a campaign using Forced → Regular (weighted/sequential/random) → Default order,
 * respecting visitor bindings and atomic flow cap reservations.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param cookieRecentVisits Parsed recent visit timestamps from `uc` cookie.
 * @param payload Campaign token payload.
 * @param campaignCfg Campaign configuration.
 * @param flows Campaign flows.
 * @param tokenOffer Fallback offer from inbound token.
 * @param bundleEpoch Optional config bundle epoch for canary kernel lookup.
 * @param depth Current cap re-selection recursion depth.
 * @param capped Set of flow IDs whose cap was already exhausted in this click.
 * @returns Selected flow, cap reservation receipt, and metadata.
 */
export async function selectFlowForCampaign(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  cookieRecentVisits: FlowRecentVisits | undefined,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  flows: FlowConfig[],
  tokenOffer: OfferRecord | null,
  bundleEpoch?: string | null,
  depth = 0,
  capped: ReadonlySet<string> = new Set(),
): Promise<FlowSelectionResult> {
  const boundFlow = payload.flowId ? flows.find((f) => f.flowId === payload.flowId) : undefined;
  const canaryResult = await tryKernelCanarySelection(
    ctx,
    runtime,
    payload,
    campaignCfg,
    flows,
    tokenOffer,
    boundFlow,
    cookieRecentVisits,
    bundleEpoch,
    capped,
  );
  if (canaryResult) return canaryResult;

  const degradedFlowIds = new Set<string>();
  const { selectedFlow, hasV2, sideEffectControls } = await selectTerminalFlowCandidate(
    ctx,
    runtime,
    cookieRecentVisits,
    payload,
    campaignCfg,
    flows,
    boundFlow,
    capped,
    degradedFlowIds,
  );
  const capResult = await maybeReserveOrReselect(
    ctx,
    runtime,
    cookieRecentVisits,
    payload,
    campaignCfg,
    flows,
    tokenOffer,
    bundleEpoch,
    depth,
    capped,
    boundFlow,
    selectedFlow,
    degradedFlowIds,
  );
  if ("reselect" in capResult) return capResult.reselect;
  return {
    payload,
    campaignCfg,
    flows,
    tokenOffer,
    boundFlow,
    selectedFlow,
    capReservationId: capResult.capReservationId,
    historyAllowed:
      selectedFlow?.collectClicks !== false && (!hasV2 || historyAuthorized(sideEffectControls, selectedFlow)),
    kernelRoute: null,
  };
}
