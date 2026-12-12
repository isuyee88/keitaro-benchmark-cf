// ip-reputation-lookup.ts —— 点击热路径的索引读取：KV 分桶 + Cache API + 代际指针。
// 代际指针在 isolate 内 memo 默认 24h（IPDB_GENERATION_TTL_SEC），避免每击多读一次 KV；桶读取走 Cache API（默认 24h），冷读回源 KV。
// ASN 列表是代际内不变量（随代际切换一次写、7 天 TTL），因此在 isolate 内 memo：每击累计 KV 往返
// 从 3 次（bucket + hosting + vpn）降到 1 次（bucket 命中 Cache API 后为 0 次）。
// 任何读取失败都返回 null → 分类器回落 unclassified（fail-open，不阻断点击）。
import type { Env } from "../types";
import {
  KV_EDGE_CACHE_TTL_MAX_SEC,
  contentKvCacheTtlSeconds,
  ipdbAsnMissingTtlSeconds,
  ipdbBucketCacheTtlSeconds,
  ipdbGenerationTtlSeconds,
} from "./env-tuning";
import type { BotSettings } from "./settings";
import type { IpReputation, IpReputationSettings } from "../../shared/ip-reputation";
import { classifyIp, type IpIndexReader } from "./ip-reputation";
import { bucketKeyV4, bucketKeyV6, decodeBucket, normalizeIp, type IpIndexEntry } from "./ip-reputation-index";
import { asnInList, ipMatchesList } from "./runtime-settings";
import { liveConfigApiCache, type LiveConfigApiCache } from "./livecfg-cache-store";
import { recordCacheOutcome } from "./cache-telemetry";
import { readKvTextStatus } from "../infra/cache";

type IpLookupEnv = Pick<
  Env,
  | "IP_DB_CACHE"
  | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  | "IPDB_GENERATION_TTL_SEC"
  | "IPDB_GENERATION_TTL_MS"
  | "IPDB_ASN_MISSING_TTL_SEC"
  | "IPDB_ASN_MISSING_TTL_MS"
  | "IPDB_BUCKET_CACHE_TTL_SEC"
>;

const GENERATION_KEY = "ipdb:idx:gen";
const ASN_ERROR_RETRY_MS = 5_000;
/** ASN memo 条目上限：实际只有 `<gen>:hosting` / `<gen>:vpn` 两种 key，上限仅防代际频繁切换时无界增长。 */
const ASN_MEMO_MAX_ENTRIES = 16;

export type IpdbPart = "generation" | "metadata" | "bucket" | "asn_hosting" | "asn_vpn" | "carrier";
export type IpdbSource = "memo" | "cache_api" | "kv";
export type IpdbOutcome = "value" | "empty" | "error" | "miss" | "stale" | "pending";
export type ObserveIpdbRead = (
  part: IpdbPart,
  source: IpdbSource,
  outcome: IpdbOutcome,
  ms?: number,
  generation?: string,
) => void;

let generationMemo: { value: string | null; at: number; outcome: IpdbOutcome } | null = null;
/** ASN 列表 isolate 内 memo：key = `<gen>:<kind>`；缺键只短暂缓存以等待 KV 跨键传播。 */
const asnMemo = new Map<string, { value: number[] | null; expiresAt: number | null; failed?: true }>();

function generationKey(gen: string, base: string): string {
  return base.replace("ipdb:idx:", `ipdb:idx:${gen}:`);
}

/** gen 指针的边缘缓存 TTL：与 isolate memo（IPDB_GENERATION_TTL_SEC，默认 86400s）对齐并夹到 KV 上限。 */
function generationEdgeTtlSec(env: IpLookupEnv): number {
  return Math.min(KV_EDGE_CACHE_TTL_MAX_SEC, ipdbGenerationTtlSeconds(env));
}

