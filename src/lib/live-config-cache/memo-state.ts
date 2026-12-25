/**
 * @module live-config-cache/memo-state
 * @description Isolate-local memo maps, singleflight registries, L1 throttling state,
 * and epoch revision tracking for live-config-cache.
 */
import { resetLiveConfigApiCache } from "../livecfg-cache-store";
import { CachedReader } from "../read-cached";
import {
  MEMO_MAX_ENTRIES,
  type L1RevalidationOutcome,
  type LandingHtmlValue,
  type LiveConfig,
  type ObserveConfigCache,
} from "./types";
import type { GlobalRulesBlockV3, SharedFlowBlockV3 } from "./shared-blocks";

/**
 * 单 isolate 内容 memo：键已含 version+epoch，命中即零 KV/D1 往返。
 * 有界（LRU）、按 env TTL 过期即抛；同 isolate 编辑后由 invalidate/bump 立即失效。
 */
export const liveConfigMemo = new Map<string, { savedAt: number; config: LiveConfig }>();

/** 全局版本 memo：null = 无条目；value 可为 null（版本不可用/缺失）。 */
let versionMemo: { at: number; value: string | null } | null = null;

/** 单 isolate 的 campaign 代次 memo：本轮应使用哪个 epoch token（一致性守卫，秒级刷新）。 */
export const epochMemo = new Map<string, { token: string | null; at: number }>();

/**
 * 单 isolate 的 Landing HTML memo：统一 L0 读 port（TieredCache SWR + 单飞 + telemetry），键含 version(+epoch)。
 * TTL/SWR 按读传参（env 驱动）；`set`/`invalidateAll` 服务写端失效。
 */
export const landingTier = new CachedReader<LandingHtmlValue>({
  ttlMs: 86_400_000,
  swrMs: 0,
  maxEntries: 200,
  layer: "live-config",
});

/** 单 isolate 的 Landing / Offer / SharedFlow 代次 memo（一致性守卫，按 configSelectorMemoMs 刷新，默认 5s）。 */
export const landingEpochMemo = new Map<string, { token: string | null; at: number }>();
export const offerEpochMemo = new Map<string, { token: string | null; at: number }>();

/** 单 isolate 的 v3 全局规则共享块 L0 memo（按 version 索引，全 isolate 所有 Campaign 共享，0ms 命中）。 */
export const globalBlockMemo = new Map<string, { savedAt: number; block: GlobalRulesBlockV3 }>();
/** 单 isolate 的 v3 收藏 Flow 共享块 L0 memo（按 version[:flowHash]:flowId 索引）。 */
export const sharedFlowMemo = new Map<string, { savedAt: number; block: SharedFlowBlockV3 }>();
/** 单 isolate 写端去重表（带时间戳与容量上限，按半 TTL 续期，防过期后无法自愈与无界增长）。 */
export const publishedGlobalVersions = new Map<string, number>();
export const publishedSharedFlows = new Map<string, number>();
export const publishedSharedApiUrls = new Map<string, number>();

/** 单 isolate 冷回源 singleflight：同 key 并发只回源一次（防击穿，削 900ms 尖峰）。 */
export const inFlight = new Map<string, Promise<unknown>>();
/** 内容 memo SWR 后台刷新 singleflight（防惊群，一次过期只后台刷一次）。 */
export const memoSwrRefreshInFlight = new Map<string, Promise<void>>();
/** 选择器 SWR 后台刷新 singleflight（防惊群）。 */
let versionRefreshInFlight: Promise<string | null> | null = null;
export const epochRefreshInFlight = new Map<
  string,
  Promise<{ status: "known"; token: string | null } | { status: "unavailable" }>
>();

/** 本 isolate 的 L1 快照后台重验节流表：campaignId → 上次重验时刻（ms）。 */
export const l1RevalidatedAt = new Map<string, number>();
/** 本 isolate 正在进行的 L1 后台重验（同 campaign 并发点击共享同一任务，避免旧快照回写竞态）。 */
export const l1RevalidationInFlight = new Map<string, Promise<L1RevalidationOutcome>>();
/** 本 isolate 的 L1 续期节流表：campaignId → 上次续期时刻（ms）。 */
export const l1RefreshedAt = new Map<string, number>();

/** 本 isolate 的代次写修订：保存后递增；读/填在 await 前后用它守住"保存后更新"（#630-B1）。 */
let epochRevision = 0;

/**
 * Reads the current isolate-local global version memo entry.
 *
 * @returns Version memo entry or `null` if unset.
 */
export function getVersionMemo(): { at: number; value: string | null } | null {
  return versionMemo;
}

/**
 * Updates the isolate-local global version memo entry.
 *
 * @param next - New version memo entry or `null` to clear.
 */
export function setVersionMemo(next: { at: number; value: string | null } | null): void {
  versionMemo = next;
}

/**
 * Returns the currently active in-flight global version refresh promise, if any.
 *
 * @returns Active promise or `null`.
 */
export function getVersionRefreshInFlight(): Promise<string | null> | null {
  return versionRefreshInFlight;
}

/**
 * Sets or clears the in-flight global version refresh promise.
 *
 * @param next - Promise or `null`.
 */
export function setVersionRefreshInFlight(next: Promise<string | null> | null): void {
  versionRefreshInFlight = next;
}

/**
 * Returns the current isolate-local epoch write revision counter.
 *
 * @returns Monotonic revision integer.
 */
export function getEpochRevision(): number {
  return epochRevision;
}

/**
 * Increments the isolate-local epoch write revision counter after a mutation.
 */
export function bumpEpochRevision(): void {
  epochRevision += 1;
}

