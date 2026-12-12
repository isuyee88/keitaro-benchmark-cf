/**
 * src/core/click-kernel/evaluator.ts —— Phase 3 纯函数路由求值器与 0 副作用影子对比器。
 *
 * 硬边界（由 ESLint + backend-gates G3 强制守卫）：
 * - 严禁 import D1 / infra/db / live-click-config / live-config-cache；
 * - 仅消费单键编译快照 `ClickKernelBundle` 与已归一化请求输入 `NormalizedClickInput`；
 * - 复用三值过滤引擎 (`evaluateFlowFilters`) 与确定性 FNV-1a 哈希 (`hash32`)。
 */
import { parseFlowFilters } from "../../../shared/flow-filters";
import type { FlowActionType } from "../../../shared/flow-schema";
import { hash32 } from "../../lib/click-flow-select";
import type { NormalizedClickInput } from "../../lib/click-input";
import { evaluateFlowFilters, type FlowFilterDependencies } from "../../lib/flow-filter-runtime";
import type { ClickKernelBundle, ClickKernelFlow, ClickKernelFlowRow } from "./snapshot";

export interface ClickKernelEvalInput {
  clickId: string;
  input: NormalizedClickInput;
  filterDeps?: FlowFilterDependencies;
  blockedOfferIds?: ReadonlySet<string>;
}

export interface ClickKernelDecision {
  outcome: "offer" | "direct" | "action" | "not_found";
  flowId: string | null;
  offerId: string | null;
  landingId: string | null;
  directUrl: string | null;
  actionType: FlowActionType | null;
  reason: string | null;
}

export interface ShadowComparableDecision {
  outcome: ClickKernelDecision["outcome"];
  flowId: string | null;
  offerId: string | null;
  landingId: string | null;
  directUrl: string | null;
  actionType: FlowActionType | null;
}

export interface ShadowDecisionDiff {
  matched: boolean;
  mismatchedFields: Array<keyof ShadowComparableDecision>;
}

function sortByPosition<T extends { position: number }>(items: readonly T[], idOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => a.position - b.position || idOf(a).localeCompare(idOf(b)));
}

function pickWeightedItem<T extends { weight: number; position: number }>(
  items: readonly T[],
  idOf: (item: T) => string,
  seed: string,
): T | null {
  const active = sortByPosition(
    items.filter((item) => item.weight > 0),
    idOf,
  );
  if (active.length === 0) return null;
  const total = active.reduce((sum, item) => sum + item.weight, 0);
  let r = hash32(seed) % total;
  for (const item of active) {
    if (r < item.weight) return item;
    r -= item.weight;
  }
  return active[active.length - 1];
}

function flowMatches(flow: ClickKernelFlow, evalInput: ClickKernelEvalInput): boolean {
  if (flow.state !== "active") return false;
  if (!flow.filters) return true;
  const parsed = parseFlowFilters(flow.filters);
  if (!parsed.ok) return false;
  return evaluateFlowFilters(parsed.config, evalInput.input, evalInput.filterDeps ?? {}).state === "match";
}

function selectRegularFlow(
  candidates: readonly ClickKernelFlow[],
  rotation: ClickKernelBundle["flowRotation"],
  seed: string,
): ClickKernelFlow | null {
  if (candidates.length === 0) return null;
  const ordered = sortByPosition(candidates, (f) => f.flowId);
  if (rotation === "sequential") return ordered[0];
  if (rotation === "random") return ordered[hash32(seed) % ordered.length];
  return pickWeightedItem(ordered, (f) => f.flowId, seed);
}

function selectFlow(bundle: ClickKernelBundle, evalInput: ClickKernelEvalInput): ClickKernelFlow | null {
  const forced = sortByPosition(
    bundle.flows.filter((f) => f.isDefault === 2 && flowMatches(f, evalInput)),
    (f) => f.flowId,
  );
  if (forced.length > 0) return forced[0];

  const regular = bundle.flows.filter((f) => f.isDefault === 0 && flowMatches(f, evalInput));
  const pickedRegular = selectRegularFlow(regular, bundle.flowRotation, evalInput.clickId);
  if (pickedRegular) return pickedRegular;

  const defaults = sortByPosition(
    bundle.flows.filter((f) => f.isDefault === 1 && f.state === "active"),
    (f) => f.flowId,
  );
  return defaults[0] ?? null;
}

