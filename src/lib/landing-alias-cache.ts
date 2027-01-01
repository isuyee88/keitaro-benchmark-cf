/**
 * @module src/lib/landing-alias-cache
 * Zero-KV / Zero-DO two-tier cache (L0 isolate TieredCache + L1 named Workers Cache API `lp-alias-edge-v1`)
 * for hosted landing alias rows and resolved offer contexts, honoring `CLICK_CONFIG_CACHE_TTL`.
 */
import type { Env } from "../types";
import type { LandingAliasRow } from "./landing-alias";
import { resolveLandingByAlias } from "./landing-alias-lookup";
import { extractOfferIdsFromHtml, loadOfferConfigsByIds } from "./landing-offer-inline";
import { resolveLandingDirectTargetWithOfferId, type LandingDirectTarget } from "./landing-site/direct-target";
import { liveConfigCacheTtlSeconds } from "./live-config-cache/ttl-and-codecs";
import type { OfferConfig } from "./offer-config";
import { CACHE_L0_MAX_ENTRIES, TieredCache } from "./tiered-cache";

const EDGE_CACHE_NAME = "lp-alias-edge-v1";
const EDGE_ORIGIN = "https://edge-cache.internal";
const NEGATIVE_TTL_SEC = 60;
const MAX_TRACKED_L1_KEYS = 512;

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
const trackedL1Keys = new WeakMap<object, Set<string>>();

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

function trackL1Key(db: object, url: string): void {
  let set = trackedL1Keys.get(db);
  if (!set) {
    set = new Set<string>();
    trackedL1Keys.set(db, set);
  }
  if (set.size >= MAX_TRACKED_L1_KEYS) set.clear();
  set.add(url);
}

async function openNamedEdgeCache(): Promise<Cache | null> {
  const storage = (globalThis as { caches?: { open?: (name: string) => Promise<Cache> } }).caches;
  if (typeof storage?.open !== "function") return null;
  try {
    return await storage.open(EDGE_CACHE_NAME);
  } catch {
    return null;
  }
}

function envPrefix(env: Pick<Env, "ENVIRONMENT">): string {
  return encodeURIComponent((env.ENVIRONMENT ?? "prod").trim().toLowerCase() || "prod");
}

function scheduleCachePut(
  db: object,
  cache: Cache | null,
  url: string,
  payload: unknown,
  ttlSec: number,
  defer?: (p: Promise<unknown>) => void,
): void {
  if (!cache) return;
  trackL1Key(db, url);
  const resp = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${Math.max(5, Math.floor(ttlSec))}`,
    },
  });
  const task = cache.put(new Request(url, { method: "GET" }), resp).catch(() => undefined);
  if (defer) {
    defer(task);
  } else {
    void task;
  }
}

async function readEdgeJson<T>(cache: Cache | null, url: string): Promise<{ hit: true; value: T } | { hit: false }> {
  if (!cache) return { hit: false };
  try {
    const res = await cache.match(new Request(url, { method: "GET" }));
    if (!res) return { hit: false };
    return { hit: true, value: (await res.json()) as T };
  } catch {
    return { hit: false };
  }
}

/**
 * 主动清理本 isolate 的 L0 缓存并删除本节点已追踪的 L1 命名缓存条目
 * （管理员修改/归档 Landing、Campaign、Offer 或 Domain 后调用）。
 */
export function invalidateLandingAliasEdgeCache(env: Pick<Env, "DB">): void {
  if (!env.DB) return;
  aliasRowL0.get(env.DB)?.invalidateAll();
  offerCtxL0.get(env.DB)?.invalidateAll();
  const keys = trackedL1Keys.get(env.DB);
  if (!keys?.size) return;
  const toDelete = [...keys];
  keys.clear();
  void openNamedEdgeCache().then((cache) => {
    if (!cache) return;
    return Promise.all(toDelete.map((u) => cache.delete(new Request(u, { method: "GET" })).catch(() => false)));
  });
}

/**
 * 零 KV / 零 DO 两级边缘缓存解析着陆页别名行：
 * L0 Isolate 内存 (< 0.1ms) → L1 命名 Workers Cache API (~1-3ms) → 单次 D1 查询。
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
  const ttlMs = ttlSec * 1000;
  const edgeUrl = `${EDGE_ORIGIN}/${envPrefix(env)}/lp-alias-row/v1/${encodeURIComponent(cleanHost || "_global")}/${encodeURIComponent(cleanAlias)}/${fallbackFlag}`;
  const l0 = getAliasRowCache(env.DB, ttlMs);

  const row = await l0.get(
    cacheKeyStr,
    async () => {
      const edgeCache = await openNamedEdgeCache();
      const edgeHit = await readEdgeJson<{ row: LandingAliasRow | null }>(edgeCache, edgeUrl);
      if (edgeHit.hit) return edgeHit.value.row;
      const fresh = await resolveLandingByAlias(env.DB, alias, host, options);
      const effectiveTtl = fresh ? ttlSec : Math.min(ttlSec, NEGATIVE_TTL_SEC);
      scheduleCachePut(env.DB, edgeCache, edgeUrl, { row: fresh }, effectiveTtl, defer);
      return fresh;
    },
    { ttlMs },
  );
  if (row === null && ttlSec > NEGATIVE_TTL_SEC) {
    l0.set(cacheKeyStr, null, { ttlMs: NEGATIVE_TTL_SEC * 1000 });
  }
  return row;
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
    const resolved = await resolveLandingDirectTargetWithOfferId(env.DB, { campaignId: effective.campaign_id }).catch(
      () => null,
    );
    const target: LandingDirectTarget | null = resolved
      ? { campaignId: resolved.campaignId, offer: resolved.offer }
      : null;
    const defaultOfferId =
      offerIdOverride === "__none__" || explicitOfferId ? null : (resolved?.defaultOfferId ?? null);
    const primaryId =
      offerIdOverride === "__none__" ? null : (explicitOfferId ?? defaultOfferId ?? referencedIds[0] ?? null);
    const allOfferIds = [...new Set([...referencedIds, ...(primaryId ? [primaryId] : [])])];
    // 明确传 undefined 跳过 KV 往返，冷命中直读 D1，随后由 L0 + 命名 Cache API 承接热流量
    const offerMap = await loadOfferConfigsByIds(undefined, env.DB, allOfferIds);
    return { target, offers: [...offerMap.entries()], primaryId };
  };

  if (!env.DB) return hydrateOfferContext(await loadDirect());

  const ttlSec = liveConfigCacheTtlSeconds(env);
  const ttlMs = ttlSec * 1000;
  const keySig = `${effective.id}|${effective.campaign_id ?? ""}|${offerIdOverride ?? ""}|${referencedIds.join(",")}`;
  const edgeUrl = `${EDGE_ORIGIN}/${envPrefix(env)}/lp-offer-ctx/v1/${encodeURIComponent(keySig)}`;

  const serialized = await getOfferCtxCache(env.DB, ttlMs).get(
    keySig,
    async () => {
      const edgeCache = await openNamedEdgeCache();
      const edgeHit = await readEdgeJson<SerializedOfferContext>(edgeCache, edgeUrl);
      if (edgeHit.hit) return edgeHit.value;
      const fresh = await loadDirect();
      scheduleCachePut(env.DB, edgeCache, edgeUrl, fresh, ttlSec, defer);
      return fresh;
    },
    { ttlMs },
  );

  return hydrateOfferContext(serialized);
}
