// runtime-version-cache.ts —— #379 读侧分级缓存（运行版本，内容寻址、不可变 → 无失效风险）。
// loadFlowRuntimeVersion/loadLandingRuntimeVersion 以 (id, versionId) 精确定位；versionId 是内容哈希，
// 版本一旦写入即不可变。因此按 KV(key=(type,id,versionId)) 缓存是全程正确的（无需失效）。
//
// 2026-12-04 #753 子系统 A 接入：本模块原先只有 L2(KV)→L3(D1)，且**并发冷读无去重**
// （同 isolate 多请求同时读同一个 version 会各自打一次 KV，miss 时各自打一次 D1≈170ms）。
// 现接入 TieredCache 获得：
//   - **L0（isolate 内存）**：重复读免 KV 往返（KV 命中约 5ms → ~0ms）。
//   - **Singleflight**：同 key 并发冷读只回源一次，消除冷击尖峰。
// 因为键是内容寻址不可变的，L0 用长 TTL 是正确且安全的（不存在失效问题）。
import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { hotPathSession } from "../infra/db";
import { loadFlowRuntimeVersion, loadLandingRuntimeVersion } from "./runtime-versions";
import { loadFlowDeliveryVersion } from "./runtime-delivery-versions";
import { TieredCache } from "./tiered-cache";

const DEFAULT_TTL_SECONDS = 86_400;

/**
 * L0 有效期。键是内容哈希（不可变），因此可安全取较长窗口；
 * 取 10 分钟以显著降低 KV 读额度，同时保证 isolate 重建后自然回到 KV。
 */
const L0_TTL_MS = 10 * 60 * 1000;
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

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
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

/** KV-first 读 flow 运行版本；miss 回退 D1 并回填 KV（写失败不阻断）。L0 + Singleflight 在前。 */
export async function loadFlowRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
): Promise<FlowVersion> {
  const cacheKey = key("flow", flowId, flowVersionId);
  const value = await flowRuntimeCache.get(cacheKey, async () => {
    if (kv && typeof kv.get === "function") {
      try {
        const cached = parse<FlowVersion>(await kv.get(cacheKey, { cacheTtl: 3600 }));
        if (cached) return cached;
      } catch {
        // KV 读失败回退 D1
      }
    }
    const row = await readImmutableWithReplicaFallback(db, (s) => loadFlowRuntimeVersion(s, flowId, flowVersionId));
    await backfillKv(kv, cacheKey, row, ttlSeconds, defer);
    return row;
  });
  // 不把「查无此行」贴住：一次 miss 可能是瞬时状态，下一请求应重新回源。
  if (value === null) flowRuntimeCache.invalidate(cacheKey);
  return value;
}

/** KV-first 读 landing 运行版本；同上。 */
export async function loadLandingRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  landingId: string,
  landingVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
): Promise<LandingVersion> {
  const cacheKey = key("landing", landingId, landingVersionId);
  const value = await landingRuntimeCache.get(cacheKey, async () => {
    if (kv && typeof kv.get === "function") {
      try {
        const cached = parse<LandingVersion>(await kv.get(cacheKey, { cacheTtl: 3600 }));
        if (cached) return cached;
      } catch {
        // KV 读失败回退 D1
      }
    }
    const row = await readImmutableWithReplicaFallback(db, (s) =>
      loadLandingRuntimeVersion(s, landingId, landingVersionId),
    );
    await backfillKv(kv, cacheKey, row, ttlSeconds, defer);
    return row;
  });
  if (value === null) landingRuntimeCache.invalidate(cacheKey);
  return value;
}

/** KV-first 读 v2 flow delivery 运行版本（内容寻址不可变，#753 子系统 A）；miss 回退 D1 并回填 KV。 */
export async function loadFlowDeliveryVersionCached(
  db: Parameters<typeof loadFlowDeliveryVersion>[0],
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  defer?: DeferTask,
): Promise<FlowDeliveryVersion> {
  const cacheKey = key("flow-delivery", flowId, flowVersionId);
  const value = await flowDeliveryCache.get(cacheKey, async () => {
    if (kv && typeof kv.get === "function") {
      try {
        const cached = parse<FlowDeliveryVersion>(await kv.get(cacheKey, { cacheTtl: 3600 }));
        if (cached) return cached;
      } catch {
        // KV 读失败回退 D1
      }
    }
    const row = await loadFlowDeliveryVersion(db, flowId, flowVersionId);
    await backfillKv(kv, cacheKey, row, ttlSeconds, defer);
    return row;
  });
  if (value === null) flowDeliveryCache.invalidate(cacheKey);
  return value;
}

export function runtimeVersionCacheKey(type: string, id: string, versionId: string): string {
  return key(type, id, versionId);
}
