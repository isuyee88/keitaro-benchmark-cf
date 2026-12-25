/**
 * @module live-config-cache/shared-blocks-store
 * @description Multi-tier reader/writer for `livecfg:v3` shared blocks (`GlobalRulesBlockV3`
 * and content-addressed `SharedFlowBlockV3`) with isolate L0 memos, read/write singleflight,
 * half-TTL publish deduplication with self-healing on read misses, and `waitUntil`-bound backfills.
 */
import type { Env } from "../../types";
import { contentKvCacheTtlSeconds } from "../env-tuning";
import {
  fetchTieredSharedBlockJson,
  GLOBAL_RULES_LATEST_R2_SCOPE,
  globalRulesLatestR2ObjectKey,
} from "../livecfg-serve-fetch";
import {
  liveConfigServeToken,
  publishLiveConfigTieredJson,
  resolveLiveConfigTieredOrigin,
} from "../livecfg-serve-token";
import {
  globalBlockMemo,
  inFlight,
  publishedGlobalVersions,
  publishedSharedApiUrls,
  publishedSharedFlows,
  sharedFlowMemo,
} from "./memo-state";
import {
  globalRulesApiUrl,
  globalRulesCacheKey,
  globalRulesR2ObjectKey,
  globalRulesR2Scope,
  hydrateLiveConfigV3,
  isGlobalRulesBlockV3,
  isSharedFlowBlockV3,
  parseGlobalRulesBlockV3,
  parseSharedFlowBlockV3,
  sharedFlowApiUrl,
  sharedFlowCacheKey,
  sharedFlowMemoKey,
  sharedFlowR2ObjectKey,
  sharedFlowR2Scope,
  splitLiveConfigV3,
  type CampaignDecisionBlockV3,
  type GlobalRulesBlockV3,
  type SharedFlowBlockV3,
  type SplitSharedFlowEntryV3,
} from "./shared-blocks";
import { contentWriteTtlSeconds, liveConfigCacheTtlSeconds, readApiJson, writeApiJson } from "./ttl-and-codecs";
import { kv, type DeferTask, type LiveConfig } from "./types";

const GLOBAL_MEMO_MAX = 8;
const SHARED_FLOW_MEMO_MAX = 200;
const API_URL_DEDUP_MAX = 400;

function memoGetBounded<T>(map: Map<string, { savedAt: number; block: T }>, key: string, ttlMs: number): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > ttlMs) {
    map.delete(key);
    return null;
  }
  return entry.block;
}

