/**
 * @module live-config-cache/landing-reader
 * @description Multi-tier landing HTML reader (`readLandingHtmlCached`), D1/KV origin loader
 * (`loadLandingHtml`), and fire-and-forget cache fill helper (`fillLandingCache`).
 */
import { readKvText } from "../../infra/cache";
import { hotPathReadMode, hotPathSession, queryOne } from "../../infra/db";
import type { Env } from "../../types";
import { configSelectorSwrSeconds, contentKvCacheTtlSeconds } from "../env-tuning";
import { landingConfigKey } from "../landing-config";
import { inFlight, landingEpochMemo, landingTier } from "./memo-state";
import { readEntityEpoch, readLiveConfigVersion } from "./selectors";
import {
  contentWriteTtlSeconds,
  isLandingValue,
  liveConfigCacheTtlSeconds,
  parseLanding,
  readApiJson,
  writeApiJson,
} from "./ttl-and-codecs";
import {
  DEFAULT_CACHE_BASE,
  kv,
  landingApiUrl,
  landingEpochKey,
  landingHtmlCacheKey,
  type DeferTask,
  type LandingHtmlLoader,
  type LandingHtmlValue,
  type ObserveConfigCache,
} from "./types";

const defaultLandingLoader: LandingHtmlLoader = (env, landingId) => loadLandingHtml(env, landingId);

/**
 * fire-and-forget 填 landing 缓存：写入绑 `defer(waitUntil)` 或 float（无 executionCtx 时）。
 *
 * @param env - Worker environment bindings.
 * @param apiUrl - Synthetic Cache API URL.
 * @param key - Versioned KV key.
 * @param value - Landing HTML payload.
 * @param defer - Optional `waitUntil` scheduler.
 */
function fillLandingCache(env: Env, apiUrl: string, key: string, value: LandingHtmlValue, defer?: DeferTask): void {
  const cache = kv(env);
  const ttlSeconds = liveConfigCacheTtlSeconds(env);
  const kvTtlSeconds = contentWriteTtlSeconds(env);
  const tasks: Promise<unknown>[] = [writeApiJson(apiUrl, value, ttlSeconds).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(cache.put(key, JSON.stringify(value), { expirationTtl: kvTtlSeconds }).catch(() => {}));
  }
  if (defer) for (const task of tasks) defer(task);
  else for (const task of tasks) void task;
}

