// offer-capacity-cache.ts —— #perf 容量判定的版本化边缘缓存（点击热路径第二杠杆）。
//
// 问题（2026-11-26 实测）：一次 D1 往返 ≈160ms（主库 WNAM，副本不活跃时读回落主库）。点击热路径
// 即便已合并成单次往返仍要付这 160ms，P95 无法稳定压在 300ms 内。
//
// 做法：把「Offer 容量判定」的结果（含 exhausted）按 Offer 维度缓存到本 zone 边缘：
//   读顺序 Cache API(L1, ~0ms) → KV(L2, ~5ms) → D1(回源)；回源命中后 fire-and-forget 回填。
//   键挂在 livecfg 全局版本下：管理端保存/改 cap 会 bump 版本 → 旧键整体失效，无需 purge。
//
// 一致性代价（显式记录）：容量计数器随转化实时递增，而缓存 TTL 内用量是旧的。因此**打满后才察觉
// 的延迟 = TTL**，该窗口内允许多余点击。默认 TTL=2000ms，可由 CLICK_CAP_CACHE_TTL_MS 覆盖。
// 只缓存「服务型判定」，永远不在读失败时伪造 exhausted=true（见 fail-safe 说明）。
//
// fail-safe（宁可多花 160ms 也不误杀流量）：
// - 版本不可用（无 KV/读失败）→ 直接回源 D1，不写缓存（与 live-config-cache 同一降级口径）。
// - 缓存解析失败/形状不符 → 删条目并回源。
// - 关闭开关 CLICK_CAP_CACHE=off → 完全退回逐击 D1（保留一键回滚）。
import type { D1Database } from "@cloudflare/workers-types";
import { resolveCapacityOffer, type OfferCapacity } from "./offer-capacity";
import { readLiveConfigVersion } from "./live-config-cache";
import type { OfferRedirectType } from "./click-response";
import type { NetworkOfferParameter } from "./network-offer-parameters";
import type { OfferLandingMetadata } from "./offer-landing-metadata";
import type { Env } from "../types";

/** resolveCapacityOffer 的返回形状（null = 无可服务 Offer）。 */
export type CapacityOffer =
  | (OfferLandingMetadata & {
      offerId: string;
      url: string;
      redirectType: OfferRedirectType;
      networkOfferParameters?: NetworkOfferParameter[];
      capacity: OfferCapacity;
    })
  | null;

export type CapacitySource = "memo" | "cache" | "kv" | "d1";

const DEFAULT_TTL_MS = 2_000;
const MAX_TTL_MS = 60_000;
const CACHE_API_MAX_AGE_SECONDS = 5;
const MEMO_MAX_ENTRIES = 200;

interface CacheLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

interface ApiCache {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
  delete(request: string): Promise<boolean>;
}

/** 单 isolate 窗口内 memo：同一 offer 的突发点击不再打 KV。 */
const memo = new Map<string, { at: number; value: CapacityOffer }>();

/** 测试/运维：清空进程内 memo（不影响缓存语义）。 */
export function resetCapacityMemo(): void {
  memo.clear();
}

const kvCache = (env: Env): CacheLike | null => (env.DOMAIN_CONFIG_CACHE as unknown as CacheLike | undefined) ?? null;

function apiCache(): ApiCache | null {
  const cachesGlobal = (globalThis as { caches?: { default?: ApiCache } }).caches;
  if (!cachesGlobal || typeof cachesGlobal !== "object") return null;
  const api = cachesGlobal.default;
  return api && typeof api === "object" ? api : null;
}

const DEFAULT_CACHE_BASE = "https://livecfg.internal";
const apiUrl = (version: string, offerId: string, base: string) => `${base}/__livecfg/v2/${version}/cap/${offerId}`;
export const capacityCacheKey = (version: string, offerId: string): string => `livecfg:v2:${version}:cap:${offerId}`;

/** 关闭开关：CLICK_CAP_CACHE=off / 0 / false → 逐击 D1（立即回退旧行为）。 */
export function capacityCacheEnabled(env: Env): boolean {
  const raw = String((env as { CLICK_CAP_CACHE?: string }).CLICK_CAP_CACHE ?? "")
    .trim()
    .toLowerCase();
  return !(raw === "off" || raw === "0" || raw === "false");
}

/** TTL：CLICK_CAP_CACHE_TTL_MS 覆盖（0/负/超限回落默认 2000ms）。0 之外的非法值一律回落。 */
export function capacityCacheTtlMs(env: Env): number {
  const raw = Number((env as { CLICK_CAP_CACHE_TTL_MS?: string }).CLICK_CAP_CACHE_TTL_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_MS);
  return DEFAULT_TTL_MS;
}

