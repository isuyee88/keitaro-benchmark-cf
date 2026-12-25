/**
 * @module live-config-cache/shared-blocks
 * @description Single-track `livecfg:v3` shared-block data model, key/URL builders,
 * type guards, and lossless split/hydrate codecs.
 *
 * Splits each ~40 KB monolithic `LiveConfig` into:
 * 1. `GlobalRulesBlockV3` (~35.8 KB `runtimeSettings`, stored ONCE per `version`).
 * 2. `SharedFlowBlockV3` (immutable body for mounted Favourite Flows `isFavourite=true`,
 *    such as Bot-Guard flows shared across many campaigns).
 * 3. `CampaignDecisionBlockV3` (~1.5–3 KB slim per-campaign routing payload).
 *
 * Zero I/O, zero `zod`, fail-closed hydration, 100% lossless round-trip parity with D1 `LiveConfig`.
 */
import type { FlowConfig } from "../flow-config";
import { DEFAULT_CACHE_BASE, type LiveConfig } from "./types";

type NonNullLiveConfig = NonNullable<LiveConfig>;

/** Global shared rules block stored once per `version`. */
export interface GlobalRulesBlockV3 {
  v: 3;
  kind: "global";
  version: string;
  runtimeSettings: NonNullLiveConfig["runtimeSettings"];
}

/** Per-campaign attachment/runtime override fields for a referenced Favourite Flow. */
export interface SharedFlowRefV3 {
  flowId: string;
  flowEpoch: string | null;
  campaignId: string | null;
  isDefault: 0 | 1 | 2;
  state: string;
  weight: number;
  position: number;
  collectClicks?: boolean;
  flowVersionId?: string | null;
  flowDeliveryVersion?: 1 | 2;
}

/** Shared body of a Favourite Flow (`isFavourite === true`), independent of mounting campaign. */
export type SharedFlowBodyV3 = Omit<
  FlowConfig,
  | "campaignId"
  | "isDefault"
  | "state"
  | "weight"
  | "position"
  | "collectClicks"
  | "flowVersionId"
  | "flowDeliveryVersion"
>;

/** Version- and epoch-addressed shared block for a mounted Favourite Flow. */
export interface SharedFlowBlockV3 {
  v: 3;
  kind: "shared_flow";
  flowId: string;
  body: SharedFlowBodyV3;
}

/** Exact flow ordering slot preserving original `LiveConfig.flows` order on hydration. */
export type FlowSlotV3 = { kind: "inline"; index: number } | { kind: "shared"; index: number };

/** Slim per-campaign decision block stored in KV / Cache API / L1 / R2 under `livecfg:v3`. */
export interface CampaignDecisionBlockV3 {
  v: 3;
  kind: "campaign";
  campaign: NonNullLiveConfig["campaign"];
  campaignConfig: NonNullLiveConfig["campaignConfig"];
  flows: FlowConfig[];
  sharedFlowRefs?: SharedFlowRefV3[];
  flowOrder?: FlowSlotV3[];
  sourceAliases: NonNullLiveConfig["sourceAliases"];
  pairedEligibility?: NonNullLiveConfig["pairedEligibility"];
  uncappedOffers?: NonNullLiveConfig["uncappedOffers"];
}

export interface SplitSharedFlowEntryV3 {
  flowId: string;
  flowEpoch: string | null;
  block: SharedFlowBlockV3;
}

export interface SplitLiveConfigResultV3 {
  campaignBlock: CampaignDecisionBlockV3;
  globalBlock: GlobalRulesBlockV3;
  sharedFlows: SplitSharedFlowEntryV3[];
}

// ---------------------------------------------------------------------------
// Key & URL builders (v3 single-track namespace)
// ---------------------------------------------------------------------------

export const globalRulesCacheKey = (version: string): string => `livecfg:v3:global:${version}`;

