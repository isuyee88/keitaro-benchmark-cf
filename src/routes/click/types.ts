/**
 * Shared types and per-request state interfaces for the click hot-path route.
 *
 * @module routes/click/types
 */

import type { Context } from "hono";
import type { Env, Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import type { OfferRecord } from "../../lib/click-legacy-snapshots";
import type { LiveConfig, LiveConfigCacheSource, ObserveConfigCache } from "../../lib/live-config-cache";
import type { AliasBundleTarget, LandingEntryBundleV1 } from "../../lib/landing-entry-bundle";
import type { CapacitySource } from "../../lib/offer-capacity-cache";
import type { IpdbOutcome, IpdbPart, IpdbSource, ObserveIpdbRead } from "../../lib/ip-reputation-lookup";
import type { IpReputation } from "../../../shared/ip-reputation";
import type { BotEvidenceSource } from "../../lib/bot-evidence";
import type { BotSettings } from "../../lib/settings";
import type { DeferTask } from "../../lib/outbound-subid";
import type { ClickAnalyticsRow } from "../../lib/ae";
import type { VisitorBindingRequest, VisitorBindingResult, VisitorBundleStub } from "../../lib/visitor-binding";
import type { FlowCapBatchRequest, FlowCapReleaseRequest, FlowCapResult } from "../../durable/UniqueShard";
import type { FlatSnapshotExports } from "../../lib/ipdb-flat-cache";
import type { UniquenessCookieState } from "../../lib/uniqueness-cookie";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import type { ClickRequestContext } from "../../lib/click-request-context";
import type { NormalizedClickInput } from "../../lib/click-input";
import type { extractDimensions } from "../../lib/dimensions";
import type { loadRuntimeSettings } from "../../lib/runtime-settings";
import type { prefetchIpReputation } from "../../lib/ip-reputation-lookup";

/** Resolved runtime settings snapshot loaded per click. */
export type RuntimeSettings = Awaited<ReturnType<typeof loadRuntimeSettings>>;

/** Handle returned by `prefetchIpReputation`. */
export type PrefetchedIpReputation = ReturnType<typeof prefetchIpReputation>;

/**
 * Summary of a click routing decision emitted to `onDecision` callbacks (Click API / simulate).
 */
export interface ClickDecisionInfo {
  campaignId: string;
  flowId: string;
  landingId: string;
  offerId: string;
  clickId: string;
  token: string | null;
  unique: boolean | null;
  streamUnique: boolean | null;
  globalUnique: boolean | null;
  isBot: boolean;
  cookiesTtlSeconds: number | null;
  type: "redirect" | "landing" | "action" | "do_nothing";
  url?: string;
}

/**
 * Normalized inbound HTTP request attributes passed into {@link executeClick}.
 */
export interface ClickExecutionRequest {
  url: URL;
  headers: Headers;
  cf?: Record<string, unknown>;
  ip?: string;
}

/**
 * Optional hooks and mode flags controlling click execution (public entry, dry-run, callbacks).
 */
export interface ClickExecutionOptions {
  input?: ClickExecutionRequest;
  onDecision?: (decision: ClickDecisionInfo) => void;
  /** Public Campaign IDs resolve their default target on each live routing read. */
  publicCampaignEntry?: boolean;
  /**
   * Admin "Simulate traffic" mode: runs the decision chain without writing AE,
   * consuming uniqueness/flow caps, or persisting click context.
   */
  dryRun?: boolean;
  onReputation?: (reputation: IpReputation) => void;
  /** Pre-fetched 1-hop aggregated R2 bundle for `/c/:alias` landing entries. */
  preloadedBundle?: LandingEntryBundleV1;
  /** Alias metadata used to build & publish the aggregated R2 bundle in `waitUntil` after a cold miss. */
  aliasBundleTarget?: AliasBundleTarget;
}

/** Per-part cache read telemetry map recorded during a single click. */
export type ConfigCacheReads = Partial<
  Record<
    Parameters<ObserveConfigCache>[0],
    { state: Parameters<ObserveConfigCache>[1]; token?: string | null; ms?: number }
  >
>;

/** Mode describing how IP reputation lookup interacted with the 302 hot path. */
export type IpdbWaitMode =
  "disabled" | "background" | "routing" | "bot_enforce" | "bot_enforce_budget" | "routing_and_bot" | "execution";

/** Durable Object stub interface for per-visitor uniqueness, binding, and flow cap operations. */
export type UniqueStub = VisitorBundleStub & {
  selectVisitorFlow(input: VisitorBindingRequest): Promise<VisitorBindingResult>;
  isUnique(
    ip: string,
    ua: string,
    opts?: { ttlMs?: number; bindVisitors?: "s" | "sl" | "slo"; landingId?: string; offerId?: string },
  ): Promise<{ isUnique: boolean; dupe: string }>;
  isUniqueBatch?(
    ip: string,
    ua: string,
    opts?: {
      ttlMs?: number;
      bindVisitors?: "s" | "sl" | "slo";
      landingId?: string;
      offerId?: string;
      flows?: string[];
    },
  ): Promise<{ isUnique: boolean; dupe: string; perFlow: Record<string, boolean> }>;
  markFlowSeen?(flowId: string, ip: string, ua: string, opts?: { ttlMs?: number }): Promise<void>;
  reserveFlowClick?(input: FlowCapBatchRequest): Promise<FlowCapResult>;
  releaseFlowClick?(input: FlowCapReleaseRequest): Promise<{ released: boolean }>;
};

/** Durable Object stub interface for global cross-colo uniqueness checks. */
export type GlobalUniqueShardStub = {
  isUnique(ip: string, ua: string, opts?: { ttlMs?: number }): Promise<{ isUnique: boolean }>;
};

/** Result returned by `UNIQUE_DO.isUniqueBatch`. */
export type UniqueBatchResult = { isUnique: boolean; dupe: string; perFlow: Record<string, boolean> };

/** Result of selecting a flow within a single campaign. */
export interface FlowSelectionResult {
  payload: Ct3TokenPayload;
  campaignCfg: CampaignConfig | null;
  flows: FlowConfig[];
  tokenOffer: OfferRecord | null;
  boundFlow: FlowConfig | undefined;
  selectedFlow: FlowConfig | undefined;
  capReservationId: string | null;
  historyAllowed: boolean;
  kernelRoute: { flagSource: "flagship" | "fallback"; bundleSource: "memo" | "kv" | "compiled" } | null;
}

/** Structured system log entry recorded asynchronously for 404 or blocked clicks. */
export interface ClickSystemLogEntry {
  category: "click_404" | "click_blocked";
  action: string;
  status: number;
  error: string;
  campaignId?: string;
  flowId?: string;
  offerId?: string;
  landingId?: string;
  url?: string;
}

/** Dimensions extracted from User-Agent, Cloudflare geo, URL, and referrer. */
export type ClickDimensions = ReturnType<typeof extractDimensions>;

/** Collection payload assembled for AE and `CLICK_CONTEXT_DO` writes. */
export interface ClickCollectionPayload {
  subIds: string[];
  requestContext: ClickRequestContext;
  ipScore: number;
  context: Record<string, unknown>;
}

/** Per-request memoized bot list/heuristic checks to prevent repeated UA/IP rule scans. */
export interface ClickBotMatchCache {
  likelyBot?: boolean;
  uaListMatch?: boolean;
  ipListMatch?: boolean;
}

/** Mutable per-request execution state shared across click hot-path modules. */
export interface ClickRuntimeState {
  c: Context<{ Bindings: Env }>;
  env: Env;
  input: ClickExecutionRequest;
  options: ClickExecutionOptions;
  header: (name: string) => string;
  hasExecutionCtx: boolean;
  workerExports: FlatSnapshotExports | undefined;
  defer: DeferTask;
  t0: number;
  isolateFirstClick: boolean;
  elapsedMs: () => number;
  cacheBase: string;
  timingOn: boolean;
  mark: (label: string) => void;
  configLoadedMs: number;
  ipdbWaitMs: number;
  ipdbSettledAt: number | undefined;
  ipdbFlatSource: string | undefined;
  ipdbFlatMs: number;
  ipdbFlatStatus: string | undefined;
  carrierWaitMs: number;
  carrierSettledAt: number | undefined;
  ipdbWaitMode: IpdbWaitMode;
  cfgSrc: LiveConfigCacheSource;
  transferConfigSources: LiveConfigCacheSource[];
  configReads: ConfigCacheReads;
  capacityReads: ConfigCacheReads;
  landingReads: ConfigCacheReads;
  transferReads: ConfigCacheReads[];
  observeConfig: (reads: ConfigCacheReads) => ObserveConfigCache | undefined;
  offerCapacitySource: CapacitySource | "inline" | undefined;
  landingSource: "memo" | "cache" | "kv" | "d1" | "in_flight" | "none" | undefined;
  ipdbGeneration: string | undefined;
  ipdbReads: Partial<Record<IpdbPart, Partial<Record<IpdbSource, { outcome: IpdbOutcome; ms?: number }>>>>;
  observeIpdb: ObserveIpdbRead | undefined;
  ipReputationEnabledForClick: boolean;
  needsSyncIpReputationForClick: boolean;
  ipReputationSettled: boolean;
  settledIpReputation: IpReputation | null;
  settledMobileCarrier: string | null;
  pendingRawIpdbTask: Promise<IpReputation | null>;
  pendingRawMobileCarrierTask: Promise<string | null>;
  botSourceBaseForAsync: Omit<BotEvidenceSource, "ipReputationHosting"> | null;
  runtimeBotsForAsync: BotSettings | null;
  botMatchCache: ClickBotMatchCache;
  liveConfigsByCampaign: Map<string, LiveConfig>;
  routingStorageUnavailable: boolean;
  sideEffectControlsMemo: Map<string, Promise<DeliverySideEffectControls>>;
}

/** Uniqueness evaluation state resolved before flow selection. */
export interface ClickUniquenessState {
  unique: boolean;
  streamPerFlow: Record<string, boolean>;
  globalUnique: boolean | null;
  globalUniquePromise: Promise<boolean | null>;
  globalUniqueResolved: boolean;
  resolveGlobalUnique: () => Promise<boolean | null>;
  uniqueStub: UniqueStub | null;
  cookieState: UniquenessCookieState;
  preEvaluatedCookieState: UniquenessCookieState | null;
  shortCircuitedByCookie: boolean;
  ttlMs: number | undefined;
  canCollectClick: boolean;
}

/** Shared context passed into flow selection, traversal, and delivery handlers. */
export interface ClickDecisionContext {
  state: ClickRuntimeState;
  entryPayload: Ct3TokenPayload;
  live: LiveConfig;
  requestUrl: URL;
  ip: string;
  ua: string;
  clickId: string;
  dims: ClickDimensions;
  isBot: boolean;
  isBotFinal: boolean;
  privacyCollectionAllowed: boolean;
  entryHasV2: boolean;
  entryDeliveryControls: DeliverySideEffectControls | null;
  entryStateTier: { tier: "edge" | "tracked" | "exact" };
  entryCampaignCfg: CampaignConfig | null;
  ipClassForRules: string | undefined;
  normalizedInput: NormalizedClickInput;
  flowInput: NormalizedClickInput;
  sourceId: string;
  subId: string;
  keyword: string;
  clickCost: number;
  requestContext: ClickRequestContext;
  collection: ClickCollectionPayload;
  uniqueness: ClickUniquenessState;
  identity: () => ReturnType<typeof import("../../lib/visitor-binding").visitorIdentity>;
  sideEffectControlsFor: (campaignId: string) => Promise<DeliverySideEffectControls>;
  writeClick: (payload: ClickAnalyticsRow & { routeReadyMs?: number }) => void;
  recordClickSystemLog: (entry: ClickSystemLogEntry) => void;
}