/** 形状校验：只认完整可服务的判定；半成品/缺 url 视为无效 → 回源 D1（绝不缓存不可服务值）。 */
function isCapacityOffer(value: unknown): value is CapacityOffer {
  if (value === null) return true; // 明确「不可服务」也要缓存（否则每击回源）
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return typeof o.offerId === "string" && typeof o.url === "string" && !!o.capacity && typeof o.capacity === "object";
}

function parse(raw: string | null | undefined): { hit: true; value: CapacityOffer } | { hit: false } {
  if (raw === null || raw === undefined || raw === "") return { hit: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isCapacityOffer(parsed) ? { hit: true, value: parsed } : { hit: false };
  } catch {
    return { hit: false };
  }
}

async function readApi(version: string, offerId: string, base: string): Promise<CapacityOffer | undefined> {
  const cache = apiCache();
  if (!cache || typeof cache.match !== "function") return undefined;
  let res: Response | undefined;
  try {
    res = await cache.match(apiUrl(version, offerId, base));
  } catch {
    return undefined;
  }
  if (!res) return undefined;
  try {
    const parsed = parse(await res.text());
    if (parsed.hit) return parsed.value;
  } catch {
    /* 落到删除 + 回源 */
  }
  try {
    await cache.delete(apiUrl(version, offerId, base));
  } catch {
    /* 删除失败不影响回源 */
  }
  return undefined;
}

/** fire-and-forget 回填：memo 同步落地，Cache API + KV 不 await。 */
function fill(env: Env, version: string, offerId: string, base: string, value: CapacityOffer): void {
  const memoKey = `${version}:${offerId}`;
  memo.set(memoKey, { at: Date.now(), value });
  if (memo.size > MEMO_MAX_ENTRIES) {
    const oldest = memo.keys().next().value;
    if (oldest !== undefined) memo.delete(oldest);
  }
  const ttlMs = capacityCacheTtlMs(env);
  const cache = apiCache();
  if (cache && typeof cache.put === "function") {
    void cache
      .put(
        apiUrl(version, offerId, base),
        new Response(JSON.stringify(value), {
          headers: { "cache-control": `max-age=${CACHE_API_MAX_AGE_SECONDS}` },
        }),
      )
      .catch(() => {
        /* 写失败不影响本次响应 */
      });
  }
  const kv = kvCache(env);
  if (kv && typeof kv.put === "function") {
    kv.put(capacityCacheKey(version, offerId), JSON.stringify(value), {
      expirationTtl: Math.max(1, Math.ceil(ttlMs / 1000)),
    }).catch(() => {
      /* 写失败下次回源重填 */
    });
  }
}

/**
 * 点击热路径的容量判定：Cache API → KV → D1（回源），命中回填。
 * 版本不可用/开关关闭 → 逐击 D1（旧行为）。任何读故障都退化为回源，不误判 exhausted。
 * onSource 回报本次来源供线上统计（d1 即发生了一次 160ms 往返）。
 */
export async function resolveCapacityOfferCached(
  env: Env,
  offerId: string,
  db: D1Database | undefined = env.DB,
  cacheBase: string = DEFAULT_CACHE_BASE,
  onSource?: (source: CapacitySource) => void,
): Promise<CapacityOffer> {
  if (!db) {
    onSource?.("d1");
    return null;
  }
  if (!offerId || !capacityCacheEnabled(env)) {
    onSource?.("d1");
    return resolveCapacityOffer(db, offerId);
  }

  const version = await readLiveConfigVersion(env);
  if (version === null) {
    // 降级：无版本 → 不写缓存（绝不用常量版本冒充），直接回源。
    onSource?.("d1");
    return resolveCapacityOffer(db, offerId);
  }

  const memoKey = `${version}:${offerId}`;
  const hitMemo = memo.get(memoKey);
  if (hitMemo && Date.now() - hitMemo.at <= capacityCacheTtlMs(env)) {
    onSource?.("memo");
    return hitMemo.value;
  }

  const fromApi = await readApi(version, offerId, cacheBase);
  if (fromApi !== undefined) {
    memo.set(memoKey, { at: Date.now(), value: fromApi });
    onSource?.("cache");
    return fromApi;
  }

  const kv = kvCache(env);
  if (kv && typeof kv.get === "function") {
    try {
      const parsed = parse(await kv.get(capacityCacheKey(version, offerId)));
      if (parsed.hit) {
        memo.set(memoKey, { at: Date.now(), value: parsed.value });
        onSource?.("kv");
        return parsed.value;
      }
    } catch {
      /* Kv 读故障 → 退化回 D1 */
    }
  }

  const value = await resolveCapacityOffer(db, offerId);
  onSource?.("d1");
  fill(env, version, offerId, cacheBase, value);
  return value;
}
