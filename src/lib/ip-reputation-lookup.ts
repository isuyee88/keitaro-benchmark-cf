// ip-reputation-lookup.ts —— 点击热路径的索引读取：KV 分桶 + Cache API + 代际指针。
// 代际指针逻辑与 isolate memo 的唯一真源在 ip-reputation-generation.ts（本文件仅消费）。
// ASN 列表是代际内不变量（随代际切换一次写、7 天 TTL），因此在 isolate 内 memo：每击累计 KV 往返
// 从 3 次（bucket + hosting + vpn）降到 1 次（bucket 命中 Cache API 后为 0 次）。
// 任何读取失败都返回 null → 分类器回落 unclassified（fail-open，不阻断点击）。
import type { Env } from "../types";
import {
  clickIpdbReadMode,
  contentKvCacheTtlSeconds,
  ipdbAsnMissingTtlSeconds,
  ipdbBucketCacheTtlSeconds,
} from "./env-tuning";
import type { BotSettings } from "./settings";
import type { IpReputation, IpReputationSettings } from "../../shared/ip-reputation";
import { classifyIp, type IpIndexReader } from "./ip-reputation";
import { classifyFlatIp, type AnyFlatIpSnapshot } from "./ip-reputation-flat";
import type { IpAsnLists } from "./flagship-ip-lists";
import { readD1Bucket } from "./ip-index-d1";
import type { DbLike } from "../infra/db";
import { bucketKeyV4, bucketKeyV6, decodeBucket, normalizeIp, type IpIndexEntry } from "./ip-reputation-index";
import { asnInList, ipMatchesList } from "./runtime-settings";
import { liveConfigApiCache, type LiveConfigApiCache } from "./livecfg-cache-store";
import { recordCacheOutcome } from "./cache-telemetry";
import { readKvTextStatus } from "../infra/cache";
import {
  generationKey,
  readGeneration,
  resetIpReputationGenerationMemo,
  type IpdbPart,
  type IpdbSource,
  type IpdbOutcome,
  type ObserveIpdbRead,
} from "./ip-reputation-generation";

export { resetIpReputationGenerationMemo, type IpdbPart, type IpdbSource, type IpdbOutcome, type ObserveIpdbRead };

type IpLookupEnv = Pick<
  Env,
  | "IP_DB_CACHE"
  | "CLICK_CONFIG_KV_CACHE_TTL_SEC"
  | "IPDB_GENERATION_TTL_SEC"
  | "IPDB_GENERATION_TTL_MS"
  | "IPDB_ASN_MISSING_TTL_SEC"
  | "IPDB_ASN_MISSING_TTL_MS"
  | "IPDB_BUCKET_CACHE_TTL_SEC"
  | "CLICK_IPDB_READ_MODE"
> & { DB?: DbLike | null };
const ASN_ERROR_RETRY_MS = 5_000;
const ASN_MEMO_MAX_ENTRIES = 16;

type AsnMemoEntry<T> = { value: T | null; expiresAt: number | null; failed?: true };
/** ASN 列表 isolate 内 memo：key = `<gen>:<kind>`；缺键只短暂缓存以等待 KV 跨键传播。 */
const asnMemo = new Map<string, AsnMemoEntry<number[]>>();

const carrierMemo = new Map<string, AsnMemoEntry<Record<string, string>>>();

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

function storeAsnMemo<T>(
  memoMap: Map<string, AsnMemoEntry<T>>,
  memoKey: string,
  env: IpLookupEnv,
  value: T | null,
  missing: boolean,
): T | null {
  const latest = memoMap.get(memoKey);
  if (latest?.value) return latest.value;
  if (value !== null) {
    memoMap.set(memoKey, { value, expiresAt: null });
  } else if (!latest || latest.expiresAt === null || Date.now() >= latest.expiresAt) {
    memoMap.set(
      memoKey,
      missing
        ? { value: null, expiresAt: Date.now() + ipdbAsnMissingTtlSeconds(env) * 1000 }
        : { value: null, expiresAt: Date.now() + (latest?.failed ? ASN_ERROR_RETRY_MS : 0), failed: true },
    );
  }
  if (memoMap.size > ASN_MEMO_MAX_ENTRIES) {
    const oldest = memoMap.keys().next().value;
    if (oldest !== undefined) memoMap.delete(oldest);
  }
  return value;
}

