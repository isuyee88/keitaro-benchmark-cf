/**
 * Unified post-selection safety and privacy guards for click flow selection (#1746 C3-4).
 *
 * Ensures both the kernel canary path and the legacy selection path enforce:
 * 1. Runtime availability check (`flowRuntimeUnavailable` -> fail-closed error).
 * 2. Privacy & cookie consent check (`historyAuthorized`) for v2 delivery campaigns.
 *
 * Strictly zero-`zod` and pure (no D1/KV/DO side effects).
 *
 * @module routes/click/flow-selection-guards
 */

import type { FlowConfig } from "../../lib/flow-config";
import type { FlowRecentVisits } from "../../lib/flow-filter-runtime";
import { parseFlowFilters } from "../../../shared/flow-filters";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import { flowRuntimeUnavailable } from "../../lib/click-legacy-snapshots";
import { collectClickSpan } from "../../lib/click-telemetry";
import { resolveBundleEpochFromConfigReads, trySelectFlowWithClickKernelFromKv } from "../../lib/click-kernel-canary";
import type { Ct3TokenPayload } from "../../types";
import type { ClickDecisionContext, ClickUniquenessState, FlowSelectionResult } from "./types";

/**
 * Returns true when any active non-default flow uses a `limit_clicks` filter rule.
 * Canary does not prefetch AE clickCounts, so campaigns using `limit_clicks` must fall back
 * to the legacy path (`loadFlowCountsForCampaign`) instead of silently evaluating `count_unavailable` (#1746 C3-1).
 */
export function hasActiveLimitClicksFlow(flows: readonly FlowConfig[]): boolean {
  return flows.some((flow) => {
    if (flow.state !== "active" || flow.isDefault === 1) return false;
    const parsed = parseFlowFilters(flow.filters);
    return parsed.ok && parsed.config.rows.some((row) => row.type === "limit_clicks" && row.values.length > 0);
  });
}

/** Runs the click-kernel canary selection branch and returns `null` when ineligible or unavailable. */
export async function tryKernelCanarySelection(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  flows: FlowConfig[],
  cookieRecentVisits: FlowRecentVisits | undefined,
  bundleEpoch: string | null | undefined,
): Promise<Pick<FlowSelectionResult, "selectedFlow" | "kernelRoute"> | null> {
  if (hasActiveLimitClicksFlow(flows)) return null;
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
  if (!canary || (canary.selectedFlow && flowRuntimeUnavailable(canary.selectedFlow))) return null;
  collectClickSpan(c, `kernel:canary:${canary.bundleSource}:${canary.flagSource}`, 0);
  return {
    selectedFlow: canary.selectedFlow,
    kernelRoute: { flagSource: canary.flagSource, bundleSource: canary.bundleSource },
  };
}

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

/**
 * Throws when a selected flow is marked runtime-unavailable so neither canary nor legacy
 * branches can bypass availability enforcement.
 */
export function assertSelectedFlowAvailable(flow: FlowConfig | null | undefined): void {
  if (flow && flowRuntimeUnavailable(flow)) throw new Error("Flow unavailable");
}

/**
 * Computes whether click/history collection is allowed after flow selection.
 */
export function resolveHistoryAllowed(
  flow: FlowConfig | null | undefined,
  hasV2: boolean,
  controls: DeliverySideEffectControls | null,
): boolean {
  if (flow?.collectClicks === false) return false;
  return !hasV2 || historyAuthorized(controls, flow ?? undefined);
}

/**
 * Selects the deterministic active default flow sorted by `(position, flowId)`,
 * matching `src/core/click-kernel/evaluator.ts` (#1746 C3-14).
 */
export function selectOrderedDefaultFlow(flows: readonly FlowConfig[]): FlowConfig | undefined {
  return flows
    .filter((f) => f.isDefault === 1 && f.state === "active")
    .sort((a, b) => a.position - b.position || a.flowId.localeCompare(b.flowId))[0];
}
