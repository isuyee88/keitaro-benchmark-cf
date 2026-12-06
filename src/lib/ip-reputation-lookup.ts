// ip-reputation-lookup.ts —— 点击热路径的索引读取：KV 分桶 + Cache API + 代际指针。
// 代际指针在 isolate 内 memo 60s，避免每击多读一次 KV；桶读取走 Cache API（300s），冷读回源 KV。
// ASN 列表是代际内不变量（随代际切换一次写、7 天 TTL），因此在 isolate 内 memo：每击累计 KV 往返
// 从 3 次（bucket + hosting + vpn）降到 1 次（bucket 命中 Cache API 后为 0 次）。
// 任何读取失败都返回 null → 分类器回落 unclassified（fail-open，不阻断点击）。
import type { Env } from "../types";
import type { BotSettings } from "./settings";
import type { IpReputation, IpReputationSettings } from "../../shared/ip-reputation";
import { classifyIp, type IpIndexReader } from "./ip-reputation";
import { bucketKeyV4, bucketKeyV6, normalizeIp, parseBucket, type IpIndexEntry } from "./ip-reputation-index";
import { asnInList, ipMatchesList } from "./runtime-settings";
import { liveConfigCacheTtlSeconds } from "./live-config-cache";
import { liveConfigApiCache, type LiveConfigApiCache } from "./livecfg-cache-store";
import { recordCacheOutcome } from "./cache-telemetry";

const GENERATION_KEY = "ipdb:idx:gen";
const GENERATION_TTL_MS = 60_000;
const ASN_MISSING_TTL_MS = 15_000;
const ASN_ERROR_RETRY_MS = 5_000;
/** ASN memo 条目上限：实际只有 `<gen>:hosting` / `<gen>:vpn` 两种 key，上限仅防代际频繁切换时无界增长。 */
const ASN_MEMO_MAX_ENTRIES = 16;

let generationMemo: { value: string | null; at: number } | null = null;
/** ASN 列表 isolate 内 memo：key = `<gen>:<kind>`；缺键只短暂缓存以等待 KV 跨键传播。 */
const asnMemo = new Map<string, { value: number[] | null; expiresAt: number | null; failed?: true }>();

function generationKey(gen: string, base: string): string {
  return base.replace("ipdb:idx:", `ipdb:idx:${gen}:`);
}

async function readGeneration(kv: KVNamespace, now: number): Promise<string | null> {
  if (generationMemo && now - generationMemo.at < GENERATION_TTL_MS) return generationMemo.value;
  let value: string | null = null;
  try {
    const gen = await kv.get(GENERATION_KEY);
    if (gen) {
      // KV 跨键复制无序：指针可见不代表桶已可见。meta 最后写且必须完整，才把“缺桶”解释为空。
      const meta = await kv.get(`ipdb:idx:${gen}:meta`);
      if (meta) {
        const parsed = JSON.parse(meta) as { version?: unknown; generation?: unknown; complete?: unknown };
        if (parsed.version === 2 && parsed.generation === gen && parsed.complete === true) value = gen;
      }
    }
  } catch {
    value = null;
  }
  generationMemo = { value, at: now };
  return value;
}

/** 测试/管理端可主动失效 isolate 内代际缓存。 */
export function resetIpReputationGenerationMemo(): void {
  generationMemo = null;
}

const carrierMemo = new Map<
  string,
  { value: Record<string, string> | null; expiresAt: number | null; failed?: true }
>();

/** 测试用：清空 ASN memo（代际切换时由 readAsn 的 key 前缀自然隔离，无需在此清理）。 */
export function resetAsnMemo(): void {
  asnMemo.clear();
  carrierMemo.clear();
}

/** v4/v6 索引桶 isolate 内 memo（每击避免 Cache API match + KV + parse；key 含 gen 自动随代际隔离）。 */
const BUCKET_MEMO_MAX = 32;
const bucketMemo = new Map<string, IpIndexEntry[] | null>();
export function resetBucketMemo(): void {
  bucketMemo.clear();
}