async function readAsnMemoizedJson<T>(
  env: IpLookupEnv,
  memoMap: Map<string, AsnMemoEntry<T>>,
  memoKey: string,
  kvKey: string,
  part: IpdbPart,
  parsePayload: (parsed: unknown) => T | null,
  observe?: ObserveIpdbRead,
): Promise<T | null> {
  const cached = memoMap.get(memoKey);
  if (cached && (cached.expiresAt === null || Date.now() < cached.expiresAt)) {
    observe?.(part, "memo", cached.value ? "value" : cached.failed ? "error" : "empty", 0);
    return cached.value;
  }
  const started = observe ? performance.now() : 0;
  observe?.(part, "kv", "pending");
  const kvRes = await readKvTextStatus(env.IP_DB_CACHE, kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
  let value: T | null = null;
  if (kvRes.status === "hit") {
    try {
      value = parsePayload(JSON.parse(kvRes.value));
    } catch {
      // Treat malformed JSON as retryable failure.
    }
  }
  const missing = kvRes.status === "miss";
  observe?.(part, "kv", value ? "value" : missing ? "empty" : "error", performance.now() - started);
  return storeAsnMemo(memoMap, memoKey, env, value, missing);
}

function parseCarrierPayload(parsed: unknown): Record<string, string> | null {
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : null;
}

async function readMobileCarrierMap(
  env: IpLookupEnv,
  gen: string,
  observe?: ObserveIpdbRead,
): Promise<Record<string, string> | null> {
  return readAsnMemoizedJson(
    env,
    carrierMemo,
    gen,
    `ipdb:idx:${gen}:asn:mobile-carrier`,
    "carrier",
    parseCarrierPayload,
    observe,
  );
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

async function readBucketFromEdgeCache(
  cache: Promise<LiveConfigApiCache> | null,
  url: string,
  observe?: ObserveIpdbRead,
): Promise<BucketRead | null> {
  if (!cache) return null;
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
  return null;
}

/**
 * #IP-Rep-Opt：从 D1 就近副本读桶。
 * 仅 `flat`（主路未命中）与 `d1` 模式触发；`kv` 模式不触 D1。
 * 成功（可解码）写回 Cache API，返回 BucketRead；缺行 / 读失败 / 坏 JSON 返回 null → 回退 KV。
 * 注意：坏 JSON 不当作空桶（clean），必须继续走 KV，避免把副本故障当成「干净」。
 */
async function tryReadBucketFromD1(
  env: IpLookupEnv,
  gen: string,
  baseKey: string,
  key: string,
  cache: Promise<LiveConfigApiCache> | null,
  url: string,
  bucketCacheSeconds: number,
  defer?: (task: Promise<unknown>) => void,
  observe?: ObserveIpdbRead,
): Promise<BucketRead | null> {
  if (clickIpdbReadMode(env) === "kv" || !env.DB) return null;
  const startedD1 = observe ? performance.now() : 0;
  observe?.("bucket", "kv", "pending");
  const family = key.includes(":v4:") ? "v4" : "v6";
  const bucket = baseKey.split(":").pop() ?? "";
  const d1Raw = await readD1Bucket(env.DB, gen, family, bucket).catch(() => null);
  if (d1Raw === null) {
    observe?.("bucket", "kv", "empty", performance.now() - startedD1);
    return null;
  }
  const d1Result = decodeBucket(d1Raw);
  if (d1Result.outcome === "error") {
    observe?.("bucket", "kv", "empty", performance.now() - startedD1);
    return null;
  }
  observe?.("bucket", "kv", d1Result.outcome, performance.now() - startedD1);
  recordCacheOutcome("ipdb", "miss", "d1");
  await writeBucketEdgeCache(cache, url, d1Raw, bucketCacheSeconds, defer);
  return d1Result;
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
  const edgeHit = await readBucketFromEdgeCache(cache, url, observe);
  if (edgeHit) return edgeHit;
  // flat/d1 模式：Cache API 未命中 → 先读 D1 就近副本；缺行/故障回退 KV。
  const d1Hit = await tryReadBucketFromD1(env, gen, baseKey, key, cache, url, bucketCacheSeconds, defer, observe);
  if (d1Hit) return d1Hit;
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

function parseAsnListPayload(parsed: unknown): number[] | null {
  return Array.isArray(parsed) && parsed.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0)
    ? parsed
    : null;
}

async function readAsn(
  env: IpLookupEnv,
  gen: string,
  kind: "hosting" | "vpn",
  observe?: ObserveIpdbRead,
): Promise<number[] | null> {
  // 代际内 ASN 列表是不变量：命中 memo 即零 KV 往返（点击热路径每击省 2 次 KV）。
  return readAsnMemoizedJson(
    env,
    asnMemo,
    `${gen}:${kind}`,
    `ipdb:idx:${gen}:asn:${kind}`,
    kind === "hosting" ? "asn_hosting" : "asn_vpn",
    parseAsnListPayload,
    observe,
  );
}

function createReader(env: IpLookupEnv, cacheBase: string, gen: string, observe?: ObserveIpdbRead): IpIndexReader {
  return {
    v4: (bucket) => readBucket(env, cacheBase, gen, bucketKeyV4(bucket), undefined, observe),
    v6: (bucket) => readBucket(env, cacheBase, gen, bucketKeyV6(bucket), undefined, observe),
    asn: (kind) => readAsn(env, gen, kind, observe),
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
  /** #IPDB-Flat（方案 C）：扁平快照（L0 SWR/分层缓存读取；支持 v4 二进制与 v3 JSON）；命中即跳过 gen/桶/ASN KV。 */
  flat?: Promise<AnyFlatIpSnapshot | null> | null;
  /** ASN 先行名单（Flagship/KV 解析后传入）；generation 与当前代际不符时忽略。 */
  asnLists?: IpAsnLists | null;
  /**
   * 惰性 ASN 名单解析：仅分桶/D1 回退路径调用；flat 主路用快照内 ASN 小名单，
   * 避免每次点击 await Flagship 求值（冷 isolate 缺失/慢 flag 可省 ~50ms）。
   */
  resolveAsnLists?: () => Promise<IpAsnLists | null>;
  /** 观测回调：flat 主路不产生 KV 读；回退分桶/D1/KV 时用于补齐 ipdb 读归因（generation/bucket/asn）。 */
  observe?: ObserveIpdbRead;
}

export async function classifyClickIp(env: IpLookupEnv, options: ClassifyClickIpOptions): Promise<IpReputation> {
  // #IPDB-Flat（方案 C）：扁平快照主路——内存二分匹配 + ASN 小名单；不读 gen/桶/ASN KV。
  const flat = options.flat ? await options.flat.catch(() => null) : null;
  if (flat) {
    const trustedIp =
      options.settings.useTrustedLists &&
      options.bots.enableTrustedBotList &&
      ipMatchesList(options.ip, options.bots.trustedIpList);
    const trustedAsn =
      options.settings.useTrustedLists &&
      options.bots.enableTrustedBotList &&
      asnInList(options.asn ?? undefined, options.bots.trustedAsnList);
    return classifyFlatIp({
      snapshot: flat,
      ip: options.ip,
      asn: options.asn,
      settings: options.settings,
      trustedIp,
      trustedAsn,
      asnLists: options.asnLists ?? null,
    });
  }
  const prefetched = options.prefetched;
  const gen = prefetched
    ? await prefetched.genPromise
    : await readGeneration(env, options.now ?? Date.now(), undefined, options.observe);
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
    : createReader(env, options.cacheBase, gen, options.observe);
  // ASN 先行名单只在代际与当前索引代际一致时生效，防止旧名单配新桶。
  const resolvedAsnLists =
    options.asnLists ?? (options.resolveAsnLists ? await options.resolveAsnLists().catch(() => null) : null);
  const asnLists = resolvedAsnLists && resolvedAsnLists.generation === gen ? resolvedAsnLists : null;
  return classifyIp({
    ip: options.ip,
    asn: options.asn,
    settings: options.settings,
    reader,
    trustedIp,
    trustedAsn,
    asnLists,
  });
}
