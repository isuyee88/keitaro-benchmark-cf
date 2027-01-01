/**
 * Thin barrel re-exporting ad-platform CAPI conversion dispatch (Meta CAPI / TikTok Events API / GA4 MP).
 *
 * @module lib/capi
 */

export {
  CAPI_CURSOR_KEY,
  CAPI_DEFAULT_DISPATCH_LIMIT,
  CAPI_DEFAULT_WINDOW_HOURS,
  CAPI_MAX_ATTEMPTS,
  CAPI_SETTINGS_KEY,
  CAPI_TIMEOUT_MS,
  DEFAULT_CAPI_CONFIG,
  DEFAULT_PLATFORM_CONFIG,
  FB_DEFAULT_API_VERSION,
  FB_EVENTS_URL,
  GOOGLE_EVENTS_URL,
  REDDIT_EVENTS_URL,
  TIKTOK_EVENTS_URL,
  capiConfigSchema,
  capiPlatformSchema,
  capiSecretEnv,
  capiTokenConfigured,
  parsePlatformInput,
  platformCursor,
  readCapiConfig,
  readCapiCurrency,
  readCapiPlatformCursor,
  saveCapiConfig,
  saveCapiPlatformCursor,
} from "./capi/config";
export {
  isPermanentPayloadError,
  isRetryableCapiStatus,
  parseProviderError,
  runCapiAutoDispatch,
  runCapiDispatch,
  sendCapiBatch,
  sendTestEvent,
} from "./capi/dispatch";
export {
  buildPlatformPayload,
  facebookEventPayload,
  googleEventPayload,
  providerEndpoint,
  redditEventPayload,
  sanitizeSubIds,
  tiktokEventPayload,
  unixSeconds,
} from "./capi/payloads";
export { createD1CapiStore, loadConversionsForDispatch, recentCapiLogs, resolveCapiMoney } from "./capi/store";
export {
  CAPI_PLATFORMS,
  type CapiAttempt,
  type CapiAutoDispatchOptions,
  type CapiConfig,
  type CapiConversionEventInput,
  type CapiEventPayload,
  type CapiPlatform,
  type CapiPlatformConfig,
  type CapiSecretEnv,
  type CapiStore,
  type DispatchOptions,
  type DispatchSummary,
} from "./capi/types";