export const globalRulesApiUrl = (version: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v3/global/${encodeURIComponent(version)}`;

export const globalRulesR2Scope = (version: string): string => `global:${version}`;

export const globalRulesR2ObjectKey = (version: string, token: string): string =>
  `__livecfg/v3/global-${encodeURIComponent(version)}-${token}.json`;

export const sharedFlowMemoKey = (version: string, flowEpoch: string | null, flowId: string): string =>
  flowEpoch ? `${version}:${flowEpoch}:${flowId}` : `${version}:${flowId}`;

export const sharedFlowCacheKey = (version: string, flowEpoch: string | null, flowId: string): string =>
  flowEpoch
    ? `livecfg:v3:shared-flow:${version}:${flowEpoch}:${flowId}`
    : `livecfg:v3:shared-flow:${version}:${flowId}`;

export const sharedFlowApiUrl = (
  version: string,
  flowEpoch: string | null,
  flowId: string,
  base = DEFAULT_CACHE_BASE,
): string =>
  flowEpoch
    ? `${base}/__livecfg/v3/shared-flow/${encodeURIComponent(version)}/${encodeURIComponent(flowEpoch)}/${encodeURIComponent(flowId)}`
    : `${base}/__livecfg/v3/shared-flow/${encodeURIComponent(version)}/${encodeURIComponent(flowId)}`;

export const sharedFlowR2Scope = (version: string, flowEpoch: string | null, flowId: string): string =>
  flowEpoch ? `shared-flow:${version}:${flowEpoch}:${flowId}` : `shared-flow:${version}:${flowId}`;

export const sharedFlowR2ObjectKey = (
  version: string,
  flowEpoch: string | null,
  flowId: string,
  token: string,
): string => {
  const ver = encodeURIComponent(version);
  const fid = encodeURIComponent(flowId);
  return flowEpoch
    ? `__livecfg/v3/shared-flow-${ver}-${encodeURIComponent(flowEpoch)}-${fid}-${token}.json`
    : `__livecfg/v3/shared-flow-${ver}-${fid}-${token}.json`;
};

// ---------------------------------------------------------------------------
// Type guards & parsers (fail-closed)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isGlobalRulesBlockV3(value: unknown): value is GlobalRulesBlockV3 {
  if (!isRecord(value)) return false;
  return (
    value.v === 3 &&
    value.kind === "global" &&
    typeof value.version === "string" &&
    value.version.length > 0 &&
    isRecord(value.runtimeSettings)
  );
}

export function isSharedFlowBlockV3(value: unknown): value is SharedFlowBlockV3 {
  if (!isRecord(value)) return false;
  return (
    value.v === 3 &&
    value.kind === "shared_flow" &&
    typeof value.flowId === "string" &&
    value.flowId.length > 0 &&
    isRecord(value.body) &&
    typeof value.body.flowId === "string"
  );
}

/**
 * Deterministic 128-bit synchronous content hash (32 lowercase hex chars) for
 * content-addressing immutable `SharedFlowBlockV3` payloads without async crypto or KV epoch reads.
 */
export function contentHashV3(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
    h3 = Math.imul(h3 ^ (ch ^ (i * 31)), 0xc2b2ae35);
    h4 = Math.imul(h4 ^ ((ch << 5) ^ i), 0x27d4eb2f);
  }
  const mix = (v: number): string => {
    let x = v >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    x ^= x >>> 16;
    return (x >>> 0).toString(16).padStart(8, "0");
  };
  return `${mix(h1)}${mix(h2)}${mix(h3)}${mix(h4)}`;
}

function hasValidSharedFlowRefOptionals(value: Record<string, unknown>): boolean {
  if (value.collectClicks !== undefined && typeof value.collectClicks !== "boolean") return false;
  if (value.flowVersionId !== undefined && value.flowVersionId !== null && typeof value.flowVersionId !== "string") {
    return false;
  }
  if (value.flowDeliveryVersion !== undefined && value.flowDeliveryVersion !== 1 && value.flowDeliveryVersion !== 2) {
    return false;
  }
  return true;
}

function isSharedFlowRefV3(value: unknown): value is SharedFlowRefV3 {
  if (!isRecord(value)) return false;
  const hasCore =
    typeof value.flowId === "string" &&
    value.flowId.length > 0 &&
    (value.flowEpoch === null || typeof value.flowEpoch === "string") &&
    (value.campaignId === null || typeof value.campaignId === "string") &&
    (value.isDefault === 0 || value.isDefault === 1 || value.isDefault === 2) &&
    typeof value.state === "string" &&
    typeof value.weight === "number" &&
    typeof value.position === "number";
  return hasCore && hasValidSharedFlowRefOptionals(value);
}

function isFlowSlotV3(value: unknown): value is FlowSlotV3 {
  if (!isRecord(value)) return false;
  return (
    (value.kind === "inline" || value.kind === "shared") &&
    typeof value.index === "number" &&
    Number.isInteger(value.index) &&
    value.index >= 0
  );
}

export function isCampaignDecisionBlockV3(value: unknown): value is CampaignDecisionBlockV3 {
  if (!isRecord(value)) return false;
  if (
    value.v !== 3 ||
    value.kind !== "campaign" ||
    !isRecord(value.campaign) ||
    !isRecord(value.campaignConfig) ||
    !Array.isArray(value.flows) ||
    !isRecord(value.sourceAliases)
  ) {
    return false;
  }
  if (value.sharedFlowRefs !== undefined) {
    if (!Array.isArray(value.sharedFlowRefs) || !value.sharedFlowRefs.every(isSharedFlowRefV3)) return false;
  }
  if (value.flowOrder !== undefined) {
    if (!Array.isArray(value.flowOrder) || !value.flowOrder.every(isFlowSlotV3)) return false;
  }
  return true;
}

export function parseCampaignDecisionBlockV3(raw: string | null | undefined): CampaignDecisionBlockV3 | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isCampaignDecisionBlockV3(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseGlobalRulesBlockV3(raw: string | null | undefined): GlobalRulesBlockV3 | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isGlobalRulesBlockV3(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseSharedFlowBlockV3(raw: string | null | undefined): SharedFlowBlockV3 | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSharedFlowBlockV3(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Lossless split & hydrate codecs
// ---------------------------------------------------------------------------

function extractSharedFlow(
  flow: FlowConfig,
  explicitEpoch: string | null | undefined,
): { ref: SharedFlowRefV3; block: SharedFlowBlockV3; flowEpoch: string | null } {
  const { campaignId, isDefault, state, weight, position, collectClicks, flowVersionId, flowDeliveryVersion, ...body } =
    flow;
  const flowEpoch = explicitEpoch !== undefined ? explicitEpoch : contentHashV3(JSON.stringify(body));
  const ref: SharedFlowRefV3 = {
    flowId: flow.flowId,
    flowEpoch,
    campaignId,
    isDefault,
    state,
    weight,
    position,
    ...("collectClicks" in flow && collectClicks !== undefined ? { collectClicks } : {}),
    ...("flowVersionId" in flow && flowVersionId !== undefined ? { flowVersionId } : {}),
    ...("flowDeliveryVersion" in flow && flowDeliveryVersion !== undefined ? { flowDeliveryVersion } : {}),
  };
  return {
    ref,
    flowEpoch,
    block: { v: 3, kind: "shared_flow", flowId: flow.flowId, body },
  };
}

function hydrateSharedFlow(ref: SharedFlowRefV3, block: SharedFlowBlockV3): FlowConfig {
  return {
    ...block.body,
    flowId: ref.flowId,
    campaignId: ref.campaignId,
    isDefault: ref.isDefault,
    state: ref.state,
    weight: ref.weight,
    position: ref.position,
    ...("collectClicks" in ref && ref.collectClicks !== undefined ? { collectClicks: ref.collectClicks } : {}),
    ...("flowVersionId" in ref && ref.flowVersionId !== undefined ? { flowVersionId: ref.flowVersionId } : {}),
    ...("flowDeliveryVersion" in ref && ref.flowDeliveryVersion !== undefined
      ? { flowDeliveryVersion: ref.flowDeliveryVersion }
      : {}),
  };
}

/**
 * Splits a full `LiveConfig` into:
 * - `globalBlock` (`runtimeSettings` shared across all campaigns of the same `version`),
 * - `sharedFlows` (any `flow.isFavourite === true` extracted once per `flowId`),
 * - `campaignBlock` (slim per-campaign decision block).
 */
export function splitLiveConfigV3(
  version: string,
  config: NonNullLiveConfig,
  sharedFlowEpochs?: ReadonlyMap<string, string | null>,
): SplitLiveConfigResultV3 {
  const inlineFlows: FlowConfig[] = [];
  const sharedFlowRefs: SharedFlowRefV3[] = [];
  const sharedFlows: SplitSharedFlowEntryV3[] = [];
  const seenSharedFlowIds = new Set<string>();
  const flowOrder: FlowSlotV3[] = [];

  for (const flow of config.flows) {
    if (flow.isFavourite === true && flow.flowId) {
      const explicitEpoch = sharedFlowEpochs?.has(flow.flowId) ? sharedFlowEpochs.get(flow.flowId) : undefined;
      const { ref, block, flowEpoch } = extractSharedFlow(flow, explicitEpoch);
      flowOrder.push({ kind: "shared", index: sharedFlowRefs.length });
      sharedFlowRefs.push(ref);
      if (!seenSharedFlowIds.has(flow.flowId)) {
        seenSharedFlowIds.add(flow.flowId);
        sharedFlows.push({ flowId: flow.flowId, flowEpoch, block });
      }
    } else {
      flowOrder.push({ kind: "inline", index: inlineFlows.length });
      inlineFlows.push(flow);
    }
  }

  const campaignBlock: CampaignDecisionBlockV3 = {
    v: 3,
    kind: "campaign",
    campaign: config.campaign,
    campaignConfig: config.campaignConfig,
    flows: inlineFlows,
    ...(sharedFlowRefs.length > 0 ? { sharedFlowRefs, flowOrder } : {}),
    sourceAliases: config.sourceAliases,
    ...("pairedEligibility" in config && config.pairedEligibility !== undefined
      ? { pairedEligibility: config.pairedEligibility }
      : {}),
    ...("uncappedOffers" in config && config.uncappedOffers !== undefined
      ? { uncappedOffers: config.uncappedOffers }
      : {}),
  };

  return {
    campaignBlock,
    globalBlock: {
      v: 3,
      kind: "global",
      version,
      runtimeSettings: config.runtimeSettings,
    },
    sharedFlows,
  };
}

function reconstructFlows(
  campaignBlock: CampaignDecisionBlockV3,
  sharedFlowMap: ReadonlyMap<string, SharedFlowBlockV3>,
): FlowConfig[] | null {
  const refs = campaignBlock.sharedFlowRefs;
  if (!refs || refs.length === 0) return campaignBlock.flows;

  const hydratedShared: FlowConfig[] = [];
  for (const ref of refs) {
    const block = sharedFlowMap.get(ref.flowId);
    if (!block) return null;
    hydratedShared.push(hydrateSharedFlow(ref, block));
  }

  const order = campaignBlock.flowOrder;
  if (!order) return [...campaignBlock.flows, ...hydratedShared];
  if (order.length !== campaignBlock.flows.length + hydratedShared.length) return null;

  const reconstructed: FlowConfig[] = [];
  for (const slot of order) {
    const item = slot.kind === "inline" ? campaignBlock.flows[slot.index] : hydratedShared[slot.index];
    if (!item) return null;
    reconstructed.push(item);
  }
  return reconstructed;
}

/**
 * Reconstructs an exact `LiveConfig` from `CampaignDecisionBlockV3` + `GlobalRulesBlockV3`
 * + referenced `SharedFlowBlockV3`s. Fails closed (`null`) if any required block is absent
 * or version-mismatched.
 */
export function hydrateLiveConfigV3(
  campaignBlock: CampaignDecisionBlockV3,
  globalBlock: GlobalRulesBlockV3 | null,
  sharedFlowMap: ReadonlyMap<string, SharedFlowBlockV3> = new Map(),
  expectedVersion?: string,
): LiveConfig | null {
  if (!globalBlock) return null;
  if (expectedVersion !== undefined && globalBlock.version !== expectedVersion) return null;
  const flows = reconstructFlows(campaignBlock, sharedFlowMap);
  if (!flows) return null;

  return {
    campaign: campaignBlock.campaign,
    campaignConfig: campaignBlock.campaignConfig,
    flows,
    runtimeSettings: globalBlock.runtimeSettings,
    sourceAliases: campaignBlock.sourceAliases,
    ...("pairedEligibility" in campaignBlock && campaignBlock.pairedEligibility !== undefined
      ? { pairedEligibility: campaignBlock.pairedEligibility }
      : {}),
    ...("uncappedOffers" in campaignBlock && campaignBlock.uncappedOffers !== undefined
      ? { uncappedOffers: campaignBlock.uncappedOffers }
      : {}),
  } as NonNullLiveConfig;
}