function resolveOfferOutcome(
  bundle: ClickKernelBundle,
  flowId: string | null,
  offerId: string | null,
  landingId: string | null,
  blockedOfferIds?: ReadonlySet<string>,
): ClickKernelDecision {
  if (!offerId) {
    return {
      outcome: "not_found",
      flowId,
      offerId: null,
      landingId,
      directUrl: null,
      actionType: null,
      reason: "no_offer_target",
    };
  }
  if (blockedOfferIds?.has(offerId)) {
    return {
      outcome: "not_found",
      flowId,
      offerId: null,
      landingId,
      directUrl: null,
      actionType: null,
      reason: "offer_blocked",
    };
  }
  const offer = bundle.offers[offerId];
  if (!offer || offer.status !== "active" || offer.capped) {
    return {
      outcome: "not_found",
      flowId,
      offerId: null,
      landingId,
      directUrl: null,
      actionType: null,
      reason: !offer ? "offer_missing" : offer.capped ? "offer_capped" : "offer_inactive",
    };
  }
  return {
    outcome: "offer",
    flowId,
    offerId: offer.offerId,
    landingId,
    directUrl: null,
    actionType: null,
    reason: null,
  };
}

function resolveFlowTarget(
  bundle: ClickKernelBundle,
  flow: ClickKernelFlow,
  evalInput: ClickKernelEvalInput,
): ClickKernelDecision {
  if (flow.directUrl) {
    return {
      outcome: "direct",
      flowId: flow.flowId,
      offerId: null,
      landingId: null,
      directUrl: flow.directUrl,
      actionType: null,
      reason: null,
    };
  }
  if (flow.actionType) {
    return {
      outcome: "action",
      flowId: flow.flowId,
      offerId: null,
      landingId: null,
      directUrl: null,
      actionType: flow.actionType,
      reason: null,
    };
  }

  let offerId = flow.offerId;
  let landingId = flow.landingId;
  if (flow.rows.length > 0) {
    const pickedRow = pickWeightedItem<ClickKernelFlowRow>(
      flow.rows,
      (r) => `${r.position}:${r.offerId ?? ""}:${r.landingId ?? ""}`,
      `${evalInput.clickId}:row`,
    );
    if (pickedRow) {
      offerId = pickedRow.offerId ?? flow.offerId;
      landingId = pickedRow.landingId ?? flow.landingId;
    }
  }
  return resolveOfferOutcome(
    bundle,
    flow.flowId,
    offerId ?? bundle.defaultOfferId,
    landingId,
    evalInput.blockedOfferIds,
  );
}

export function evaluateClickKernel(bundle: ClickKernelBundle, evalInput: ClickKernelEvalInput): ClickKernelDecision {
  if (bundle.state !== "active") {
    return {
      outcome: "not_found",
      flowId: null,
      offerId: null,
      landingId: null,
      directUrl: null,
      actionType: null,
      reason: "campaign_inactive",
    };
  }

  const flow = selectFlow(bundle, evalInput);
  if (!flow) {
    return resolveOfferOutcome(bundle, null, bundle.defaultOfferId, null, evalInput.blockedOfferIds);
  }
  return resolveFlowTarget(bundle, flow, evalInput);
}

const SHADOW_FIELDS: readonly (keyof ShadowComparableDecision)[] = [
  "outcome",
  "flowId",
  "offerId",
  "landingId",
  "directUrl",
  "actionType",
];

export function compareShadowDecision(
  legacy: ShadowComparableDecision,
  shadow: ClickKernelDecision,
): ShadowDecisionDiff {
  const mismatchedFields: Array<keyof ShadowComparableDecision> = [];
  for (const field of SHADOW_FIELDS) {
    if (legacy[field] !== shadow[field]) mismatchedFields.push(field);
  }
  return { matched: mismatchedFields.length === 0, mismatchedFields };
}