async function fetchGenerationFromKv(env: IpLookupEnv, observe?: ObserveIpdbRead): Promise<string | null> {
  const kv = env.IP_DB_CACHE;
  let value: string | null = null;
  let outcome: IpdbOutcome = "error";
  let part: IpdbPart = "generation";
  let started = observe ? performance.now() : 0;
  try {
    // #1187：裸读会退回 KV 默认 60s 边缘缓存且冷 isolate 每击回中心（实测冷击 ipdb=365ms）。
    // gen 指针边缘缓存（默认 86400s）后，冷 colo 的间隔点击不再逐击回中心。
    observe?.(part, "kv", "pending");
    const gen = await kv.get(GENERATION_KEY, { cacheTtl: generationEdgeTtlSec(env) });
    outcome = gen ? "value" : "empty";
    observe?.(part, "kv", outcome, performance.now() - started);
    if (gen) {
      // KV 跨键复制无序：指针可见不代表桶已可见。meta 最后写且必须完整，才把“缺桶”解释为空。
      // meta 对每个代际不可变 → 可与内容键同源长缓存。
      part = "metadata";
      started = observe ? performance.now() : 0;
      observe?.(part, "kv", "pending");
      const meta = await kv.get(`ipdb:idx:${gen}:meta`, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (meta) {
        const parsed = JSON.parse(meta) as { version?: unknown; generation?: unknown; complete?: unknown };
        if (parsed.version === 2 && parsed.generation === gen && parsed.complete === true) value = gen;
      }
      outcome = value ? "value" : meta === null ? "empty" : "error";
      observe?.(part, "kv", outcome, performance.now() - started, value ?? undefined);
    }
  } catch {
    value = null;
    outcome = "error";
    observe?.(part, "kv", outcome, performance.now() - started);
  }
  generationMemo = { value, at: Date.now(), outcome };
  return value;
}

async function readGeneration(
  env: IpLookupEnv,
  now: number,
  defer?: (task: Promise<unknown>) => void,
  observe?: ObserveIpdbRead,
): Promise<string | null> {
  if (generationMemo && now - generationMemo.at < ipdbGenerationTtlSeconds(env) * 1000) {
    observe?.("generation", "memo", generationMemo.outcome, 0, generationMemo.value ?? undefined);
    return generationMemo.value;
  }
  // SWR：热 isolate 已有有效代际指针且处于点击热路径时，0ms 返回旧代际，后台 waitUntil 静默刷新，
  // 消除到期时的 2 跳串行 KV（gen + meta）阻塞。
  if (generationMemo?.value && defer) {
    const generation = generationMemo.value;
    generationMemo = { ...generationMemo, at: now };
    observe?.("generation", "memo", "stale", 0, generation);
    defer(fetchGenerationFromKv(env).catch(() => null));
    return generationMemo.value;
  }
  return fetchGenerationFromKv(env, observe);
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
type BucketRead = { value: IpIndexEntry[] | null; outcome: IpdbOutcome };
const bucketMemo = new Map<string, BucketRead>();
export function resetBucketMemo(): void {
  bucketMemo.clear();
}

async function readMobileCarrierMap(
  env: IpLookupEnv,
  gen: string,
  observe?: ObserveIpdbRead,
): Promise<Record<string, string> | null> {
  const cached = carrierMemo.get(gen);
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) {
    observe?.("carrier", "memo", cached.value ? "value" : cached.failed ? "error" : "empty", 0);
    return cached.value;
  }
  let value: Record<string, string> | null = null;
  let missing = false;
  const started = observe ? performance.now() : 0;
  observe?.("carrier", "kv", "pending");
  const kvRes = await readKvTextStatus(env.IP_DB_CACHE, `ipdb:idx:${gen}:asn:mobile-carrier`, {
    cacheTtl: contentKvCacheTtlSeconds(env),
  });
  if (kvRes.status === "miss") {
    missing = true;
  } else if (kvRes.status === "hit") {
    try {
      const parsed: unknown = JSON.parse(kvRes.value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        value = parsed as Record<string, string>;
      }
    } catch {
      // Treat malformed JSON as retryable failure.
    }
  }
  observe?.("carrier", "kv", value ? "value" : missing ? "empty" : "error", performance.now() - started);
  const latest = carrierMemo.get(gen);
  if (latest?.value) return latest.value;
  if (value !== null) {
    carrierMemo.set(gen, { value, expiresAt: null });
  } else if (!latest || latest.expiresAt === null || Date.now() >= latest.expiresAt) {
    if (missing) {
      carrierMemo.set(gen, { value: null, expiresAt: Date.now() + ipdbAsnMissingTtlSeconds(env) * 1000 });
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
  env: IpLookupEnv,
  asn: number | string | null | undefined,
  prefetched?: IpReputationPrefetch | null,
  observe?: ObserveIpdbRead,
): Promise<string | null> {
  if (!env.IP_DB_CACHE || asn == null) return null;
  const text = String(asn).trim().replace(/^AS/i, "");
  if (!/^\d{1,10}$/.test(text)) return null;
  const gen = prefetched ? await prefetched.genPromise : await readGeneration(env, Date.now(), undefined, observe);
  if (!gen) return null;
  const map = await readMobileCarrierMap(env, gen, observe);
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
  env: IpLookupEnv,
  cacheBase: string,
  gen: string,
  baseKey: string,
  defer?: (task: Promise<unknown>) => void,
  observe?: ObserveIpdbRead,
): Promise<BucketRead> {
  const bucketCacheSeconds = ipdbBucketCacheTtlSeconds(env);
  const key = generationKey(gen, baseKey);
  const cache = edgeCache();
  const url = `${cacheBase}/.ipdb-cache/${key}`;
  if (cache) {
    const started = observe ? performance.now() : 0;
    observe?.("bucket", "cache_api", "pending");
    try {
      const hit = await (await cache).match(url);
      if (hit) {
        recordCacheOutcome("ipdb", "hit", "cache");
        const result = decodeBucket(await hit.text());
        observe?.("bucket", "cache_api", result.outcome, performance.now() - started);
        return result;
      }
      observe?.("bucket", "cache_api", "miss", performance.now() - started);
    } catch {
      observe?.("bucket", "cache_api", "error", performance.now() - started);
      // 缓存不可用 → 继续走 KV。
    }
  }
  const started = observe ? performance.now() : 0;
  observe?.("bucket", "kv", "pending");
  const kvRes = await readKvTextStatus(env.IP_DB_CACHE, key, { cacheTtl: contentKvCacheTtlSeconds(env) });
  if (kvRes.status === "error") {
    observe?.("bucket", "kv", "error", performance.now() - started);
    return { value: null, outcome: "error" };
  }
  const raw = kvRes.status === "hit" ? kvRes.value : null;
  const result = decodeBucket(raw);
  observe?.("bucket", "kv", result.outcome, performance.now() - started);
  recordCacheOutcome("ipdb", "miss", "kv");
  // 代际已完整（meta 校验过）→ 该桶为空 = clean；后台缓存空结果，避免住宅 IP 每击回源 KV。
  await writeBucketEdgeCache(cache, url, raw ?? "[]", bucketCacheSeconds, defer);
  return result;
}

/** 有界代际桶 memo 包装：命中即零 Cache API/KV/parse 往返（热路径每击省一次 IP 桶取数，砍掉 ~454ms 冷/反复取数）。 */
async function readBucket(
  env: IpLookupEnv,
  cacheBase: string,
  gen: string,
  baseKey: string,
  defer?: (task: Promise<unknown>) => void,
  observe?: ObserveIpdbRead,
): Promise<IpIndexEntry[] | null> {
  const memoK = `${gen}:${baseKey}`;
  const cached = bucketMemo.get(memoK);
  if (cached) {
    recordCacheOutcome("ipdb", "hit", "cache");
    observe?.("bucket", "memo", cached.outcome, 0);
    return cached.value;
  }
  const result = await doReadBucket(env, cacheBase, gen, baseKey, defer, observe);
  if (bucketMemo.size >= BUCKET_MEMO_MAX) {
    const oldest = bucketMemo.keys().next().value;
    if (oldest !== undefined) bucketMemo.delete(oldest);
  }
  bucketMemo.set(memoK, result);
  return result.value;
}

async function readAsn(
  env: IpLookupEnv,
  gen: string,
  kind: "hosting" | "vpn",
  observe?: ObserveIpdbRead,
): Promise<number[] | null> {
  // 代际内 ASN 列表是不变量：命中 memo 即零 KV 往返（点击热路径每击省 2 次 KV）。
  const memoKey = `${gen}:${kind}`;
  const cached = asnMemo.get(memoKey);
  const part = kind === "hosting" ? "asn_hosting" : "asn_vpn";
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) {
    observe?.(part, "memo", cached.value ? "value" : cached.failed ? "error" : "empty", 0);
    return cached.value;
  }
  let value: number[] | null = null;
  let missing = false;
  const started = observe ? performance.now() : 0;
  observe?.(part, "kv", "pending");
  const kvRes = await readKvTextStatus(env.IP_DB_CACHE, `ipdb:idx:${gen}:asn:${kind}`, {
    cacheTtl: contentKvCacheTtlSeconds(env),
  });
  if (kvRes.status === "miss") {
    missing = true;
  } else if (kvRes.status === "hit") {
    try {
      const parsed: unknown = JSON.parse(kvRes.value);
      if (Array.isArray(parsed) && parsed.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0))
        value = parsed;
    } catch {
      // Treat malformed JSON as retryable failure.
    }
  }
  observe?.(part, "kv", value ? "value" : missing ? "empty" : "error", performance.now() - started);
  const latest = asnMemo.get(memoKey);
  if (latest?.value) return latest.value;
  if (value !== null) {
    asnMemo.set(memoKey, { value, expiresAt: null });
  } else if (!latest || latest.expiresAt === null || Date.now() >= latest.expiresAt) {
    if (missing) {
      // KV may still be propagating this key across locations.
      asnMemo.set(memoKey, { value: null, expiresAt: Date.now() + ipdbAsnMissingTtlSeconds(env) * 1000 });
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

function createReader(env: IpLookupEnv, cacheBase: string, gen: string): IpIndexReader {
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
  env: IpLookupEnv,
  ip: string,
  cacheBase: string,
  now = Date.now(),
  defer?: (task: Promise<unknown>) => void,
  observe?: ObserveIpdbRead,
): IpReputationPrefetch | null {
  if (!env.IP_DB_CACHE) return null;
  const normalized = normalizeIp(ip);
  const genPromise = readGeneration(env, now, defer, observe).catch(() => null);
  const bucketPromise = genPromise
    .then((gen) => {
      if (!gen || !normalized) return null;
      return normalized.v6
        ? readBucket(env, cacheBase, gen, bucketKeyV6(normalized.bucket), defer, observe)
        : readBucket(env, cacheBase, gen, bucketKeyV4(normalized.bucket), defer, observe);
    })
    .catch(() => null);
  const asnHostingPromise = genPromise
    .then((gen) => (gen ? readAsn(env, gen, "hosting", observe) : null))
    .catch(() => null);
  const asnVpnPromise = genPromise.then((gen) => (gen ? readAsn(env, gen, "vpn", observe) : null)).catch(() => null);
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

export async function classifyClickIp(env: IpLookupEnv, options: ClassifyClickIpOptions): Promise<IpReputation> {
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
