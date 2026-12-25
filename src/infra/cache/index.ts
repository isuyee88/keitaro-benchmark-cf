/**
 * src/infra/cache/index.ts —— 统一缓存入口门面（#753 子系统 A + #719 后端 infra 层）。
 *
 * 为什么存在：
 *   - 仓库此前存在多套缓存模块（`tiered-cache.ts`、`edge-cache.ts`、`kv-store.ts`、`cache.ts`、
 *     `cache-telemetry.ts`）以及 146 处分散在 37 个文件里的裸 KV `get/put/delete` 调用。
 *   - 收敛为单一门面后：
 *       1) 统一出口：L0 (`TieredCache`)、L1 (`edgeCache` / `readThroughEdgeJson`)、
 *          L2 (`readKvText` / `readKvJson` / `writeKvText` / `writeKvJson` / `deleteKvKey`)、
 *          TTL 单一真源 (`CACHE_TTL`) 与可观测打点 (`recordCacheOutcome`)；
 *       2) 提供 `readThroughKvJson()`：在 KV 之上自动叠加 isolate 内 L0 + Singleflight 去重，
 *          避免并发冷读重复消耗 KV 额度（#753「KV 读 ↓85%」）。
 */
import { CACHE_L0_MAX_ENTRIES, CACHE_L0_TTL_MS, TieredCache } from "../../lib/tiered-cache";
import { recordCacheOutcome } from "../../lib/cache-telemetry";
import { deleteKvKey as deleteKvKeyInternal, readKvJson, writeKvJson, type KvLike } from "../../lib/kv-store";

export { CACHE_TTL, type AppContext } from "../../lib/cache";
export {
  CACHE_LAYERS,
  getCacheTelemetrySnapshot,
  recordCacheOutcome,
  resetCacheTelemetry,
  type CacheLayer,
  type CacheOutcome,
} from "../../lib/cache-telemetry";
export {
  EDGE_CACHE_MAX_BYTES,
  EDGE_CACHE_NAME,
  edgeCache,
  edgeCacheUrl,
  observeEdgeCache,
  readThroughEdgeJson,
  resetEdgeCacheL0,
  serverTimingRecorder,
  type EdgeCacheOutcome,
  type EdgeJsonCache,
} from "../../lib/edge-cache";
export {
  KV_MIN_EXPIRATION_TTL_SECONDS,
  deleteKvKey,
  listKvKeys,
  readKvArrayBufferStatus,
  readKvJson,
  readKvText,
  readKvTextStatus,
  readKvTextStrict,
  writeKvArrayBuffer,
  writeKvJson,
  writeKvText,
  writeKvTextStrict,
  type BinaryKvLike,
  type KvBinaryStatusResult,
  type KvLike,
  type KvListResult,
  type KvTextStatusResult,
} from "../../lib/kv-store";
export { TieredCache, type TieredCacheOptions } from "../../lib/tiered-cache";

const kvL0 = new TieredCache<string, unknown>({ ttlMs: CACHE_L0_TTL_MS, maxEntries: CACHE_L0_MAX_ENTRIES });

/** 测试隔离用：清空 KV 读穿的模块级 L0 缓存。 */
export function resetKvCacheL0(): void {
  kvL0.invalidateAll();
}

/**
 * 统一 KV 读穿（L0 + Singleflight → KV → 回源 loader → 回填 KV）。
 * - `kv` 为空（离线单测 / 未绑定）时直接调 `loader()`，不入 L0，保持测试隔离。
 * - `loader()` 返回 `null`/`undefined` 时不写入 KV 且从 L0 清除，避免把瞬时 miss 贴住。
 */
export async function readThroughKvJson<T>(
  kv: KvLike | undefined | null,
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
): Promise<T> {
  if (!kv) {
    recordCacheOutcome("kv-store", "bypass", "no-kv");
    return loader();
  }
  let ranLoader = false;
  const value = (await kvL0.get(key, async () => {
    ranLoader = true;
    const cached = await readKvJson<T>(kv, key);
    if (cached !== null) {
      recordCacheOutcome("kv-store", "hit", "kv");
      return cached;
    }
    recordCacheOutcome("kv-store", "miss", "origin");
    const computed = await loader();
    if (computed !== null && computed !== undefined) {
      await writeKvJson(kv, key, computed, ttlSeconds);
    }
    return computed;
  })) as T;
  if (!ranLoader) recordCacheOutcome("kv-store", "hit", "memo");
  if (value === null || value === undefined) kvL0.invalidate(key);
  return value;
}

/** 写穿 + 同步刷新 L0，避免同 isolate 写后读到旧值。 */
export async function writeThroughKvJson<T>(
  kv: KvLike | undefined | null,
  key: string,
  value: T,
  ttlSeconds?: number,
): Promise<boolean> {
  const ok = await writeKvJson(kv, key, value, ttlSeconds);
  if (kv) kvL0.set(key, value);
  return ok;
}

/** 删除 KV 键并同步失效 L0。 */
export async function invalidateKvKey(kv: KvLike | undefined | null, key: string): Promise<boolean> {
  kvL0.invalidate(key);
  return deleteKvKeyInternal(kv, key);
}

/** 仅做连通性探测（Status 页用）：KV 可读（即使 key 不存在）→ true，缺失或抛错 → false。 */
export async function probeKv(kv: KvLike | undefined | null, key = "__status_probe__"): Promise<boolean> {
  if (!kv || typeof kv.get !== "function") return false;
  try {
    await kv.get(key);
    return true;
  } catch {
    return false;
  }
}