async function readLandingFromCacheOrKv(
  env: Env,
  memoKey: string,
  apiUrl: string,
  kvKey: string,
  ttlMs: number,
  observe: ObserveConfigCache | undefined,
  onSource: ((source: "memo" | "cache" | "kv" | "d1" | "in_flight" | "none") => void) | undefined,
): Promise<LandingHtmlValue | null> {
  const apiStarted = observe ? performance.now() : 0;
  const api = await readApiJson(apiUrl, isLandingValue);
  observe?.("cache_api", api ? "hit" : "miss", undefined, performance.now() - apiStarted);
  if (api) {
    onSource?.("cache");
    landingTier.set(memoKey, api, { ttlMs });
    return api;
  }
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  const kvStarted = observe ? performance.now() : 0;
  try {
    const hit = parseLanding(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
    observe?.("kv", hit ? "hit" : "miss", undefined, performance.now() - kvStarted);
    if (hit) {
      onSource?.("kv");
      landingTier.set(memoKey, hit, { ttlMs });
      return hit;
    }
  } catch {
    observe?.("kv", "error", undefined, performance.now() - kvStarted);
  }
  return null;
}

function loadLandingSingleflight(
  env: Env,
  landingId: string,
  memoKey: string,
  apiUrl: string,
  kvKey: string,
  ttlMs: number,
  loader: LandingHtmlLoader,
  defer: DeferTask | undefined,
  onSource: ((source: "memo" | "cache" | "kv" | "d1" | "in_flight" | "none") => void) | undefined,
): Promise<LandingHtmlValue | null> {
  let fillPromise = inFlight.get(memoKey) as Promise<LandingHtmlValue | null> | undefined;
  onSource?.(fillPromise ? "in_flight" : env.DB ? "d1" : "kv");
  if (!fillPromise) {
    const p = loader(env, landingId).then((value) => {
      if (value) {
        fillLandingCache(env, apiUrl, kvKey, value, defer);
        landingTier.set(memoKey, value, { ttlMs });
      }
      return value;
    });
    inFlight.set(memoKey, p);
    // #1187 F6：同上，清理派生 Promise 的 rejection（调用方仍通过 p 收到原错误）。
    void p.finally(() => inFlight.delete(memoKey)).catch(() => undefined);
    fillPromise = p as Promise<LandingHtmlValue | null>;
  }
  return fillPromise;
}

/**
 * 读 Landing HTML：isolate memo → 版本 → Cache API → KV → DB。命中零 I/O；未命中回源一次并写缓存。
 *
 * @param env - Worker environment bindings.
 * @param landingId - Landing page identifier.
 * @param loader - Optional custom landing HTML loader (for testing).
 * @param cacheBase - Optional zone origin base URL for Cache API.
 * @param defer - Optional `waitUntil` scheduler for async cache writes and SWR refreshes.
 * @param onSource - Optional callback receiving the resolved cache tier.
 * @param observe - Optional detailed observer callback for telemetry.
 * @returns The landing HTML payload, or `null` if unavailable.
 */
export async function readLandingHtmlCached(
  env: Env,
  landingId: string,
  loader: LandingHtmlLoader = defaultLandingLoader,
  cacheBase?: string,
  defer?: DeferTask,
  onSource?: (source: "memo" | "cache" | "kv" | "d1" | "in_flight" | "none") => void,
  observe?: ObserveConfigCache,
): Promise<LandingHtmlValue | null> {
  if (!landingId) {
    onSource?.("none");
    return null;
  }
  const [version, landingEpoch] = await Promise.all([
    readLiveConfigVersion(env, undefined, observe && ((...args) => observe("version", ...args))),
    readEntityEpoch(
      env,
      landingEpochMemo,
      landingEpochKey,
      landingId,
      undefined,
      observe && ((...args) => observe("epoch", ...args)),
    ),
  ]);
  if (version === null) {
    onSource?.(env.DB ? "d1" : "kv");
    return loader(env, landingId); // 降级：直接回源，不写缓存
  }
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const memoKey = landingEpoch ? `${version}:${landingEpoch}:${landingId}` : `${version}:${landingId}`;
  const kvKey = landingEpoch
    ? `livecfg:v2:${version}:landing:${landingEpoch}:${landingId}`
    : landingHtmlCacheKey(version, landingId);
  const apiUrl = landingEpoch
    ? `${cacheBase ?? DEFAULT_CACHE_BASE}/__livecfg/v2/${version}/landing/${landingEpoch}/${landingId}`
    : landingApiUrl(version, landingId, cacheBase);
  const fillLandingFresh = async (): Promise<LandingHtmlValue | null> => {
    const cached = await readLandingFromCacheOrKv(env, memoKey, apiUrl, kvKey, ttlMs, observe, onSource);
    if (cached) return cached;
    return loadLandingSingleflight(env, landingId, memoKey, apiUrl, kvKey, ttlMs, loader, defer, onSource);
  };
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  return landingTier.read({
    key: memoKey,
    ttlMs,
    swrMs,
    loader: () => fillLandingFresh(),
    defer,
    onRead: (state) => observe?.("memo", state === "hit" ? "hit" : state === "swr" ? "stale" : "miss"),
    onSource: () => {
      onSource?.("memo");
    },
  });
}

/**
 * 回源读当前 active Landing HTML（原 click.ts 私有实现迁移至此，供缓存 miss 回源）。
 *
 * @param env - Worker environment bindings.
 * @param landingId - Landing page identifier.
 * @returns Landing HTML payload or `null` if `landingId` is empty.
 */
export async function loadLandingHtml(env: Env, landingId: string): Promise<LandingHtmlValue | null> {
  if (!landingId) return null;
  if (env.DB) {
    const db = hotPathSession(env.DB, hotPathReadMode(env.CLICK_READ_MODE));
    const row = await queryOne<{ html: string | null }>(
      db,
      "SELECT html FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
      [landingId],
    );
    return { available: !!row, html: row?.html?.trim() ? row.html : null };
  }
  return { available: true, html: await readKvText(env.DOMAIN_CONFIG_CACHE, landingConfigKey(landingId)) };
}
