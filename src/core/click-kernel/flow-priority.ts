/**
 * Single-source-of-truth flow priority & rotation engine shared by both the pure
 * `click-kernel` evaluator and `routes/click/flow-selection.ts` (#1746 C3-1 / C3-14).
 *
 * Hard boundary (enforced by ESLint + backend-gates G3): strictly pure, zero D1/KV imports.
 *
 * @module core/click-kernel/flow-priority
 */

import { pickRandomItem, pickWeightedItem, sortByPosition } from "../../lib/click-flow-select";

export type FlowRotationMode = "weighted" | "sequential" | "random";

export interface FlowPriorityCandidate {
  flowId: string;
  state: string;
  isDefault: number;
  position: number;
  weight: number;
}

/** Selects one regular flow according to `rotation` (`sequential` | `random` | `weighted`). */
export function selectRegularFlowByRotation<T extends Pick<FlowPriorityCandidate, "flowId" | "position" | "weight">>(
  candidates: readonly T[],
  rotation: FlowRotationMode | string,
  seed: string,
): T | null {
  if (candidates.length === 0) return null;
  if (rotation === "sequential") return sortByPosition(candidates, (f) => f.flowId)[0] ?? null;
  if (rotation === "random") return pickRandomItem(candidates, (f) => f.flowId, seed);
  return pickWeightedItem(candidates, (f) => f.flowId, seed);
}

/** Picks the highest-priority active forced flow (`isDefault === 2`) ordered by `(position, flowId)`. */
export function selectFirstForcedFlow<T extends Pick<FlowPriorityCandidate, "flowId" | "position" | "isDefault">>(
  activeMatching: readonly T[],
): T | null {
  return (
    sortByPosition(
      activeMatching.filter((f) => f.isDefault === 2),
      (f) => f.flowId,
    )[0] ?? null
  );
}

/** Picks the highest-priority active default flow (`isDefault === 1`) ordered by `(position, flowId)`. */
export function selectFirstDefaultFlow<
  T extends Pick<FlowPriorityCandidate, "flowId" | "position" | "state" | "isDefault">,
>(flows: readonly T[]): T | null {
  return (
    sortByPosition(
      flows.filter((f) => f.isDefault === 1 && f.state === "active"),
      (f) => f.flowId,
    )[0] ?? null
  );
}

/**
 * Canonical Forced (`isDefault=2`) -> Regular (`isDefault=0`, by `rotation`) -> Default (`isDefault=1`)
 * selector shared across both kernel evaluation and route-level flow selection.
 */
export function selectFlowByPriority<T extends FlowPriorityCandidate>(
  activeMatching: readonly T[],
  allFlows: readonly T[],
  rotation: FlowRotationMode | string,
  seed: string,
): T | null {
  const forced = selectFirstForcedFlow(activeMatching);
  if (forced) return forced;

  const regular = activeMatching.filter((f) => f.isDefault === 0);
  const pickedRegular = selectRegularFlowByRotation(regular, rotation, seed);
  if (pickedRegular) return pickedRegular;

  return selectFirstDefaultFlow(allFlows);
}
