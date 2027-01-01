/**
 * @module live-config-cache
 * @description Thin re-export barrel for the versioned live click-config and landing HTML
 * edge cache (`src/lib/live-config-cache/*`). Preserves every public import path identically.
 */

export type {
  BumpLiveConfigVersionOptions,
  LandingHtmlLoader,
  LandingHtmlValue,
  LiveConfig,
  LiveConfigBumpCaller,
  LiveConfigCacheSource,
  LiveConfigLoader,
  ObserveConfigCache,
  PrewarmOutcome,
} from "./live-config-cache/types";

export {
  capacityCacheKey,
  landingEpochKey,
  landingHtmlCacheKey,
  liveConfigCacheKey,
  liveConfigEpochKey,
  liveConfigLatestKey,
  liveConfigVersionKey,
  offerEpochKey,
} from "./live-config-cache/types";

export { contentWriteTtlSeconds, liveConfigCacheTtlSeconds } from "./live-config-cache/ttl-and-codecs";

export { resetLiveConfigCacheMemos } from "./live-config-cache/memo-state";

export {
  commitOfferEpoch,
  readCampaignEpoch,
  readLandingEpoch,
  readLiveConfigVersion,
  readOfferEpoch,
  readVersionForInvalidation,
} from "./live-config-cache/selectors";

export { readLiveClickConfigCached } from "./live-config-cache/config-reader";
export { readLiveClickConfigSnapshot } from "./live-config-cache/snapshot-reader";

export { loadLandingHtml, readLandingHtmlCached } from "./live-config-cache/landing-reader";

export {
  bumpLiveConfigVersion,
  prewarmCampaignLiveConfig,
  prewarmCursorKey,
  readPrewarmCursor,
  writePrewarmCursor,
  type PrewarmCampaignLiveConfigOptions,
} from "./live-config-cache/prewarm";

export {
  invalidateConfigForEntities,
  invalidateConfigForEntity,
  invalidateLiveClickConfig,
} from "./live-config-cache/invalidation";

export {
  globalRulesApiUrl,
  globalRulesCacheKey,
  hydrateLiveConfigV3,
  isCampaignDecisionBlockV3,
  isGlobalRulesBlockV3,
  isSharedFlowBlockV3,
  sharedFlowApiUrl,
  sharedFlowCacheKey,
  splitLiveConfigV3,
  type CampaignDecisionBlockV3,
  type FlowSlotV3,
  type GlobalRulesBlockV3,
  type SharedFlowBlockV3,
  type SharedFlowBodyV3,
  type SharedFlowRefV3,
  type SplitLiveConfigResultV3,
} from "./live-config-cache/shared-blocks";
