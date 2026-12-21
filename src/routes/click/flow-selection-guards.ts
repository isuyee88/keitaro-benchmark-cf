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
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import { flowRuntimeUnavailable } from "../../lib/click-legacy-snapshots";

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
