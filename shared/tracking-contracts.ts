/**
 * @module shared/tracking-contracts
 * #1955 Phase 1 (revised): Canonical cross-platform attribution & internal event contracts (SSOT).
 *
 * Shared between Worker ingress/egress and Web admin UI.
 */

export const INTERNAL_EVENT_TYPES = [
  "micro_engaged",
  "cta_click",
  "call_intent",
  "call_qualified",
  "conversion_paid",
] as const;

export type InternalEventType = (typeof INTERNAL_EVENT_TYPES)[number];

export const EXTERNAL_CLICK_ID_TYPES = [
  "gclid",
  "wbraid",
  "gbraid",
  "rdt_cid",
  "msclkid",
  "fbclid",
  "ttclid",
  "external_id",
] as const;

export type ExternalClickIdType = (typeof EXTERNAL_CLICK_ID_TYPES)[number];

/** Default extraction priority across Google (web + iOS), Reddit, Bing, Meta, TikTok, and generic aliases. */
export const DEFAULT_CLICK_ID_PARAMS: readonly string[] = [
  "gclid",
  "wbraid",
  "gbraid",
  "rdt_cid",
  "msclkid",
  "fbclid",
  "ttclid",
  "external_id",
  "externalId",
  "ext_id",
];

/** First-Party Click ID cookie name set on `/c/*` ingress to survive in-app browser redirects. */
export const FIRST_PARTY_CID_COOKIE = "__kcf_cid";
export const FIRST_PARTY_CID_MAX_AGE_SEC = 604_800; // 7 days

export type ConsentGrantState = "granted" | "denied" | "unspecified";

/** Google Consent Mode v2 / privacy signal projection carried through attribution context. */
export interface ConsentState {
  adUserData: ConsentGrantState;
  adPersonalization: ConsentGrantState;
}

export interface AttributionMeta {
  ip?: string;
  ua?: string;
  targetingDomainId?: string;
  subid1?: string;
  subId4?: string;
  consent?: ConsentState;
}

export interface CanonicalAttributionContext {
  clickId: string;
  trafficSourceId: string | null;
  extClickId: string | null;
  extIdType: ExternalClickIdType | null;
  attributionMeta: AttributionMeta;
}
