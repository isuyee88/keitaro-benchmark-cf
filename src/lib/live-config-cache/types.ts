/**
 * @module live-config-cache/types
 * @description Shared types, constants, KV binding accessor, and cache key/URL builders
 * for the versioned live click-config and landing HTML edge cache.
 */
import type { D1Database } from "@cloudflare/workers-types";
import type { HotPathReadMode } from "../../infra/db";
import type { Env } from "../../types";
import type { loadLiveClickConfig } from "../live-click-config";

/** loadLiveClickConfig 的完整返回形状（含 null=不可用）。 */
export type LiveConfig = Awaited<ReturnType<typeof loadLiveClickConfig>>;

/** loadLandingHtml 的返回形状（等价原 click.ts 私有实现）。 */
export interface LandingHtmlValue {
  available: boolean;
  html: string | null;
}

/** 缓存命中/回源来源：memo=进程内、l1=colo-local 快照、cache=Cache API、kv=KV、d1=回源 D1。 */
export type LiveConfigCacheSource = "memo" | "l1" | "cache" | "kv" | "d1";

/** Internal cache read state reported to selector and tier observers. */
export type CacheReadState = "memo" | "stale" | "kv" | "in_flight" | "l1" | "hit" | "miss" | "error" | "unbound";

/** Callback for observing version or epoch selector reads. */
export type ObserveSelector = (source: CacheReadState, token: string | null, ms?: number) => void;

/** Callback for observing multi-tier live-config cache lookups. */
export type ObserveConfigCache = (
  part: "version" | "epoch" | "epoch_recheck" | "memo" | "l1" | "cache_api" | "kv" | "d1",
  state: CacheReadState,
  token?: string | null,
  ms?: number,
) => void;

/** Loader signature for fetching a campaign's live click configuration from D1. */
export type LiveConfigLoader = (
  database: D1Database,
  campaignId: string,
  readMode: HotPathReadMode,
) => Promise<LiveConfig>;

/** Loader signature for fetching a landing page's HTML payload. */
export type LandingHtmlLoader = (env: Env, landingId: string) => Promise<LandingHtmlValue | null>;

