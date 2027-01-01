/**
 * @module src/lib/landing-alias-cache
 * Zero-KV / Zero-DO two-tier cache (L0 isolate TieredCache + L1 Workers Edge `caches.default`)
 * for hosted landing alias rows and resolved offer contexts, honoring `CLICK_CONFIG_CACHE_TTL`.
 */
import type { Env } from "../types";
import type { LandingAliasRow } from "./landing-alias";
import { resolveLandingByAlias } from "./landing-alias-lookup";
import { extractOfferIdsFromHtml, loadOfferConfigsByIds } from "./landing-offer-inline";
import { resolveLandingDirectTarget, type LandingDirectTarget } from "./landing-site/direct-target";
import { buildEdgeCacheKey, getEdgeCache } from "./landing-site/edge-cache";
import { liveConfigCacheTtlSeconds } from "./live-config-cache/ttl-and-codecs";
import type { OfferConfig } from "./offer-config";
import { CACHE_L0_MAX_ENTRIES, TieredCache } from "./tiered-cache";

const EDGE_ORIGIN = "https://edge-cache.internal";
const NEGATIVE_TTL_SEC = 60;

export interface CachedAliasOfferContext {
  target: LandingDirectTarget | null;
  offerMap: Map<string, OfferConfig>;
  effectiveOffer: OfferConfig | null;
}

interface SerializedOfferContext {
  target: LandingDirectTarget | null;
  offers: Array<[string, OfferConfig]>;
  primaryId: string | null;
}

const aliasRowL0 = new WeakMap<object, TieredCache<string, LandingAliasRow | null>>();
const offerCtxL0 = new WeakMap<object, TieredCache<string, SerializedOfferContext>>();

function getAliasRowCache(db: object, ttlMs: number): TieredCache<string, LandingAliasRow | null> {
  let store = aliasRowL0.get(db);
  if (!store) {
    store = new TieredCache({ ttlMs, maxEntries: CACHE_L0_MAX_ENTRIES });
    aliasRowL0.set(db, store);
  }
  return store;
}

function getOfferCtxCache(db: object, ttlMs: number): TieredCache<string, SerializedOfferContext> {
  let store = offerCtxL0.get(db);
  if (!store) {
    store = new TieredCache({ ttlMs, maxEntries: CACHE_L0_MAX_ENTRIES });
    offerCtxL0.set(db, store);
  }
  return store;
}

