// ip-reputation-lookup.ts —— 点击热路径的索引读取：KV 分桶 + Cache API + 代际指针。
// 代际指针在 isolate 内 memo 60s，避免每击多读一次 KV；桶读取走 Cache API（300s），冷读回源 KV。
// ASN 列表是代际内不变量（随代际切换一次写、7 天 TTL），因此在 isolate 内 memo：每击累计 KV 往返
// 从 3 次（bucket + hosting + vpn）降到 1 次（bucket 命中 Cache API 后为 0 次）。
// 任何读取失败都返回 null → 分类器回落 unclassified（fail-open，不阻断点击）。
import type { Env } from "../types";
import { contentKvCacheTtlSeconds } from "./env-tuning";
import type { BotSettings } from "./settings";
import type { IpReputation, IpReputationSettings } from "../../shared/ip-reputation";
import { classifyIp, type IpIndexReader } from "./ip-reputation";
import { bucketKeyV4, bucketKeyV6, normalizeIp, parseBucket, type IpIndexEntry } from "./ip-reputation-index";
import { asnInList, ipMatchesList } from "./runtime-settings";
import { liveConfigCacheTtlSeconds } from "./live-config-cache";
import { liveConfigApiCache, type LiveConfigApiCache } from "./livecfg-cache-store";
import { recordCacheOutcome } from "./cache-telemetry";
import { ipdbAsnMissingTtlMs, ipdbGenerationTtlMs } from "./env-tuning";

const GENERATION_KEY = "ipdb:idx:gen";
const ASN_ERROR_RETRY_MS = 5_000;
/** ASN memo 条目上限：实际只有 `<gen>:hosting` / `<gen>:vpn` 两种 key，上限仅防代际频繁切换时无界增长。 */
const ASN_MEMO_MAX_ENTRIES = 16;

let generationMemo: { value: string | null; at: number } | null = null;
/** ASN 列表 isolate 内 memo：key = `<gen>:<kind>`；缺键只短暂缓存以等待 KV 跨键传播。 */
const asnMemo = new Map<string, { value: number[] | null; expiresAt: number | null; failed?: true }>();

function generationKey(gen: string, base: string): string {
  return base.replace("ipdb:idx:", `ipdb:idx:${gen}:`);
}

/** gen 指针的边缘缓存 TTL：与 isolate memo(IPDB_GENERATION_TTL_MS，默认 60s) 对齐，不扩大陈旧窗口。 */
const GENERATION_EDGE_TTL_SEC = 60;

