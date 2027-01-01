/**
 * @module live-config-cache/selectors
 * @description Global version and entity-level epoch selector readers/writers
 * (isolate memo, SWR background refresh, and authoritative uncached reads).
 */
import type { Env } from "../../types";
import { configSelectorMemoMs, configSelectorSwrSeconds, selectorEdgeCacheTtlSeconds } from "../env-tuning";
import {
  bumpEpochRevision,
  epochMemo,
  epochRefreshInFlight,
  getVersionMemo,
  getVersionRefreshInFlight,
  landingEpochMemo,
  offerEpochMemo,
  setVersionMemo,
  setVersionRefreshInFlight,
} from "./memo-state";
import {
  kv,
  landingEpochKey,
  liveConfigEpochKey,
  liveConfigVersionKey,
  offerEpochKey,
  type CacheReadState,
  type DeferTask,
  type ObserveSelector,
} from "./types";

/**
 * 全局配置版本：isolate memo → KV。
 * #976 SWR（Stale-While-Revalidate）：当热 isolate 已有旧值且调用方提供 `defer`（302 热路径）时，
 * 超过 selector TTL 也立刻 0ms 返回旧值，同时把 KV 刷新放进 `waitUntil` 后台执行，彻底消灭 302 主路径每 5s 的 KV 尖峰。
 *
 * @param env - Worker environment bindings.
 * @param defer - Optional `waitUntil` scheduler for SWR background refreshes.
 * @param observe - Optional selector telemetry callback.
 * @returns Current global version token, or `null` when unavailable.
 */
export async function readLiveConfigVersion(
  env: Env,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  const now = Date.now();
  const selectorMs = configSelectorMemoMs(env);
  const versionMemo = getVersionMemo();
  if (versionMemo && now - versionMemo.at <= selectorMs) {
    observe?.("memo", versionMemo.value, 0);
    return versionMemo.value;
  }
  let state: CacheReadState = "unbound";
  const refresh = (): Promise<string | null> => {
    let existing = getVersionRefreshInFlight();
    if (!existing) {
      const p = (async () => {
        const cache = kv(env);
        let value: string | null = null;
        if (cache && typeof cache.get === "function") {
          state = "kv";
          try {
            const edgeTtl = selectorEdgeCacheTtlSeconds(env);
            const raw =
              edgeTtl > 0
                ? await cache.get(liveConfigVersionKey, { cacheTtl: edgeTtl })
                : await cache.get(liveConfigVersionKey);
            value = raw && raw.trim() ? raw.trim() : null;
          } catch {
            state = "error";
            value = null;
          }
        }
        setVersionMemo({ at: Date.now(), value });
        return value;
      })().finally(() => {
        if (getVersionRefreshInFlight() === p) setVersionRefreshInFlight(null);
      });
      setVersionRefreshInFlight(p);
      existing = p;
    }
    return existing;
  };
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  if (versionMemo && versionMemo.value !== null && defer && swrMs > 0 && now - versionMemo.at <= selectorMs + swrMs) {
    observe?.("stale", versionMemo.value, 0);
    if (!getVersionRefreshInFlight()) defer(refresh().catch(() => null));
    return versionMemo.value;
  }
  if (!observe) return refresh();
  const started = performance.now();
  if (getVersionRefreshInFlight()) state = "in_flight";
  const value = await refresh();
  observe(state, value, performance.now() - started);
  return value;
}

/**
 * 绕过 memo 直读 Campaign 代次 token（**有意不携带** `CONFIG_SELECTOR_EDGE_TTL_SEC` 边缘缓存）：
 * 仅供后台选择器重验（`revalidateL1Selector`）读取**权威**代次与快照对比。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @returns `undefined` when KV is unavailable/errored, `null` when unset, or epoch token string.
 */
export async function readCampaignEpochAuthoritative(env: Env, campaignId: string): Promise<string | null | undefined> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return undefined;
  try {
    const raw = await cache.get(liveConfigEpochKey(campaignId));
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return undefined;
  }
}

/**
 * 绕过 isolate memo 读全局版本，但在配置了 `CONFIG_SELECTOR_EDGE_TTL_SEC` 时复用 KV 边缘缓存。
 * 供后台 L1 重验使用，避免无变更期间持续触发跨区无缓存 KV 裸读。
 */