/**
 * Clears all content and epoch memos after a global version bump.
 *
 * @param nextVersion - New version token (`string`) or `null` if the KV write failed.
 */
export function clearMemosOnBump(nextVersion: string | null): void {
  versionMemo = { at: Date.now(), value: nextVersion };
  liveConfigMemo.clear();
  globalBlockMemo.clear();
  sharedFlowMemo.clear();
  publishedGlobalVersions.clear();
  publishedSharedFlows.clear();
  publishedSharedApiUrls.clear();
  landingTier.invalidateAll();
  epochMemo.clear();
  landingEpochMemo.clear();
  offerEpochMemo.clear();
}

/** 清理指定 Flow ID 关联的 SharedFlow L0 memo 与写端去重标记（Flow 编辑后强制重发布）。 */
export function clearSharedFlowMemosForIds(flowIds: readonly string[]): void {
  const idSet = new Set(flowIds);
  for (const key of [...sharedFlowMemo.keys()]) {
    const fid = key.slice(key.lastIndexOf(":") + 1);
    if (idSet.has(fid)) sharedFlowMemo.delete(key);
  }
  for (const key of [...publishedSharedFlows.keys()]) {
    const fid = key.slice(key.lastIndexOf(":") + 1);
    if (idSet.has(fid)) publishedSharedFlows.delete(key);
  }
  for (const url of [...publishedSharedApiUrls.keys()]) {
    const fid = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    if (idSet.has(fid)) publishedSharedApiUrls.delete(url);
  }
}

/**
 * Removes all version-scoped memo entries for a specific campaign.
 *
 * @param version - Global config version token.
 * @param campaignId - Campaign identifier.
 */
export function deleteCampaignMemoEntries(version: string, campaignId: string): void {
  const prefix = `${version}:`;
  for (const key of [...liveConfigMemo.keys()]) {
    if (key.startsWith(prefix) && key.endsWith(`:${campaignId}`)) liveConfigMemo.delete(key);
  }
}

/**
 * 测试/运维用：清空全部进程内 memo（隔离单测，不改变写入语义）。
 */
export function resetLiveConfigCacheMemos(): void {
  liveConfigMemo.clear();
  globalBlockMemo.clear();
  sharedFlowMemo.clear();
  publishedGlobalVersions.clear();
  publishedSharedFlows.clear();
  publishedSharedApiUrls.clear();
  landingTier.invalidateAll();
  versionMemo = null;
  epochMemo.clear();
  landingEpochMemo.clear();
  offerEpochMemo.clear();
  l1RevalidatedAt.clear();
  l1RefreshedAt.clear();
  l1RevalidationInFlight.clear();
  versionRefreshInFlight = null;
  epochRefreshInFlight.clear();
  memoSwrRefreshInFlight.clear();
  epochRevision = 0;
  resetLiveConfigApiCache();
}

/**
 * Looks up a config entry in the isolate-local memo, supporting SWR grace windows.
 *
 * @param memoKey - Version- and epoch-scoped memo key.
 * @param ttlMs - Fresh TTL in milliseconds.
 * @param swrMs - Stale-while-revalidate grace window in milliseconds.
 * @param observe - Optional cache observer callback.
 * @returns Hit or stale result, or `null` on miss/expiry.
 */
export function memoGet(
  memoKey: string,
  ttlMs: number,
  swrMs: number,
  observe?: ObserveConfigCache,
): { status: "hit" | "stale"; config: LiveConfig } | null {
  const entry = liveConfigMemo.get(memoKey);
  if (!entry) {
    observe?.("memo", "miss");
    return null;
  }
  const age = Date.now() - entry.savedAt;
  if (age > ttlMs) {
    if (swrMs > 0 && age <= ttlMs + swrMs) {
      // SWR：过期但仍在宽限期内 → 返回旧值，由调用方后台刷新（memo 保留，下次命中）。
      observe?.("memo", "stale");
      return { status: "stale", config: entry.config };
    }
    observe?.("memo", "stale");
    liveConfigMemo.delete(memoKey);
    return null;
  }
  observe?.("memo", "hit");
  return { status: "hit", config: entry.config };
}

/**
 * Stores a config entry in the bounded isolate-local memo (FIFO eviction at {@link MEMO_MAX_ENTRIES}).
 *
 * @param memoKey - Version- and epoch-scoped memo key.
 * @param config - Validated live click config.
 */
export function memoSet(memoKey: string, config: LiveConfig): void {
  liveConfigMemo.set(memoKey, { savedAt: Date.now(), config });
  if (liveConfigMemo.size > MEMO_MAX_ENTRIES) {
    const oldest = liveConfigMemo.keys().next().value;
    if (oldest !== undefined) liveConfigMemo.delete(oldest);
  }
}

/**
 * 无副作用的内容 memo 探测（不记录 observe / 不删除过期条目）；仅用于 0-I/O 快路径命中判定。
 * `stale=true` 表示仍在 SWR 宽限期内——调用方须保持既有「0ms 旧值 + 后台刷新」语义，不经快照路径。
 *
 * @param memoKey - Version- and epoch-scoped memo key.
 * @param ttlMs - Fresh TTL in milliseconds.
 * @param swrMs - Stale-while-revalidate grace window in milliseconds.
 * @returns Config and staleness flag, or `null` if absent or past SWR window.
 */
export function memoPeek(memoKey: string, ttlMs: number, swrMs: number): { config: LiveConfig; stale: boolean } | null {
  const entry = liveConfigMemo.get(memoKey);
  if (!entry) return null;
  const age = Date.now() - entry.savedAt;
  if (age <= ttlMs) return { config: entry.config, stale: false };
  if (swrMs > 0 && age <= ttlMs + swrMs) return { config: entry.config, stale: true };
  return null;
}
