// runtime-version-cache.ts —— #379 读侧分级缓存（运行版本，内容寻址、不可变 → 无失效风险）。
// loadFlowRuntimeVersion/loadLandingRuntimeVersion 以 (id, versionId) 精确定位；versionId 是内容哈希，
// 版本一旦写入即不可变。因此按 L0(30m) → L1 Cache API(30d) → L2 KV(30d, edge 24h) → L3 D1 缓存全程安全。
import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { hotPathSession } from "../infra/db";
import { readCacheJson, writeCacheJson } from "./livecfg-cache-store";
import { loadFlowRuntimeVersion, loadLandingRuntimeVersion } from "./runtime-versions";
import { loadFlowDeliveryVersion } from "./runtime-delivery-versions";
import { TieredCache } from "./tiered-cache";

const DEFAULT_TTL_SECONDS = 30 * 86_400;
const KV_EDGE_CACHE_TTL_SECONDS = 86_400;
const L1_IMMUTABLE_TTL_SECONDS = 30 * 86_400;
const DEFAULT_CACHE_BASE = "https://livecfg.internal";

/**
 * L0 有效期。键是内容哈希（不可变），取 30 分钟以显著降低边缘 I/O 与 KV 读额度。
 */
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

function scheduleL1Write(url: string, row: unknown, defer?: DeferTask): void {
  if (!row) return;
  const write = writeCacheJson(url, row, L1_IMMUTABLE_TTL_SECONDS).catch(() => {});
  if (defer) defer(write);
  else void write;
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

/** L0 → L1 Cache API(30d) → KV(30d) → D1 读不可变运行版本（Singleflight 去重）。 */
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
): Promise<T | null> {
  const cacheKey = key(type, id, versionId);
  const apiUrl = l1Url(type, id, versionId, cacheBase);
  const value = await tier.get(cacheKey, async () => {
    const l1 = await readCacheJson(apiUrl, isNonNullObject);
    if (l1) return l1 as unknown as T;
    if (kv && typeof kv.get === "function") {
      try {
        const cached = parse<T>(await kv.get(cacheKey, { cacheTtl: KV_EDGE_CACHE_TTL_SECONDS }));
        if (cached) {
          scheduleL1Write(apiUrl, cached, defer);
          return cached;
        }
      } catch {
        // KV 读失败回退 D1
      }
    }
    const row = await loader();
    if (row) {
      scheduleL1Write(apiUrl, row, defer);
      await backfillKv(kv, cacheKey, row, ttlSeconds, defer);
    }
    return row;
  });
  // 不把「查无此行」贴住：一次 miss 可能是瞬时状态，下一请求应重新回源。
  if (value === null) tier.invalidate(cacheKey);
  return value;
}

/** KV-first 读 flow 运行版本；miss 回退 D1 并回填 L1+KV（写失败不阻断）。L0 + L1 + Singleflight 在前。 */
export async function loadFlowRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
  cacheBase?: string,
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
  );
}

/** KV-first 读 landing 运行版本；同上。 */
export async function loadLandingRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  landingId: string,
  landingVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
  cacheBase?: string,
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
  );
}

/** KV-first 读 v2 flow delivery 运行版本（内容寻址不可变，#753 子系统 A）；miss 回退 D1 并回填 L1+KV。 */
export async function loadFlowDeliveryVersionCached(
  db: Parameters<typeof loadFlowDeliveryVersion>[0],
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
  cacheBase?: string,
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
  );
}

export function runtimeVersionCacheKey(type: string, id: string, versionId: string): string {
  return key(type, id, versionId);
}