async function readMobileCarrierMap(
  env: Pick<Env, "IP_DB_CACHE">,
  gen: string,
): Promise<Record<string, string> | null> {
  const cached = carrierMemo.get(gen);
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) return cached.value;
  let value: Record<string, string> | null = null;
  let missing = false;
  try {
    const raw = await env.IP_DB_CACHE.get(`ipdb:idx:${gen}:asn:mobile-carrier`);
    missing = raw === null;
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        value = parsed as Record<string, string>;
      }
    }
  } catch {
    // Treat transient read errors as retryable failures.
  }
  const latest = carrierMemo.get(gen);
  if (latest?.value) return latest.value;
  if (value !== null) {
    carrierMemo.set(gen, { value, expiresAt: null });
  } else if (!latest || latest.expiresAt === null || Date.now() >= latest.expiresAt) {
    if (missing) {
      carrierMemo.set(gen, { value: null, expiresAt: Date.now() + ASN_MISSING_TTL_MS });
    } else {
      carrierMemo.set(gen, {
        value: null,
        expiresAt: Date.now() + (latest?.failed ? ASN_ERROR_RETRY_MS : 0),
        failed: true,
      });
    }
  }
  if (carrierMemo.size > ASN_MEMO_MAX_ENTRIES) {
    const oldest = carrierMemo.keys().next().value;
    if (oldest !== undefined) carrierMemo.delete(oldest);
  }
  return value;
}

export async function lookupMobileCarrier(
  env: Pick<Env, "IP_DB_CACHE">,
  asn: number | string | null | undefined,
  prefetched?: IpReputationPrefetch | null,
): Promise<string | null> {
  if (!env.IP_DB_CACHE || asn == null) return null;
  const text = String(asn).trim().replace(/^AS/i, "");
  if (!/^\d{1,10}$/.test(text)) return null;
  const gen = prefetched ? await prefetched.genPromise : await readGeneration(env.IP_DB_CACHE, Date.now());
  if (!gen) return null;
  const map = await readMobileCarrierMap(env, gen);
  return map?.[text] ?? null;
}

function edgeCache(): Promise<LiveConfigApiCache> | null {
  return liveConfigApiCache();
}

async function doReadBucket(
  env: Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_CACHE_TTL">,
  cacheBase: string,
  gen: string,
  baseKey: string,
): Promise<IpIndexEntry[] | null> {
  const bucketCacheSeconds = liveConfigCacheTtlSeconds(env);
  const key = generationKey(gen, baseKey);
  const cache = edgeCache();
  const url = `${cacheBase}/.ipdb-cache/${key}`;
  if (cache) {
    try {
      const hit = await (await cache).match(url);
      if (hit) {
        recordCacheOutcome("ipdb", "hit", "cache");
        return parseBucket(await hit.text());
      }
    } catch {
      // 缓存不可用 → 继续走 KV。
    }
  }
  let raw: string | null;
  try {
    raw = await env.IP_DB_CACHE.get(key);
  } catch {
    return null;
  }
  recordCacheOutcome("ipdb", "miss", "kv");
  if (raw === null) {
    // 代际已完整（meta 校验过）→ 该桶为空 = clean；缓存空结果，避免住宅 IP 每击回源 KV。
    if (cache) {
      try {
        await (
          await cache
        ).put(url, new Response("[]", { headers: { "cache-control": `max-age=${bucketCacheSeconds}` } }));
      } catch {
        // 忽略缓存写失败。
      }
    }
    return [];
  }
  if (cache) {
    try {
      await (
        await cache
      ).put(url, new Response(raw, { headers: { "cache-control": `max-age=${bucketCacheSeconds}` } }));
    } catch {
      // 写缓存失败不影响本次结果。
    }
  }
  return parseBucket(raw);
}

/** 有界代际桶 memo 包装：命中即零 Cache API/KV/parse 往返（热路径每击省一次 IP 桶取数，砍掉 ~454ms 冷/反复取数）。 */
async function readBucket(
  env: Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_CACHE_TTL">,
  cacheBase: string,
  gen: string,
  baseKey: string,
): Promise<IpIndexEntry[] | null> {
  const memoK = `${gen}:${baseKey}`;
  if (bucketMemo.has(memoK)) {
    recordCacheOutcome("ipdb", "hit", "cache");
    return bucketMemo.get(memoK)!;
  }
  const result = await doReadBucket(env, cacheBase, gen, baseKey);
  if (bucketMemo.size >= BUCKET_MEMO_MAX) {
    const oldest = bucketMemo.keys().next().value;
    if (oldest !== undefined) bucketMemo.delete(oldest);
  }
  bucketMemo.set(memoK, result);
  return result;
}

