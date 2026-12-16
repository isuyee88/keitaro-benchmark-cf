/**
 * Shared types for Landing delivery runtime entry, continuation, bridge, and side-effect controls.
 *
 * @module lib/landing-delivery/types
 */

import type { CtaDeliveryTokenPayload } from "../cta-token";
import type {
  IndependentDimensions,
  IndependentRuntimeResult,
  IndependentTargetBinding,
  IndependentTargetChoice,
} from "../independent-runtime";
import type { PreloadFetch } from "../landing-preload";
import type { DeferTask } from "../outbound-subid";
import type { FlowDeliveryVersion } from "../runtime-delivery-versions";
import type { Ct3TokenPayload } from "../../types";

/** Target selection payload passed to visitor-binding callbacks during delivery. */
export type DeliveryTargetChoice = IndependentTargetChoice;

/** Callback that resolves or binds a sticky landing/offer pair for a visitor. */
export type DeliveryTargetBinding = IndependentTargetBinding;

/** Common execution context shared by entry and continuation landing delivery inputs. */
export interface DeliveryContext {
  audience: string;
  dimensions: IndependentDimensions;
  captureGeneration: string | null;
  nowMs?: number;
  binding?: DeliveryTargetBinding;
  /** Off-response scheduling for best-effort writes (attribution persistence). */
  defer?: DeferTask;
  /** Dry-run flag guarding attribution DO and progression observation writes. */
  dryRun?: boolean;
  /** Optional custom preload HTML fetcher for unit testing. */
  preloadFetch?: PreloadFetch;
}

/** Input parameters for `prepareDeliveryEntry`. */
export interface DeliveryEntryInput extends DeliveryContext {
  version: FlowDeliveryVersion;
  root: Ct3TokenPayload;
  macros: CtaDeliveryTokenPayload["macros"];
  privacy: boolean;
  collectClicks: boolean;
}

/** Input parameters for `prepareDeliveryContinuation`. */
export interface DeliveryContinuationInput extends DeliveryContext {
  capability: CtaDeliveryTokenPayload;
  transport: "internal" | "external";
}

/** Input parameters for `prepareLandingBridge` (double-meta second hop). */
export interface LandingBridgeInput {
  audience: string;
  capability: CtaDeliveryTokenPayload;
  externalToken: string;
  nowMs?: number;
}

/** Effective privacy, click-observation, and cookie-binding flags for a delivery response. */
export type DeliveryControls = Readonly<{ privacy: boolean; observe: boolean; cookies: boolean }>;

/** Outcome returned by `prepareDeliveryEntry` and `prepareDeliveryContinuation`. */
export type DeliveryRuntimeResult =
  | (Extract<IndependentRuntimeResult, { ok: true }> & { deliveryControls: DeliveryControls })
  | Extract<IndependentRuntimeResult, { ok: false }>;

/** Outcome returned by `prepareLandingBridge`. */
export type LandingBridgeResult =
  { ok: true; response: Response; url: string } | { ok: false; reason: "unavailable" | "storage_unavailable" };

/** Current flow routing and privacy/main settings row loaded from D1 or cache. */
export type CurrentFlow = {
  collect_clicks: number;
  parameters: string | null;
  use_title_as_keyword: number;
  privacy_key: string | null;
  privacy_value: unknown;
  main_key: string | null;
  main_value: unknown;
};

/** Paired landing-to-offer routing entry in a `FlowDeliveryVersion`. */
export type Pair = Extract<FlowDeliveryVersion, { mode: "paired" }>["pairs"][number];

/** Reference to a specific landing and its immutable delivery version. */
export type LandingReference = { landingId: string; landingVersionId: string };

/** Weighted offer candidate reference. */
export type OfferReference = { offerId: string; weight: number; position: number };

/** Internal allocation result produced before building the landing/offer response. */
export type Allocation = {
  landingId: string;
  offerId: string;
  reference?: LandingReference;
  choice: DeliveryTargetChoice;
};

/** Landing HMAC gate metadata loaded from the `landings` table. */
export interface LandingGateMeta {
  gate_enabled?: number | null;
  gate_mode?: string | null;
  gate_ttl_seconds?: number | null;
}

/**
 * Tri-state pre-delivery side-effect authorization result:
 * - `empty`: query succeeded with zero collecting flows (no side-effect authorization).
 * - `ok`: query succeeded with collecting flows.
 * - `partial`: one or more dependency reads failed; caller must degrade conservatively.
 */
export type DeliverySideEffectControls =
  | { status: "empty"; privacy: boolean; cookies: boolean }
  | { status: "ok"; privacy: boolean; cookies: boolean; collectingFlowIds: readonly string[] }
  | { status: "partial"; reason: string };