function memoSetBounded<T>(
  map: Map<string, { savedAt: number; block: T }>,
  key: string,
  block: T,
  maxEntries: number,
): void {
  map.set(key, { savedAt: Date.now(), block });
  if (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function isPublishedFresh(map: Map<string, number>, key: string, renewWindowMs: number): boolean {
  const publishedAt = map.get(key);
  if (publishedAt === undefined) return false;
  if (Date.now() - publishedAt < renewWindowMs) return true;
  map.delete(key);
  return false;
}

function markPublished(map: Map<string, number>, key: string, maxEntries: number): void {
  map.set(key, Date.now());
  if (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

async function singleflight<T>(key: string, load: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const p = load();
  inFlight.set(key, p);
  void p.finally(() => {
    if (inFlight.get(key) === p) inFlight.delete(key);
  });
  return p;
}

function scheduleBackfill(task: Promise<unknown>, defer?: DeferTask): void {
  const safe = task.catch(() => {});
  if (defer) defer(safe);
  else void safe;
}

function externalRenewWindowMs(env: Env): number {
  return Math.min(liveConfigCacheTtlSeconds(env), contentWriteTtlSeconds(env)) * 500;
}

/** Returns true when `GlobalRulesBlockV3` and all referenced `SharedFlowBlockV3`s are already freshly published. */
export function areSharedBlocksPublishedFresh(
  env: Env,
  version: string,
  sharedFlows: readonly SplitSharedFlowEntryV3[],
): boolean {
  const renewMs = externalRenewWindowMs(env);
  if (!isPublishedFresh(publishedGlobalVersions, version, renewMs)) return false;
  for (const entry of sharedFlows) {
    const mKey = sharedFlowMemoKey(version, entry.flowEpoch, entry.flowId);
    if (!isPublishedFresh(publishedSharedFlows, mKey, renewMs)) return false;
  }
  return true;
}

async function publishApiCacheOnce(apiUrl: string, block: unknown, ttlSeconds: number): Promise<void> {
  if (isPublishedFresh(publishedSharedApiUrls, apiUrl, ttlSeconds * 500)) return;
  await singleflight(`v3:pub:api:${apiUrl}`, async () => {
    if (isPublishedFresh(publishedSharedApiUrls, apiUrl, ttlSeconds * 500)) return;
    await writeApiJson(apiUrl, block, ttlSeconds).catch(() => {});
    markPublished(publishedSharedApiUrls, apiUrl, API_URL_DEDUP_MAX);
  });
}

async function putExternalSharedBlock(
  env: Env,
  kvKey: string,
  r2Scope: string,
  r2KeyFn: (token: string) => string,
  block: unknown,
): Promise<boolean> {
  const cache = kv(env);
  const kvTtlSeconds = contentWriteTtlSeconds(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const hasTieredOrigin = Boolean(resolveLiveConfigTieredOrigin(env));
  let attempted = false;
  let kvOk = true;
  let r2Ok = true;
  const tasks: Promise<unknown>[] = [];

  if (cache && typeof cache.put === "function") {
    attempted = true;
    tasks.push(
      cache.put(kvKey, JSON.stringify(block), { expirationTtl: kvTtlSeconds }).catch(() => {
        kvOk = false;
      }),
    );
  }
  if (secret) {
    attempted = true;
    tasks.push(
      liveConfigServeToken(secret, r2Scope)
        .then((tok) => publishLiveConfigTieredJson(env, r2KeyFn(tok), block))
        .then((ok) => {
          if (hasTieredOrigin && !ok) r2Ok = false;
        })
        .catch(() => {
          if (hasTieredOrigin) r2Ok = false;
        }),
    );
  }
  await Promise.all(tasks);
  return attempted && kvOk && r2Ok;
}

async function publishGlobalBlockOnce(
  env: Env,
  version: string,
  block: GlobalRulesBlockV3,
  cacheBase: string | undefined,
): Promise<void> {
  memoSetBounded(globalBlockMemo, version, block, GLOBAL_MEMO_MAX);
  // GlobalRulesBlockV3 is keyed by immutable `version`; keep in colo-local Cache API for 24h
  // (contentWriteTtlSeconds) instead of 5m so warm-colo L1 hits never re-fetch global rules.
  const ttlSeconds = contentWriteTtlSeconds(env);
  const apiUrl = globalRulesApiUrl(version, cacheBase);
  const renewMs = externalRenewWindowMs(env);

  const apiTask = publishApiCacheOnce(apiUrl, block, ttlSeconds);
  const extTask = isPublishedFresh(publishedGlobalVersions, version, renewMs)
    ? Promise.resolve()
    : singleflight(`v3:pub:global:${version}`, async () => {
        if (isPublishedFresh(publishedGlobalVersions, version, renewMs)) return;
        const ok = await putExternalSharedBlock(
          env,
          globalRulesCacheKey(version),
          globalRulesR2Scope(version),
          (tok) => globalRulesR2ObjectKey(version, tok),
          block,
        );
        const secret = env.CLICK_TOKEN_SECRET?.trim();
        if (secret) {
          await liveConfigServeToken(secret, GLOBAL_RULES_LATEST_R2_SCOPE)
            .then((tok) => publishLiveConfigTieredJson(env, globalRulesLatestR2ObjectKey(tok), block))
            .catch(() => false);
        }
        if (ok) markPublished(publishedGlobalVersions, version, GLOBAL_MEMO_MAX);
      });
  await Promise.all([apiTask, extTask]);
}

/** Seeds isolate L0 memo and schedules 24h colo-local Cache API backfill for a version-verified global block. */
export function seedGlobalRulesBlockV3(
  env: Env,
  block: GlobalRulesBlockV3,
  cacheBase: string | undefined,
  defer?: DeferTask,
): void {
  memoSetBounded(globalBlockMemo, block.version, block, GLOBAL_MEMO_MAX);
  const apiUrl = globalRulesApiUrl(block.version, cacheBase);
  scheduleBackfill(writeApiJson(apiUrl, block, contentWriteTtlSeconds(env)), defer);
}

async function publishSharedFlowBlockOnce(
  env: Env,
  version: string,
  entry: SplitSharedFlowEntryV3,
  cacheBase: string | undefined,
): Promise<void> {
  const mKey = sharedFlowMemoKey(version, entry.flowEpoch, entry.flowId);
  memoSetBounded(sharedFlowMemo, mKey, entry.block, SHARED_FLOW_MEMO_MAX);
  // SharedFlowBlockV3 is content-addressed by immutable (version, flowEpoch, flowId); retain 24h in Cache API.
  const ttlSeconds = contentWriteTtlSeconds(env);
  const apiUrl = sharedFlowApiUrl(version, entry.flowEpoch, entry.flowId, cacheBase);
  const renewMs = externalRenewWindowMs(env);

  const apiTask = publishApiCacheOnce(apiUrl, entry.block, ttlSeconds);
  const extTask = isPublishedFresh(publishedSharedFlows, mKey, renewMs)
    ? Promise.resolve()
    : singleflight(`v3:pub:sf:${mKey}`, async () => {
        if (isPublishedFresh(publishedSharedFlows, mKey, renewMs)) return;
        const ok = await putExternalSharedBlock(
          env,
          sharedFlowCacheKey(version, entry.flowEpoch, entry.flowId),
          sharedFlowR2Scope(version, entry.flowEpoch, entry.flowId),
          (tok) => sharedFlowR2ObjectKey(version, entry.flowEpoch, entry.flowId, tok),
          entry.block,
        );
        if (ok) markPublished(publishedSharedFlows, mKey, SHARED_FLOW_MEMO_MAX);
      });
  await Promise.all([apiTask, extTask]);
}

/**
 * Publishes `GlobalRulesBlockV3` and all extracted content-addressed `SharedFlowBlockV3`s
 * with write singleflight and half-TTL deduplication.
 */
export async function publishSharedBlocksV3(
  env: Env,
  version: string,
  globalBlock: GlobalRulesBlockV3,
  sharedFlows: readonly SplitSharedFlowEntryV3[],
  cacheBase: string | undefined,
): Promise<void> {
  const tasks: Promise<unknown>[] = [publishGlobalBlockOnce(env, version, globalBlock, cacheBase)];
  for (const entry of sharedFlows) {
    tasks.push(publishSharedFlowBlockOnce(env, version, entry, cacheBase));
  }
  await Promise.all(tasks);
}

/**
 * Synchronously splits a full `LiveConfig` into content-addressed v3 blocks and publishes
 * the shared blocks before returning the slim `CampaignDecisionBlockV3`.
 */
export async function splitAndPublishSharedBlocksV3(
  env: Env,
  version: string,
  config: NonNullable<LiveConfig>,
  cacheBase: string | undefined,
): Promise<CampaignDecisionBlockV3> {
  const { campaignBlock, globalBlock, sharedFlows } = splitLiveConfigV3(version, config);
  await publishSharedBlocksV3(env, version, globalBlock, sharedFlows, cacheBase);
  return campaignBlock;
}

async function readGlobalRulesBlockV3(
  env: Env,
  version: string,
  cacheBase: string | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<GlobalRulesBlockV3 | null> {
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const memo = memoGetBounded(globalBlockMemo, version, ttlMs);
  if (memo) return memo;

  return singleflight(`v3:global:${version}`, async () => {
    const ttlSeconds = contentWriteTtlSeconds(env);
    const apiUrl = globalRulesApiUrl(version, cacheBase);
    const api = await readApiJson(apiUrl, isGlobalRulesBlockV3);
    if (api && api.version === version) {
      memoSetBounded(globalBlockMemo, version, api, GLOBAL_MEMO_MAX);
      return api;
    }
    const secret = env.CLICK_TOKEN_SECRET?.trim();
    if (secret && resolveLiveConfigTieredOrigin(env, continent, colo)) {
      const tok = await liveConfigServeToken(secret, globalRulesR2Scope(version));
      const tiered = await fetchTieredSharedBlockJson(
        env,
        globalRulesR2ObjectKey(version, tok),
        isGlobalRulesBlockV3,
        continent,
        colo,
      );
      if (tiered && tiered.version === version) {
        memoSetBounded(globalBlockMemo, version, tiered, GLOBAL_MEMO_MAX);
        scheduleBackfill(writeApiJson(apiUrl, tiered, ttlSeconds), defer);
        return tiered;
      }
    }
    const cache = kv(env);
    if (cache && typeof cache.get === "function") {
      try {
        const raw = await cache.get(globalRulesCacheKey(version), { cacheTtl: contentKvCacheTtlSeconds(env) });
        const parsed = parseGlobalRulesBlockV3(raw);
        if (parsed && parsed.version === version) {
          memoSetBounded(globalBlockMemo, version, parsed, GLOBAL_MEMO_MAX);
          scheduleBackfill(writeApiJson(apiUrl, parsed, ttlSeconds), defer);
          return parsed;
        }
      } catch {
        /* fail closed */
      }
    }
    // Self-heal guard: clear publish-dedup markers so the ensuing D1 fallback re-writes KV/Cache/R2.
    publishedGlobalVersions.delete(version);
    publishedSharedApiUrls.delete(apiUrl);
    return null;
  });
}

async function readSharedFlowBlockV3(
  env: Env,
  version: string,
  flowEpoch: string | null,
  flowId: string,
  cacheBase: string | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<SharedFlowBlockV3 | null> {
  const mKey = sharedFlowMemoKey(version, flowEpoch, flowId);
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const memo = memoGetBounded(sharedFlowMemo, mKey, ttlMs);
  if (memo) return memo;

  return singleflight(`v3:sf:${mKey}`, async () => {
    const ttlSeconds = contentWriteTtlSeconds(env);
    const apiUrl = sharedFlowApiUrl(version, flowEpoch, flowId, cacheBase);
    const api = await readApiJson(apiUrl, isSharedFlowBlockV3);
    if (api && api.flowId === flowId) {
      memoSetBounded(sharedFlowMemo, mKey, api, SHARED_FLOW_MEMO_MAX);
      return api;
    }
    const secret = env.CLICK_TOKEN_SECRET?.trim();
    if (secret && resolveLiveConfigTieredOrigin(env, continent, colo)) {
      const tok = await liveConfigServeToken(secret, sharedFlowR2Scope(version, flowEpoch, flowId));
      const tiered = await fetchTieredSharedBlockJson(
        env,
        sharedFlowR2ObjectKey(version, flowEpoch, flowId, tok),
        isSharedFlowBlockV3,
        continent,
        colo,
      );
      if (tiered && tiered.flowId === flowId) {
        memoSetBounded(sharedFlowMemo, mKey, tiered, SHARED_FLOW_MEMO_MAX);
        scheduleBackfill(writeApiJson(apiUrl, tiered, ttlSeconds), defer);
        return tiered;
      }
    }
    const cache = kv(env);
    if (cache && typeof cache.get === "function") {
      try {
        const raw = await cache.get(sharedFlowCacheKey(version, flowEpoch, flowId), {
          cacheTtl: contentKvCacheTtlSeconds(env),
        });
        const parsed = parseSharedFlowBlockV3(raw);
        if (parsed && parsed.flowId === flowId) {
          memoSetBounded(sharedFlowMemo, mKey, parsed, SHARED_FLOW_MEMO_MAX);
          scheduleBackfill(writeApiJson(apiUrl, parsed, ttlSeconds), defer);
          return parsed;
        }
      } catch {
        /* fail closed */
      }
    }
    // Self-heal guard: clear publish-dedup markers so the ensuing D1 fallback re-writes KV/Cache/R2.
    publishedSharedFlows.delete(mKey);
    publishedSharedApiUrls.delete(apiUrl);
    return null;
  });
}

/**
 * Hydrates a slim `CampaignDecisionBlockV3` into a full `LiveConfig` by fetching
 * `GlobalRulesBlockV3` and any referenced `SharedFlowBlockV3`s in parallel
 * (0ms on warm isolate L0 memo). Fails closed (`null`) if any required block is missing.
 */
export async function hydrateCampaignBlockV3(
  env: Env,
  version: string,
  campaignBlock: CampaignDecisionBlockV3,
  cacheBase: string | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<LiveConfig | null> {
  const refs = campaignBlock.sharedFlowRefs ?? [];
  const uniqueRefs = new Map<string, string | null>();
  for (const ref of refs) {
    if (!uniqueRefs.has(ref.flowId)) uniqueRefs.set(ref.flowId, ref.flowEpoch);
  }

  const [globalBlock, sharedEntries] = await Promise.all([
    readGlobalRulesBlockV3(env, version, cacheBase, continent, colo, defer),
    uniqueRefs.size > 0
      ? Promise.all(
          [...uniqueRefs.entries()].map(
            async ([flowId, flowEpoch]) =>
              [
                flowId,
                await readSharedFlowBlockV3(env, version, flowEpoch, flowId, cacheBase, continent, colo, defer),
              ] as const,
          ),
        )
      : Promise.resolve([] as ReadonlyArray<readonly [string, SharedFlowBlockV3 | null]>),
  ]);

  if (!globalBlock) return null;
  const sharedMap = new Map<string, SharedFlowBlockV3>();
  for (const [flowId, block] of sharedEntries) {
    if (!block) return null;
    sharedMap.set(flowId, block);
  }
  return hydrateLiveConfigV3(campaignBlock, globalBlock, sharedMap, version);
}