export async function readVersionEdgeCached(env: Env): Promise<string | null> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  try {
    const edgeTtl = selectorEdgeCacheTtlSeconds(env);
    const raw =
      edgeTtl > 0
        ? await cache.get(liveConfigVersionKey, { cacheTtl: edgeTtl })
        : await cache.get(liveConfigVersionKey);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 绕过 isolate memo 读 Campaign 代次，但在配置了 `CONFIG_SELECTOR_EDGE_TTL_SEC` 时复用 KV 边缘缓存。
 * 供后台 L1 重验使用，避免无变更期间持续触发跨区无缓存 KV 裸读。
 */
export async function readCampaignEpochEdgeCached(env: Env, campaignId: string): Promise<string | null | undefined> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return undefined;
  try {
    const edgeTtl = selectorEdgeCacheTtlSeconds(env);
    const key = liveConfigEpochKey(campaignId);
    const raw = edgeTtl > 0 ? await cache.get(key, { cacheTtl: edgeTtl }) : await cache.get(key);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return undefined;
  }
}

async function fetchCampaignEpochFromKv(
  env: Env,
  campaignId: string,
): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") {
    epochMemo.set(campaignId, { token: null, at: Date.now() });
    return { status: "known", token: null };
  }
  try {
    const edgeTtl = selectorEdgeCacheTtlSeconds(env);
    const raw =
      edgeTtl > 0
        ? await cache.get(liveConfigEpochKey(campaignId), { cacheTtl: edgeTtl })
        : await cache.get(liveConfigEpochKey(campaignId));
    const token = raw && raw.trim() ? raw.trim() : null;
    epochMemo.set(campaignId, { token, at: Date.now() });
    return { status: "known", token };
  } catch {
    console.warn({ event: "livecfg_epoch_read_failed" });
    return { status: "unavailable" };
  }
}

function startCampaignEpochRefresh(
  env: Env,
  campaignId: string,
): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> {
  let existing = epochRefreshInFlight.get(campaignId);
  if (!existing) {
    const p = fetchCampaignEpochFromKv(env, campaignId).finally(() => {
      if (epochRefreshInFlight.get(campaignId) === p) epochRefreshInFlight.delete(campaignId);
    });
    epochRefreshInFlight.set(campaignId, p);
    existing = p;
  }
  return existing;
}

async function awaitObservedEpochRefresh(
  env: Env,
  campaignId: string,
  observe: ObserveSelector,
): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> {
  const started = performance.now();
  const state: CacheReadState = epochRefreshInFlight.has(campaignId)
    ? "in_flight"
    : typeof kv(env)?.get === "function"
      ? "kv"
      : "unbound";
  const result = await startCampaignEpochRefresh(env, campaignId);
  observe(
    result.status === "known" || state === "in_flight" ? state : "error",
    result.status === "known" ? result.token : null,
    performance.now() - started,
  );
  return result;
}

/**
 * 读 Campaign 代次：known（token 可为 null=未失效过，沿用旧键格式）或 unavailable（KV 故障）。
 * unavailable 时调用方必须回源 D1 且不写缓存——不能用旧代次或空代次冒充。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @param defer - Optional `waitUntil` scheduler for SWR background refreshes.
 * @param observe - Optional selector telemetry callback.
 * @returns Known epoch status with nullable token, or `{ status: "unavailable" }`.
 */