async function readAsn(env: Pick<Env, "IP_DB_CACHE">, gen: string, kind: "hosting" | "vpn"): Promise<number[] | null> {
  // 代际内 ASN 列表是不变量：命中 memo 即零 KV 往返（点击热路径每击省 2 次 KV）。
  const memoKey = `${gen}:${kind}`;
  const cached = asnMemo.get(memoKey);
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) return cached.value;
  let value: number[] | null = null;
  let missing = false;
  try {
    const raw = await env.IP_DB_CACHE.get(`ipdb:idx:${gen}:asn:${kind}`);
    missing = raw === null;
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0))
        value = parsed;
    }
  } catch {
    // Treat transient read errors and malformed JSON as retryable failures.
  }
  const latest = asnMemo.get(memoKey);
  if (latest?.value) return latest.value;
  if (value !== null) {
    asnMemo.set(memoKey, { value, expiresAt: null });
  } else if (!latest || latest.expiresAt === null || Date.now() >= latest.expiresAt) {
    if (missing) {
      // KV may still be propagating this key across locations.
      asnMemo.set(memoKey, { value: null, expiresAt: Date.now() + ASN_MISSING_TTL_MS });
    } else {
      // Allow an immediate retry once, then bound reads during a sustained failure.
      asnMemo.set(memoKey, {
        value: null,
        expiresAt: Date.now() + (latest?.failed ? ASN_ERROR_RETRY_MS : 0),
        failed: true,
      });
    }
  }
  if (asnMemo.size > ASN_MEMO_MAX_ENTRIES) {
    const oldest = asnMemo.keys().next().value;
    if (oldest !== undefined) asnMemo.delete(oldest);
  }
  return value;
}

function createReader(
  env: Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_CACHE_TTL">,
  cacheBase: string,
  gen: string,
): IpIndexReader {
  return {
    v4: (bucket) => readBucket(env, cacheBase, gen, bucketKeyV4(bucket)),
    v6: (bucket) => readBucket(env, cacheBase, gen, bucketKeyV6(bucket)),
    asn: (kind) => readAsn(env, gen, kind),
  };
}

export interface IpReputationPrefetch {
  genPromise: Promise<string | null>;
  bucketPromise: Promise<IpIndexEntry[] | null>;
  asnHostingPromise: Promise<number[] | null>;
  asnVpnPromise: Promise<number[] | null>;
}

/**
 * #perf 并发预取：在 t0（拿到请求 IP 后、等待 live-config 完成前）提前启动 IP 信誉索引读取
 * （generation + 当前 IP 桶 + hosting/vpn ASN 列表），把 config 与 ipdb 从串行改为并行。
 */
export function prefetchIpReputation(
  env: Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_CACHE_TTL">,
  ip: string,
  cacheBase: string,
  now = Date.now(),
): IpReputationPrefetch | null {
  if (!env.IP_DB_CACHE) return null;
  const normalized = normalizeIp(ip);
  const genPromise = readGeneration(env.IP_DB_CACHE, now).catch(() => null);
  const bucketPromise = genPromise
    .then((gen) => {
      if (!gen || !normalized) return null;
      return normalized.v6
        ? readBucket(env, cacheBase, gen, bucketKeyV6(normalized.bucket))
        : readBucket(env, cacheBase, gen, bucketKeyV4(normalized.bucket));
    })
    .catch(() => null);
  const asnHostingPromise = genPromise.then((gen) => (gen ? readAsn(env, gen, "hosting") : null)).catch(() => null);
  const asnVpnPromise = genPromise.then((gen) => (gen ? readAsn(env, gen, "vpn") : null)).catch(() => null);
  return { genPromise, bucketPromise, asnHostingPromise, asnVpnPromise };
}

export interface ClassifyClickIpOptions {
  ip: string;
  asn?: number | string | null;
  settings: IpReputationSettings;
  bots: BotSettings;
  /** 当前请求 origin，用作 Cache API key 前缀（只缓存本 zone URL）。 */
  cacheBase: string;
  now?: number;
  prefetched?: IpReputationPrefetch | null;
}

export async function classifyClickIp(
  env: Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_CACHE_TTL">,
  options: ClassifyClickIpOptions,
): Promise<IpReputation> {
  const prefetched = options.prefetched;
  const gen = prefetched
    ? await prefetched.genPromise
    : await readGeneration(env.IP_DB_CACHE, options.now ?? Date.now());
  if (!gen) {
    return { ipClass: "unclassified", proxy: false, score: 0, reasons: [], sources: [], trust: false };
  }
  const trustedIp =
    options.settings.useTrustedLists &&
    options.bots.enableTrustedBotList &&
    ipMatchesList(options.ip, options.bots.trustedIpList);
  const trustedAsn =
    options.settings.useTrustedLists &&
    options.bots.enableTrustedBotList &&
    asnInList(options.asn ?? undefined, options.bots.trustedAsnList);
  const reader: IpIndexReader = prefetched
    ? {
        v4: () => prefetched.bucketPromise,
        v6: () => prefetched.bucketPromise,
        asn: (kind) => (kind === "hosting" ? prefetched.asnHostingPromise : prefetched.asnVpnPromise),
      }
    : createReader(env, options.cacheBase, gen);
  return classifyIp({
    ip: options.ip,
    asn: options.asn,
    settings: options.settings,
    reader,
    trustedIp,
    trustedAsn,
  });
}
