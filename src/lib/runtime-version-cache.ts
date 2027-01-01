// runtime-version-cache.ts —— 不可变运行版本分级缓存（内容寻址 SHA-256，天然不可变，无失效风险）。
// 生产环境（配置了三区 R2 Smart Tiered Cache）：
//   L0 (30m) → L1 Cache API (30d) → 三区 R2 Tiered Cache (30d immutable) → D1 副本兜底（零 KV 读写）。
// 单元测试/无 R2 环境回落 KV（保持既有单测契约兼容）。
import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { hotPathSession } from "../infra/db";
import type { Env } from "../types";
import { readCacheJson, writeCacheJson } from "./livecfg-cache-store";
import { fetchTieredSharedBlockJson } from "./livecfg-serve-fetch";
import {
  liveConfigServeToken,
  publishLiveConfigTieredJson,
  resolveLiveConfigTieredOrigin,
} from "./livecfg-serve-token";
import { loadFlowRuntimeVersion, loadLandingRuntimeVersion } from "./runtime-versions";
import { loadFlowDeliveryVersion } from "./runtime-delivery-versions";
import { TieredCache } from "./tiered-cache";

const DEFAULT_TTL_SECONDS = 30 * 86_400;
const KV_EDGE_CACHE_TTL_SECONDS = 86_400;
const L1_IMMUTABLE_TTL_SECONDS = 30 * 86_400;
const R2_IMMUTABLE_CACHE_CONTROL = `public, max-age=${L1_IMMUTABLE_TTL_SECONDS}, s-maxage=${L1_IMMUTABLE_TTL_SECONDS}, immutable`;
const DEFAULT_CACHE_BASE = "https://livecfg.internal";
const L0_TTL_MS = 30 * 60 * 1000;
const L0_MAX_ENTRIES = 512;