export async function readCampaignEpoch(
  env: Env,
  campaignId: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> {
  const now = Date.now();
  const selectorMs = configSelectorMemoMs(env);
  const cached = epochMemo.get(campaignId);
  if (cached && now - cached.at <= selectorMs) {
    observe?.("memo", cached.token, 0);
    return { status: "known", token: cached.token };
  }
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  if (cached && defer && swrMs > 0 && now - cached.at <= selectorMs + swrMs) {
    observe?.("stale", cached.token, 0);
    if (!epochRefreshInFlight.has(campaignId)) defer(startCampaignEpochRefresh(env, campaignId).catch(() => null));
    return { status: "known", token: cached.token };
  }
  return observe ? awaitObservedEpochRefresh(env, campaignId, observe) : startCampaignEpochRefresh(env, campaignId);
}

/**
 * Reads an entity-level epoch token (landing or offer) with isolate memo and optional SWR refresh.
 *
 * @param env - Worker environment bindings.
 * @param memoMap - Entity-specific isolate memo map.
 * @param keyFn - Function mapping entity ID to KV key.
 * @param id - Entity identifier.
 * @param defer - Optional `waitUntil` scheduler for SWR background refreshes.
 * @param observe - Optional selector telemetry callback.
 * @returns Current epoch token or `null`.
 */
export async function readEntityEpoch(
  env: Env,
  memoMap: Map<string, { token: string | null; at: number }>,
  keyFn: (id: string) => string,
  id: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  const now = Date.now();
  const cached = memoMap.get(id);
  if (cached && now - cached.at <= configSelectorMemoMs(env)) {
    observe?.("memo", cached.token, 0);
    return cached.token;
  }
  const started = observe ? performance.now() : 0;
  let state: CacheReadState = "unbound";
  const refresh = async (): Promise<string | null> => {
    const cache = kv(env);
    if (!cache || typeof cache.get !== "function") {
      memoMap.set(id, { token: null, at: Date.now() });
      return null;
    }
    try {
      state = "kv";
      const edgeTtl = selectorEdgeCacheTtlSeconds(env);
      const raw = edgeTtl > 0 ? await cache.get(keyFn(id), { cacheTtl: edgeTtl }) : await cache.get(keyFn(id));
      const token = raw && raw.trim() ? raw.trim() : null;
      memoMap.set(id, { token, at: Date.now() });
      return token;
    } catch {
      state = "error";
      return null;
    }
  };
  if (cached && defer) {
    observe?.("stale", cached.token, 0);
    memoMap.set(id, { token: cached.token, at: now });
    defer(refresh());
    return cached.token;
  }
  if (!observe) return refresh();
  const token = await refresh();
  observe(state, token, performance.now() - started);
  return token;
}

/**
 * Reads an offer's targeted invalidation epoch token.
 *
 * @param env - Worker environment bindings.
 * @param offerId - Offer identifier.
 * @param defer - Optional `waitUntil` scheduler for SWR background refreshes.
 * @param observe - Optional selector telemetry callback.
 * @returns Offer epoch token or `null`.
 */
export function readOfferEpoch(
  env: Env,
  offerId: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  return readEntityEpoch(env, offerEpochMemo, offerEpochKey, offerId, defer, observe);
}

/**
 * Reads a landing page's targeted invalidation epoch token.
 *
 * @param env - Worker environment bindings.
 * @param landingId - Landing identifier.
 * @param defer - Optional `waitUntil` scheduler for SWR background refreshes.
 * @param observe - Optional selector telemetry callback.
 * @returns Landing epoch token or `null`.
 */
export function readLandingEpoch(
  env: Env,
  landingId: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  return readEntityEpoch(env, landingEpochMemo, landingEpochKey, landingId, defer, observe);
}

/**
 * #932：容量触顶/恢复跃迁时由 `writeCapacityCache` 直接写入指定 epoch token（先写新键再切换 epoch，避免回源 D1 惊群）。
 *
 * @param env - Worker environment bindings.
 * @param offerId - Offer identifier.
 * @param token - Pre-generated epoch token to commit.
 * @returns `true` if persisted to KV, `false` otherwise.
 */
export async function commitOfferEpoch(env: Env, offerId: string, token: string): Promise<boolean> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function" || !offerId || !token) return false;
  try {
    await cache.put(offerEpochKey(offerId), token);
    offerEpochMemo.set(offerId, { token, at: Date.now() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates and persists a new random epoch token for an offer or landing entity.
 *
 * @param env - Worker environment bindings.
 * @param memoMap - Entity-specific isolate memo map.
 * @param keyFn - Function mapping entity ID to KV key.
 * @param id - Entity identifier.
 * @returns `true` on success, `false` if KV is unavailable or write fails.
 */
export async function bumpEntityEpoch(
  env: Env,
  memoMap: Map<string, { token: string | null; at: number }>,
  keyFn: (id: string) => string,
  id: string,
): Promise<boolean> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return false;
  const token = crypto.randomUUID();
  try {
    await cache.put(keyFn(id), token);
    memoMap.set(id, { token, at: Date.now() });
    return true;
  } catch {
    return false;
  }
}

/**
 * 直读全局版本（绕过 memo，**有意不携带** `CONFIG_SELECTOR_EDGE_TTL_SEC` 边缘缓存）：
 * 仅用于失效/重验/预热等「必须立即看到最新代次」的路径。
 *
 * @param env - Worker environment bindings.
 * @returns Authoritative global version token, or `null` when unavailable.
 */
export async function readVersionForInvalidation(env: Env): Promise<string | null> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  try {
    const raw = await cache.get(liveConfigVersionKey);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 给单个 Campaign 写入新代次 token；null=KV 写失败（调用方必须保守回退，不得静默保留旧代）。
 * #630-B3：代次标记**持久**（不设 expirationTtl）——标记不能因到期而回退到可能尚存的旧键。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @returns Newly written epoch token, or `null` on failure.
 */
export async function bumpCampaignEpochWithToken(env: Env, campaignId: string): Promise<string | null> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return null;
  const token = crypto.randomUUID();
  try {
    await cache.put(liveConfigEpochKey(campaignId), token);
  } catch {
    return null;
  }
  bumpEpochRevision();
  epochMemo.set(campaignId, { token, at: Date.now() });
  return token;
}