function scheduleCachePut(
  cache: Cache | null,
  cacheKey: Request,
  payload: unknown,
  ttlSec: number,
  defer?: (p: Promise<unknown>) => void,
): void {
  if (!cache) return;
  const resp = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${Math.max(5, Math.floor(ttlSec))}`,
    },
  });
  const task = cache.put(cacheKey, resp).catch(() => undefined);
  if (defer) {
    defer(task);
  } else {
    void task;
  }
}

async function readEdgeJson<T>(
  cache: Cache | null,
  cacheKey: Request,
): Promise<{ hit: true; value: T } | { hit: false }> {
  if (!cache) return { hit: false };
  try {
    const res = await cache.match(cacheKey);
    if (!res) return { hit: false };
    return { hit: true, value: (await res.json()) as T };
  } catch {
    return { hit: false };
  }
}

/** 主动清理本 isolate 的 L0 着陆页行与 Offer 上下文缓存（管理员修改 Landing/Offer/Campaign 后调用）。 */
export function invalidateLandingAliasEdgeCache(env: Pick<Env, "DB">): void {
  if (!env.DB) return;
  aliasRowL0.get(env.DB)?.invalidateAll();
  offerCtxL0.get(env.DB)?.invalidateAll();
}

/**
 * 零 KV / 零 DO 两级边缘缓存解析着陆页别名行：
 * L0 Isolate 内存 (< 0.1ms) → L1 Workers `caches.default` (~1-3ms) → 单次 D1 查询。
 */
export async function resolveLandingByAliasCached(
  env: Env,
  alias: string,
  host: string,
  options: { allowAnyDomainFallback?: boolean } = {},
  defer?: (p: Promise<unknown>) => void,
): Promise<LandingAliasRow | null> {
  if (!env.DB) return null;
  const cleanAlias = alias.trim().toLowerCase();
  const cleanHost = host.trim().toLowerCase();
  const fallbackFlag = options.allowAnyDomainFallback ? "1" : "0";
  const cacheKeyStr = `${cleanHost}|${cleanAlias}|${fallbackFlag}`;
  const ttlSec = liveConfigCacheTtlSeconds(env);
  const edgeCache = getEdgeCache();
  const edgeReq = buildEdgeCacheKey(
    EDGE_ORIGIN,
    `/__edge_cache/lp-alias-row/v1/${encodeURIComponent(cleanHost || "_global")}/${encodeURIComponent(cleanAlias)}/${fallbackFlag}`,
  );

  return getAliasRowCache(env.DB, ttlSec * 1000).get(cacheKeyStr, async () => {
    const edgeHit = await readEdgeJson<{ row: LandingAliasRow | null }>(edgeCache, edgeReq);
    if (edgeHit.hit) return edgeHit.value.row;
    const row = await resolveLandingByAlias(env.DB, alias, host, options);
    scheduleCachePut(edgeCache, edgeReq, { row }, row ? ttlSec : Math.min(ttlSec, NEGATIVE_TTL_SEC), defer);
    return row;
  });
}

function hydrateOfferContext(serialized: SerializedOfferContext): CachedAliasOfferContext {
  const offerMap = new Map<string, OfferConfig>(serialized.offers);
  return {
    target: serialized.target,
    offerMap,
    effectiveOffer: serialized.primaryId ? (offerMap.get(serialized.primaryId) ?? null) : null,
  };
}

/**
 * 零 KV / 零 DO 两级边缘缓存解析着陆页 Campaign 默认 Offer 与内联 Offer 占位符配置。
 * 冷命中直接走 D1 单次查询（不触 KV），热命中 0 D1 / 0 KV。
 */
export async function resolveAliasOfferContextCached(
  env: Env,
  effective: Pick<LandingAliasRow, "id" | "campaign_id">,
  rawHtml: string,
  offerIdOverride: string | null | undefined,
  defer?: (p: Promise<unknown>) => void,
): Promise<CachedAliasOfferContext> {
  const referencedIds = extractOfferIdsFromHtml(rawHtml);
  const explicitOfferId = offerIdOverride && offerIdOverride !== "__none__" ? offerIdOverride : null;
  const loadDirect = async (): Promise<SerializedOfferContext> => {
    const target = await resolveLandingDirectTarget(env.DB, { campaignId: effective.campaign_id }).catch(() => null);
    const defaultOfferId = offerIdOverride === "__none__" || explicitOfferId ? null : (target?.defaultOfferId ?? null);
    const primaryId =
      offerIdOverride === "__none__" ? null : (explicitOfferId ?? defaultOfferId ?? referencedIds[0] ?? null);
    const allOfferIds = [...new Set([...referencedIds, ...(primaryId ? [primaryId] : [])])];
    // 明确传 undefined 跳过 KV 往返，冷命中直读 D1，随后由 L0 + caches.default 承接热流量
    const offerMap = await loadOfferConfigsByIds(undefined, env.DB, allOfferIds);
    return { target, offers: [...offerMap.entries()], primaryId };
  };

  if (!env.DB) return hydrateOfferContext(await loadDirect());

  const ttlSec = liveConfigCacheTtlSeconds(env);
  const keySig = `${effective.id}|${effective.campaign_id ?? ""}|${offerIdOverride ?? ""}|${referencedIds.join(",")}`;
  const edgeCache = getEdgeCache();
  const edgeReq = buildEdgeCacheKey(EDGE_ORIGIN, `/__edge_cache/lp-offer-ctx/v1/${encodeURIComponent(keySig)}`);

  const serialized = await getOfferCtxCache(env.DB, ttlSec * 1000).get(keySig, async () => {
    const edgeHit = await readEdgeJson<SerializedOfferContext>(edgeCache, edgeReq);
    if (edgeHit.hit) return edgeHit.value;
    const fresh = await loadDirect();
    scheduleCachePut(edgeCache, edgeReq, fresh, ttlSec, defer);
    return fresh;
  });

  return hydrateOfferContext(serialized);
}