/** Minimal KV namespace interface supporting optional `cacheTtl` on reads. */
export interface LiveConfigCache {
  get(key: string, opts?: { cacheTtl?: number }): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Extracts the `DOMAIN_CONFIG_CACHE` KV binding from the Worker environment.
 *
 * @param env - Worker environment bindings.
 * @returns The KV namespace interface if bound, or `null`.
 */
export const kv = (env: Env): LiveConfigCache | null =>
  (env.DOMAIN_CONFIG_CACHE as unknown as LiveConfigCache | undefined) ?? null;

/** Global config version KV key. */
export const liveConfigVersionKey = "livecfg:v1:version";

/**
 * Builds the versioned KV cache key for a campaign's live click config.
 *
 * @param version - Global config version token.
 * @param campaignId - Campaign identifier.
 * @returns Versioned KV key string.
 */
export const liveConfigCacheKey = (version: string, campaignId: string): string =>
  `livecfg:v3:${version}:${campaignId}`;

/**
 * Phase 3 单键稳定快照 KV 键：冷 colo 1 次 KV 读直接拿到 `{version, token, config}`（v3 瘦 CampaignDecisionBlockV3）。
 *
 * @param campaignId - Campaign identifier.
 * @returns Latest snapshot KV key string.
 */
export const liveConfigLatestKey = (campaignId: string): string => `livecfg:v3:latest:${campaignId}`;

/**
 * Builds the versioned KV cache key for a landing page's HTML payload.
 *
 * @param version - Global config version token.
 * @param landingId - Landing page identifier.
 * @returns Versioned landing HTML KV key string.
 */
export const landingHtmlCacheKey = (version: string, landingId: string): string =>
  `livecfg:v2:${version}:landing:${landingId}`;

/**
 * #perf 容量判定缓存键（由 offer-capacity-cache 使用）。放在本模块是因为 `livecfg:v2:` 命名空间
 * 与失效逻辑都归这里；键类型显式分段，避免和 campaign id / `landing:` 前缀混淆。
 *
 * @param version - Global config version token.
 * @param offerId - Offer identifier.
 * @returns Versioned capacity KV key string.
 */
export const capacityCacheKey = (version: string, offerId: string): string => `livecfg:v2:${version}:cap:${offerId}`;

/**
 * Builds the KV key for a landing page's targeted invalidation epoch token.
 *
 * @param landingId - Landing page identifier.
 * @returns Landing epoch KV key string.
 */
export const landingEpochKey = (landingId: string): string => `livecfg:v1:landing-epoch:${landingId}`;

/**
 * Builds the KV key for an offer's targeted invalidation epoch token.
 *
 * @param offerId - Offer identifier.
 * @returns Offer epoch KV key string.
 */
export const offerEpochKey = (offerId: string): string => `livecfg:v1:offer-epoch:${offerId}`;

/**
 * #630 按 Campaign 的失效代次（KV，**持久**：不设 TTL，标记不能因到期回退旧键）。
 *
 * @param campaignId - Campaign identifier.
 * @returns Campaign epoch KV key string.
 */
export const liveConfigEpochKey = (campaignId: string): string => `livecfg:v1:epoch:${campaignId}`;

/** Fallback internal origin for Workers Cache API synthetic URLs. */
export const DEFAULT_CACHE_BASE = "https://livecfg.internal";

/** Default config cache TTL in seconds when `CLICK_CONFIG_CACHE_TTL` is unset or invalid. */
export const DEFAULT_TTL_SECONDS = 300;

/** Maximum allowed config cache TTL in seconds (24 hours). */
export const MAX_TTL_SECONDS = 86_400;

/** Maximum number of entries retained in the isolate-local config memo map. */
export const MEMO_MAX_ENTRIES = 200;

/** 定向失效上限：唯一 Campaign 达到该值即视为溢出（保守回退）。 */
export const MAX_TARGETED = 200;

/** Network 候选语义上限（LIMIT 51 sentinel 的完好边界）。 */
export const NETWORK_OFFER_BATCH = 50;

/**
 * Builds the Cache API synthetic URL for a versioned campaign config.
 *
 * @param version - Global config version token.
 * @param campaignId - Campaign identifier.
 * @param base - Optional zone origin base URL.
 * @returns Synthetic Cache API URL.
 */
export const configApiUrl = (version: string, campaignId: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v3/${version}/${campaignId}`;

/**
 * Builds the Cache API synthetic URL for a versioned landing HTML entry.
 *
 * @param version - Global config version token.
 * @param landingId - Landing page identifier.
 * @param base - Optional zone origin base URL.
 * @returns Synthetic Cache API URL.
 */
export const landingApiUrl = (version: string, landingId: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v2/${version}/landing/${landingId}`;

/**
 * Builds epoch-scoped memo and KV keys for a campaign config.
 *
 * @param version - Global config version token.
 * @param token - Campaign epoch token, or `null` when unbumped.
 * @param campaignId - Campaign identifier.
 * @returns Object containing `memoKey` and `kvKey`.
 */
export function epochScopedNames(
  version: string,
  token: string | null,
  campaignId: string,
): { memoKey: string; kvKey: string } {
  return token
    ? { memoKey: `${version}:${token}:${campaignId}`, kvKey: `livecfg:v3:${version}:${token}:${campaignId}` }
    : { memoKey: `${version}:${campaignId}`, kvKey: liveConfigCacheKey(version, campaignId) };
}

/**
 * Builds the epoch-scoped Cache API URL for a campaign config.
 *
 * @param version - Global config version token.
 * @param token - Campaign epoch token, or `null` when unbumped.
 * @param campaignId - Campaign identifier.
 * @param base - Optional zone origin base URL.
 * @returns Synthetic Cache API URL.
 */
export function epochScopedApiUrl(version: string, token: string | null, campaignId: string, base?: string): string {
  return token
    ? `${base ?? DEFAULT_CACHE_BASE}/__livecfg/v3/${version}/${token}/${campaignId}`
    : configApiUrl(version, campaignId, base);
}

/** 全局版本 bump 的稳定调用方枚举（结构化日志用；禁止原始错误/token/参数）。 */
export type LiveConfigBumpCaller =
  | "admin"
  | "archive"
  | "dev_fixture"
  | "flow_drafts"
  | "flow_favourites"
  | "invalidation"
  | "offer_sync"
  | "settings"
  | "v1"
  | "unknown";

/** bumpLiveConfigVersion 可选日志上下文：caller 为调用方稳定枚举，reason 为稳定阶段/原因枚举。 */
export interface BumpLiveConfigVersionOptions {
  caller?: string;
  reason?: string;
}

/** #719 P1：把后台写回绑定到响应生命周期（路由的 executionCtx.waitUntil），避免响应返回后被取消。 */
export type DeferTask = (task: Promise<unknown>) => void;

/** 后台重验结果：unchanged/unavailable 才允许调用方续期/补写旧快照；changed 由重验自己完成替换或保留删除。 */
export type L1RevalidationOutcome = "unchanged" | "unavailable" | "changed";

/** 预热结果三态：written=已写入全部缓存层；unavailable=选择器/存储不可用或无配置；failed=回源或写入抛错。 */
export type PrewarmOutcome = "written" | "unavailable" | "failed";

/** Arguments passed to `fillConfigCache` when populating cache tiers after a D1 load. */
export interface FillConfigArgs {
  env: Env;
  version: string;
  token: string | null;
  campaignId: string;
  memoKey: string;
  apiUrl: string;
  kvKey: string;
  cacheBase?: string;
  config: LiveConfig;
  revisionAtFill: number;
  defer?: DeferTask;
}

/** Result of resolving campaigns affected by an entity mutation. */
export type AffectedSet = { status: "complete"; ids: string[] } | { status: "incomplete"; stage: string };

/** Result of a D1 reference query during targeted invalidation. */
export type ReadRows = { ok: true; rows: string[] } | { ok: false };
