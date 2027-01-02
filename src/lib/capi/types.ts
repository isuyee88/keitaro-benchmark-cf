/**
 * Shared types and platform constants for ad-platform CAPI conversion dispatch.
 *
 * @module lib/capi/types
 */

/** Supported ad-platform CAPI targets. */
export const CAPI_PLATFORMS = ["facebook", "tiktok", "google", "reddit"] as const;

/** Union of supported ad-platform CAPI target identifiers. */
export type CapiPlatform = (typeof CAPI_PLATFORMS)[number];

/** Per-platform CAPI configuration stored in `app_settings`. */
export interface CapiPlatformConfig {
  /** Whether outbound dispatch is enabled for this platform. */
  enabled: boolean;
  /** Facebook Pixel ID / TikTok Pixel Code / GA4 Measurement ID. */
  sourceId: string;
  /** Platform conversion event name (e.g. `Purchase` or `purchase`). */
  eventName: string;
  /** Optional Facebook Test Event Code (non-secret). */
  testEventCode: string;
  /** Maximum `created_at` (ISO8601) successfully dispatched so far. */
  cursor?: string;
  /** Composite cursor tiebreaker: last dispatched `conversion_id` at `cursor`. */
  cursorId?: string;
}

/** Root CAPI configuration object persisted under `app_settings` key `"capi"`. */
export interface CapiConfig {
  schemaVersion: 1;
  facebook: CapiPlatformConfig;
  tiktok: CapiPlatformConfig;
  google: CapiPlatformConfig;
  reddit: CapiPlatformConfig;
}

/** Narrowed Worker environment projection containing CAPI secret tokens and API version. */
export interface CapiSecretEnv {
  FB_CAPI_ACCESS_TOKEN?: string;
  TIKTOK_EVENTS_ACCESS_TOKEN?: string;
  GOOGLE_CAPI_API_SECRET?: string;
  REDDIT_CAPI_ACCESS_TOKEN?: string;
  FB_CAPI_API_VERSION?: string;
}

/** Conversion record enriched with click context for CAPI payload construction. */
export interface CapiConversionEventInput {
  conversionId: string;
  clickId: string;
  campaignId?: string | null;
  offerId?: string | null;
  sourceId?: string | null;
  status?: string | null;
  revenue?: number | null;
  /** ISO-4217 currency matching `revenue` (per-row `account_currency` or `currency`). */
  currency?: string | null;
  createdAt: string;
  /** Sanitized `sub_ids_json` alias map. */
  subIds?: Record<string, string | number>;
  /** Click context identity fields from `conversion_click_context`. */
  clientIp?: string | null;
  clientUserAgent?: string | null;
  eventSourceUrl?: string | null;
  fbclid?: string | null;
  fbc?: string | null;
  fbp?: string | null;
  ttclid?: string | null;
  gclid?: string | null;
  wbraid?: string | null;
  gbraid?: string | null;
  rdtCid?: string | null;
  externalId?: string | null;
  email?: string | null;
  phone?: string | null;
}

/** Serialized platform request body paired with its deduplication event IDs. */
export interface CapiEventPayload {
  raw: unknown;
  eventIds: string[];
}

/** Outcome of a single batched HTTP dispatch attempt to an ad platform. */
export interface CapiAttempt {
  platform: CapiPlatform;
  status: number | null;
  error?: string;
  latencyMs: number;
  attempts: number;
  eventIds: string[];
  ok: boolean;
}

/** Options controlling a `runCapiDispatch` invocation. */
export interface DispatchOptions {
  /** Override window start (ISO8601); defaults to platform cursor or last 24h. */
  since?: string;
  /** Maximum conversions to dispatch (clamped to `1..50`). */
  limit?: number;
  /** Test injection: restrict query to specific conversion IDs (`<= 200`). */
  conversionIds?: string[];
  /** Advance cursor on permanent payload 4xx (400/404/422) to isolate head-of-line poison rows. */
  isolatePermanent4xx?: boolean;
  /** Clock source override. */
  now?: () => number;
  /** Fetch implementation override. */
  fetchImpl?: typeof fetch;
}

/** Summary returned after dispatching CAPI conversions for a single platform. */
export interface DispatchSummary {
  platform: CapiPlatform;
  since: string | null;
  conversions: number;
  attempted: boolean;
  sent: number;
  delivered: boolean;
  /** True when a permanent payload 4xx was dead-lettered and the cursor advanced past it. */
  deadLetter?: boolean;
  status: number | null;
  error?: string;
  latencyMs: number;
}

/** Persistence abstraction for loading conversions, logging attempts, and advancing cursors. */
export interface CapiStore {
  loadConversions(
    sinceIso: string,
    limit: number,
    sinceConversionId?: string | null,
  ): Promise<CapiConversionEventInput[]>;
  log(entry: {
    status: number | null;
    error?: string;
    latencyMs: number;
    attempts: number;
    eventIds: string[];
  }): Promise<void>;
  advanceCursor(platform: CapiPlatform, createdAt: string, conversionId?: string): Promise<void>;
}

/** Injectable options for cron-driven `runCapiAutoDispatch`. */
export interface CapiAutoDispatchOptions {
  /** Test injection: clock source forwarded to `runCapiDispatch`. */
  now?: () => number;
  /** Per-platform dispatch limit forwarded to `runCapiDispatch`. */
  limit?: number;
  /** Test injection: outbound `fetch` implementation. */
  fetchImpl?: typeof fetch;
  /** Test injection: store factory (defaults to `createD1CapiStore`). */
  storeFactory?: (db: D1Database) => CapiStore;
  /** Test injection: single-platform dispatch function (defaults to `runCapiDispatch`). */
  dispatchImpl?: (
    env: CapiSecretEnv,
    platform: CapiPlatform,
    config: CapiConfig,
    currency: string,
    options: DispatchOptions,
    store: CapiStore,
  ) => Promise<DispatchSummary>;
}