export interface RuntimeCacheKV {
  get(key: string, opts?: { cacheTtl?: number }): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

type DeferTask = (task: Promise<unknown>) => void;
type FlowVersion = Awaited<ReturnType<typeof loadFlowRuntimeVersion>>;
type LandingVersion = Awaited<ReturnType<typeof loadLandingRuntimeVersion>>;
type FlowDeliveryVersion = Awaited<ReturnType<typeof loadFlowDeliveryVersion>>;

const flowRuntimeCache = new TieredCache<string, FlowVersion>({ ttlMs: L0_TTL_MS, maxEntries: L0_MAX_ENTRIES });
const landingRuntimeCache = new TieredCache<string, LandingVersion>({
  ttlMs: L0_TTL_MS,
  maxEntries: L0_MAX_ENTRIES,
});
const flowDeliveryCache = new TieredCache<string, FlowDeliveryVersion>({
  ttlMs: L0_TTL_MS,
  maxEntries: L0_MAX_ENTRIES,
});

/** 测试用：清空 L0（模块级状态，避免跨用例串味）。 */
export function resetRuntimeVersionCache(): void {
  flowRuntimeCache.invalidateAll();
  landingRuntimeCache.invalidateAll();
  flowDeliveryCache.invalidateAll();
}

function key(type: string, id: string, versionId: string): string {
  return `rv:${type}:${id}:${versionId}`;
}

function l1Url(type: string, id: string, versionId: string, cacheBase?: string): string {
  const base = (cacheBase ?? DEFAULT_CACHE_BASE).replace(/\/$/, "");
  return `${base}/__livecfg/v1/rv/${type}/${encodeURIComponent(id)}/${encodeURIComponent(versionId)}`;
}

function r2ObjectKey(type: string, id: string, versionId: string, token: string): string {
  return `__livecfg/v1/rv/${type}/${encodeURIComponent(id)}-${encodeURIComponent(versionId)}-${token}.json`;
}

function isNonNullObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function scheduleTask(task: Promise<unknown>, defer?: DeferTask): void {
  const safe = task.catch(() => {});
  if (defer) defer(safe);
  else void safe;
}

function canUseTieredR2(env: Env | undefined): env is Env {
  return Boolean(env?.CLICK_TOKEN_SECRET?.trim() && resolveLiveConfigTieredOrigin(env));
}

async function readFromTieredR2<T>(
  env: Env,
  type: string,
  id: string,
  versionId: string,
): Promise<{ hit: T | null; objectKey: string }> {
  const token = await liveConfigServeToken(env.CLICK_TOKEN_SECRET!.trim(), `rv:${type}:${id}:${versionId}`);
  const objectKey = r2ObjectKey(type, id, versionId, token);
  const raw = await fetchTieredSharedBlockJson(
    env,
    objectKey,
    isNonNullObject,
    undefined,
    undefined,
    L1_IMMUTABLE_TTL_SECONDS,
  );
  return { hit: raw ? (raw as unknown as T) : null, objectKey };
}

async function backfillKv(
  kv: RuntimeCacheKV | KVNamespace | undefined,
  cacheKey: string,
  row: unknown,
  ttlSeconds: number,
  defer?: DeferTask,
): Promise<void> {
  if (!row || !kv || typeof kv.put !== "function") return;
  const write = kv.put(cacheKey, JSON.stringify(row), { expirationTtl: ttlSeconds }).catch(() => {});
  if (defer) {
    defer(write);
    return;
  }
  await write;
}

/** 内容寻址记录受 SHA-256 校验保护，优先读就近只读副本，未命中再回源主库兜底复制延迟。 */
async function readImmutableWithReplicaFallback<T>(
  db: D1Database,
  loader: (session: D1Database) => Promise<T | null>,
): Promise<T | null> {
  if (typeof db?.withSession !== "function") return loader(db);
  const replica = hotPathSession(db, "replica") as unknown as D1Database;
  const hit = await loader(replica);
  if (hit !== null) return hit;
  return loader(hotPathSession(db, "primary") as unknown as D1Database);
}

/** L0 → L1 Cache API(30d) → 三区 R2 Tiered Cache(30d immutable, 0 KV) → D1 读不可变运行版本。 */
async function readImmutableVersionTiered<T>(
  tier: TieredCache<string, T | null>,
  type: string,
  id: string,
  versionId: string,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  ttlSeconds: number,
  loader: () => Promise<T | null>,
  defer?: DeferTask,
  cacheBase?: string,
  env?: Env,
): Promise<T | null> {
  const cacheKey = key(type, id, versionId);
  const apiUrl = l1Url(type, id, versionId, cacheBase);
  const value = await tier.get(cacheKey, async () => {
    const l1 = await readCacheJson(apiUrl, isNonNullObject);
    if (l1) return l1 as unknown as T;
    if (canUseTieredR2(env)) {
      const { hit, objectKey } = await readFromTieredR2<T>(env, type, id, versionId);
      if (hit) {
        scheduleTask(writeCacheJson(apiUrl, hit, L1_IMMUTABLE_TTL_SECONDS), defer);
        return hit;
      }
      const row = await loader();
      if (row) {
        scheduleTask(writeCacheJson(apiUrl, row, L1_IMMUTABLE_TTL_SECONDS), defer);
        scheduleTask(publishLiveConfigTieredJson(env, objectKey, row, R2_IMMUTABLE_CACHE_CONTROL), defer);
      }
      return row;
    }
    if (kv && typeof kv.get === "function") {
      try {
        const cached = parse<T>(await kv.get(cacheKey, { cacheTtl: KV_EDGE_CACHE_TTL_SECONDS }));
        if (cached) {
          scheduleTask(writeCacheJson(apiUrl, cached, L1_IMMUTABLE_TTL_SECONDS), defer);
          return cached;
        }
      } catch {
        // KV 读失败回退 D1
      }
    }
    const row = await loader();
    if (row) {
      scheduleTask(writeCacheJson(apiUrl, row, L1_IMMUTABLE_TTL_SECONDS), defer);
      await backfillKv(kv, cacheKey, row, ttlSeconds, defer);
    }
    return row;
  });
  // 不把「查无此行」贴住：一次 miss 可能是瞬时状态，下一请求应重新回源。
  if (value === null) tier.invalidate(cacheKey);
  return value;
}

/** 读 flow 运行版本：L0 → L1 → 三区 R2（零 KV）→ D1。 */
export async function loadFlowRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
  cacheBase?: string,
  env?: Env,
): Promise<FlowVersion> {
  return readImmutableVersionTiered(
    flowRuntimeCache,
    "flow",
    flowId,
    flowVersionId,
    kv,
    ttlSeconds,
    () => readImmutableWithReplicaFallback(db, (s) => loadFlowRuntimeVersion(s, flowId, flowVersionId)),
    defer,
    cacheBase,
    env,
  );
}

/** 读 landing 运行版本：L0 → L1 → 三区 R2（零 KV）→ D1。 */
export async function loadLandingRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  landingId: string,
  landingVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
  cacheBase?: string,
  env?: Env,
): Promise<LandingVersion> {
  return readImmutableVersionTiered(
    landingRuntimeCache,
    "landing",
    landingId,
    landingVersionId,
    kv,
    ttlSeconds,
    () => readImmutableWithReplicaFallback(db, (s) => loadLandingRuntimeVersion(s, landingId, landingVersionId)),
    defer,
    cacheBase,
    env,
  );
}

/** 读 v2 flow delivery 运行版本：L0 → L1 → 三区 R2（零 KV）→ D1。 */
export async function loadFlowDeliveryVersionCached(
  db: Parameters<typeof loadFlowDeliveryVersion>[0],
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
  cacheBase?: string,
  env?: Env,
): Promise<FlowDeliveryVersion> {
  return readImmutableVersionTiered(
    flowDeliveryCache,
    "flow-delivery",
    flowId,
    flowVersionId,
    kv,
    ttlSeconds,
    () => loadFlowDeliveryVersion(db, flowId, flowVersionId),
    defer,
    cacheBase,
    env,
  );
}

export function runtimeVersionCacheKey(type: string, id: string, versionId: string): string {
  return key(type, id, versionId);
}