async function fetchGenerationFromKv(
  env: Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_KV_CACHE_TTL_SEC">,
): Promise<string | null> {
  const kv = env.IP_DB_CACHE;
  let value: string | null = null;
  try {
    // #1187：裸读会退回 KV 默认 60s 边缘缓存且冷 isolate 每击回中心（实测冷击 ipdb=365ms）。
    // gen 指针 60s 边缘缓存后，冷 colo 的间隔点击不再逐击回中心。
    const gen = await kv.get(GENERATION_KEY, { cacheTtl: GENERATION_EDGE_TTL_SEC });
    if (gen) {
      // KV 跨键复制无序：指针可见不代表桶已可见。meta 最后写且必须完整，才把“缺桶”解释为空。
      // meta 对每个代际不可变 → 可与内容键同源长缓存。
      const meta = await kv.get(`ipdb:idx:${gen}:meta`, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (meta) {
        const parsed = JSON.parse(meta) as { version?: unknown; generation?: unknown; complete?: unknown };
        if (parsed.version === 2 && parsed.generation === gen && parsed.complete === true) value = gen;
      }
    }
  } catch {
    value = null;
  }
  generationMemo = { value, at: Date.now() };
  return value;
}

async function readGeneration(
  env: Pick<Env, "IP_DB_CACHE" | "IPDB_GENERATION_TTL_MS">,
  now: number,
  defer?: (task: Promise<unknown>) => void,
): Promise<string | null> {
  if (generationMemo && now - generationMemo.at < ipdbGenerationTtlMs(env)) return generationMemo.value;
  // SWR：热 isolate 已有有效代际指针且处于点击热路径时，0ms 返回旧代际，后台 waitUntil 静默刷新，
  // 消除每 60s 一次的 2 跳串行 KV（gen + meta）阻塞。
  if (generationMemo?.value && defer) {
    generationMemo = { value: generationMemo.value, at: now };
    defer(fetchGenerationFromKv(env).catch(() => null));
    return generationMemo.value;
  }
  return fetchGenerationFromKv(env);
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

/** v4/v6 索引桶 isolate 内 memo（每击避免 Cache API match + KV + parse；512 桶约占 <200KB，覆盖移动运营商多 /16 段）。 */
const BUCKET_MEMO_MAX = 512;
const bucketMemo = new Map<string, IpIndexEntry[] | null>();
export function resetBucketMemo(): void {
  bucketMemo.clear();
}

async function readMobileCarrierMap(
  env: Pick<
    Env,
    "IP_DB_CACHE" | "IPDB_ASN_MISSING_TTL_MS" | "IPDB_GENERATION_TTL_MS" | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  gen: string,
): Promise<Record<string, string> | null> {
  const cached = carrierMemo.get(gen);
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) return cached.value;
  let value: Record<string, string> | null = null;
  let missing = false;
  try {
    const raw = await env.IP_DB_CACHE.get(`ipdb:idx:${gen}:asn:mobile-carrier`, {
      cacheTtl: contentKvCacheTtlSeconds(env),
    });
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
      carrierMemo.set(gen, { value: null, expiresAt: Date.now() + ipdbAsnMissingTtlMs(env) });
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
  env: Pick<
    Env,
    "IP_DB_CACHE" | "IPDB_ASN_MISSING_TTL_MS" | "IPDB_GENERATION_TTL_MS" | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  asn: number | string | null | undefined,
  prefetched?: IpReputationPrefetch | null,
): Promise<string | null> {
  if (!env.IP_DB_CACHE || asn == null) return null;
  const text = String(asn).trim().replace(/^AS/i, "");
  if (!/^\d{1,10}$/.test(text)) return null;
  const gen = prefetched ? await prefetched.genPromise : await readGeneration(env, Date.now());
  if (!gen) return null;
  const map = await readMobileCarrierMap(env, gen);
  return map?.[text] ?? null;
}

function edgeCache(): Promise<LiveConfigApiCache> | null {
  return liveConfigApiCache();
}

function writeBucketEdgeCache(
  cache: Promise<LiveConfigApiCache> | null,
  url: string,
  body: string,
  ttlSeconds: number,
  defer?: (task: Promise<unknown>) => void,
): Promise<void> {
  if (!cache) return Promise.resolve();
  const task = cache
    .then((c) => c.put(url, new Response(body, { headers: { "cache-control": `max-age=${ttlSeconds}` } })))
    .catch(() => undefined);
  if (defer) {
    defer(task);
    return Promise.resolve();
  }
  return task;
}

async function doReadBucket(
  env: Pick<
    Env,
    | "IP_DB_CACHE"
    | "CLICK_CONFIG_CACHE_TTL"
    | "IPDB_ASN_MISSING_TTL_MS"
    | "IPDB_GENERATION_TTL_MS"
    | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  cacheBase: string,
  gen: string,
  baseKey: string,
  defer?: (task: Promise<unknown>) => void,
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
    raw = await env.IP_DB_CACHE.get(key, { cacheTtl: contentKvCacheTtlSeconds(env) });
  } catch {
    return null;
  }
  recordCacheOutcome("ipdb", "miss", "kv");
  if (raw === null) {
    // 代际已完整（meta 校验过）→ 该桶为空 = clean；后台缓存空结果，避免住宅 IP 每击回源 KV。
    await writeBucketEdgeCache(cache, url, "[]", bucketCacheSeconds, defer);
    return [];
  }
  await writeBucketEdgeCache(cache, url, raw, bucketCacheSeconds, defer);
  return parseBucket(raw);
}

/** 有界代际桶 memo 包装：命中即零 Cache API/KV/parse 往返（热路径每击省一次 IP 桶取数，砍掉 ~454ms 冷/反复取数）。 */
async function readBucket(
  env: Pick<
    Env,
    | "IP_DB_CACHE"
    | "CLICK_CONFIG_CACHE_TTL"
    | "IPDB_ASN_MISSING_TTL_MS"
    | "IPDB_GENERATION_TTL_MS"
    | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  cacheBase: string,
  gen: string,
  baseKey: string,
  defer?: (task: Promise<unknown>) => void,
): Promise<IpIndexEntry[] | null> {
  const memoK = `${gen}:${baseKey}`;
  if (bucketMemo.has(memoK)) {
    recordCacheOutcome("ipdb", "hit", "cache");
    return bucketMemo.get(memoK)!;
  }
  const result = await doReadBucket(env, cacheBase, gen, baseKey, defer);
  if (bucketMemo.size >= BUCKET_MEMO_MAX) {
    const oldest = bucketMemo.keys().next().value;
    if (oldest !== undefined) bucketMemo.delete(oldest);
  }
  bucketMemo.set(memoK, result);
  return result;
}

async function readAsn(
  env: Pick<
    Env,
    "IP_DB_CACHE" | "IPDB_ASN_MISSING_TTL_MS" | "IPDB_GENERATION_TTL_MS" | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  gen: string,
  kind: "hosting" | "vpn",
): Promise<number[] | null> {
  // 代际内 ASN 列表是不变量：命中 memo 即零 KV 往返（点击热路径每击省 2 次 KV）。
  const memoKey = `${gen}:${kind}`;
  const cached = asnMemo.get(memoKey);
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) return cached.value;
  let value: number[] | null = null;
  let missing = false;
  try {
    const raw = await env.IP_DB_CACHE.get(`ipdb:idx:${gen}:asn:${kind}`, { cacheTtl: contentKvCacheTtlSeconds(env) });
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
      asnMemo.set(memoKey, { value: null, expiresAt: Date.now() + ipdbAsnMissingTtlMs(env) });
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
  env: Pick<
    Env,
    | "IP_DB_CACHE"
    | "CLICK_CONFIG_CACHE_TTL"
    | "IPDB_ASN_MISSING_TTL_MS"
    | "IPDB_GENERATION_TTL_MS"
    | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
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
  env: Pick<
    Env,
    | "IP_DB_CACHE"
    | "CLICK_CONFIG_CACHE_TTL"
    | "IPDB_ASN_MISSING_TTL_MS"
    | "IPDB_GENERATION_TTL_MS"
    | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  ip: string,
  cacheBase: string,
  now = Date.now(),
  defer?: (task: Promise<unknown>) => void,
): IpReputationPrefetch | null {
  if (!env.IP_DB_CACHE) return null;
  const normalized = normalizeIp(ip);
  const genPromise = readGeneration(env, now, defer).catch(() => null);
  const bucketPromise = genPromise
    .then((gen) => {
      if (!gen || !normalized) return null;
      return normalized.v6
        ? readBucket(env, cacheBase, gen, bucketKeyV6(normalized.bucket), defer)
        : readBucket(env, cacheBase, gen, bucketKeyV4(normalized.bucket), defer);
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
  env: Pick<
    Env,
    | "IP_DB_CACHE"
    | "CLICK_CONFIG_CACHE_TTL"
    | "IPDB_ASN_MISSING_TTL_MS"
    | "IPDB_GENERATION_TTL_MS"
    | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  >,
  options: ClassifyClickIpOptions,
): Promise<IpReputation> {
  const prefetched = options.prefetched;
  const gen = prefetched ? await prefetched.genPromise : await readGeneration(env, options.now ?? Date.now());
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
