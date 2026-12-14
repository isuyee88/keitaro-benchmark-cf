// edge-cache.ts —— 报表/统计结果的 Cache API 读穿缓存（取代原报表 KV 命名空间，#665 M1）。
// 为什么不用 KV：结果只服务少量管理员；KV 每次 miss 都要计一次写（$5/百万）并受单键 1 次/秒限制，
// 而 Cache API 无单独计费、延迟更低。代价：仅本 colo 可见——管理员各 colo 首次未命中会多一次回源，可接受。
// 接口刻意保持 KV 形状（get(key,"json") / put(key,value,{expirationTtl})），调用方读写逻辑不变。
// 键须自带环境与数据集（reportCacheKey），staging 与 prod 共用同一 Worker 时互不串读。
// 用命名缓存 caches.open(EDGE_CACHE_NAME) 而非 caches.default：命名缓存与 zone 内 fetch 共享的缓存隔离，
// 合成主机名 edge-cache.internal 的条目不会被 zone 内任何 fetch 读穿（终审 Important #1）。
// cache.put 无论是否真的存储都返回 undefined，因此命中与否只能从读侧观测：observeEdgeCache +
// serverTimingRecorder 在响应上追加 `Server-Timing: rc;desc=hit|miss|off`，供上线核验。

import { CACHE_L0_MAX_ENTRIES, CACHE_L0_TTL_MS, TieredCache } from "./tiered-cache";
import { recordCacheOutcome } from "./cache-telemetry";

/** 单条缓存值的字节上限：超出不写缓存（报表大页直接回源，不挤占 colo 缓存）。 */
export const EDGE_CACHE_MAX_BYTES = 1024 * 1024;

/** 命名缓存名；改变存储格式时升版本即可整体失效旧条目。 */
export const EDGE_CACHE_NAME = "edge-cache-v1";

/**
 * #753 子系统 A：报表/状态 Cache API 读穿前的 L0 + Singleflight。
 * - 同 isolate 内短窗口（15s）免 Cache API 往返；
 * - 并发相同查询只触发一次 Cache API 读与一次回源计算（Singleflight）。
 */
/** 同 isolate 内短窗口（15s）免 Cache API 往返；并发只触发一次回源（Singleflight）。 */
const edgeL0 = new TieredCache<string, unknown>({ ttlMs: CACHE_L0_TTL_MS, maxEntries: CACHE_L0_MAX_ENTRIES });

/** 测试隔离用：清空模块级 L0 缓存。 */
export function resetEdgeCacheL0(): void {
  edgeL0.invalidateAll();
}

const ORIGIN = "https://edge-cache.internal/v1/";

export function edgeCacheUrl(key: string): string {
  return `${ORIGIN}${encodeURIComponent(key)}`;
}

export interface EdgeJsonCache {
  get<T = unknown>(key: string, type: "json"): Promise<T | null>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export type EdgeCacheOutcome = "hit" | "miss" | "off";

function defaultCache(): Promise<Cache> | undefined {
  const storage = (globalThis as { caches?: { open?: (name: string) => Promise<Cache> } }).caches;
  return typeof storage?.open === "function" ? storage.open(EDGE_CACHE_NAME) : undefined;
}

/** Returns undefined when no Cache API is available (node tests); callers then compute directly. */
export function edgeCache(
  cache: Cache | Promise<Cache> | null | undefined = defaultCache(),
): EdgeJsonCache | undefined {
  if (!cache) return undefined;
  const store = Promise.resolve(cache);
  // An open() rejection must surface as a miss, never as an unhandled rejection.
  store.catch(() => {});
  async function read(key: string): Promise<string | null> {
    try {
      const hit = await (await store).match(new Request(edgeCacheUrl(key)));
      return hit ? await hit.text() : null;
    } catch {
      return null;
    }
  }
  return {
    async get(key: string, type?: "json") {
      const text = await read(key);
      if (text === null || type !== "json") return text;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
    async put(key, value, options) {
      if (new TextEncoder().encode(value).byteLength > EDGE_CACHE_MAX_BYTES) return;
      const ttl = Math.max(1, Math.floor(options?.expirationTtl ?? 60));
      try {
        await (
          await store
        ).put(
          new Request(edgeCacheUrl(key)),
          new Response(value, { headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` } }),
        );
      } catch {
        // A cache write failure never blocks the report response.
      }
    },
  } as EdgeJsonCache;
}

const EDGE_RECORD = Symbol("edgeCacheRecord");
type ObservedEdgeCache = EdgeJsonCache & { [EDGE_RECORD]?: (outcome: EdgeCacheOutcome) => void };

/** Wraps a cache so every read reports hit/miss; an absent cache reports "off" once. */
export function observeEdgeCache(
  cache: EdgeJsonCache | undefined,
  record: (outcome: EdgeCacheOutcome) => void,
): EdgeJsonCache | undefined {
  if (!cache) {
    record("off");
    recordCacheOutcome("report", "bypass", "off");
    return undefined;
  }
  const observed = {
    async get(key: string, type?: "json") {
      const value = await (type === "json" ? cache.get(key, "json") : cache.get(key));
      const outcome = value === null || value === undefined ? "miss" : "hit";
      record(outcome);
      recordCacheOutcome("report", outcome, "cache");
      return value;
    },
    put: (key: string, value: string, options?: { expirationTtl?: number }) => cache.put(key, value, options),
    [EDGE_RECORD]: record,
  } as ObservedEdgeCache;
  return observed;
}

interface HeaderSink {
  header(name: string, value: string, options?: { append?: boolean }): void;
}

/** Records cache outcomes as `Server-Timing: rc;desc=<outcome>` entries on the response. */
export function serverTimingRecorder(c: HeaderSink): (outcome: EdgeCacheOutcome) => void {
  return (outcome) => c.header("Server-Timing", `rc;desc=${outcome}`, { append: true });
}

/**
 * #753 子系统 A：统一 Cache API 读穿 + L0 + Singleflight 入口。
 * - `cache === undefined`（离线单测 / Cache API 不可用 / bypass）直接回源，不入 L0，保持测试隔离。
 * - `cache` 可用时先过 L0 + Singleflight，miss 再查 Cache API，仍 miss 才调 `compute()` 并异步/同步回填。
 * - 计算结果为空值（null/undefined）不写入 Cache API；`onL0Hit` 用于补发 `Server-Timing: rc;desc=hit`。
 */
export async function readThroughEdgeJson<T>(
  cache: EdgeJsonCache | undefined,
  key: string,
  ttlSeconds: number,
  compute: () => Promise<T>,
  onL0Hit?: () => void,
): Promise<T> {
  if (!cache) {
    recordCacheOutcome("report", "bypass", "off");
    return compute();
  }
  const hasEdgeRecord = typeof (cache as ObservedEdgeCache)[EDGE_RECORD] === "function";
  let ranLoader = false;
  const value = (await edgeL0.get(key, async () => {
    ranLoader = true;
    try {
      const hit = await cache.get<T>(key, "json");
      if (hit !== null && hit !== undefined) {
        if (!hasEdgeRecord) recordCacheOutcome("report", "hit", "cache");
        return hit;
      }
      if (!hasEdgeRecord) recordCacheOutcome("report", "miss", "cache");
    } catch {
      if (!hasEdgeRecord) recordCacheOutcome("report", "miss", "cache");
      /* 缓存读失败→回源，不阻断报表/状态页 */
    }
    const computed = await compute();
    if (computed !== null && computed !== undefined) {
      try {
        await cache.put(key, JSON.stringify(computed), { expirationTtl: ttlSeconds });
      } catch {
        /* 缓存写失败不阻断返回 */
      }
    }
    return computed;
  })) as T;
  if (!ranLoader) {
    onL0Hit?.();
    (cache as ObservedEdgeCache)[EDGE_RECORD]?.("hit");
    recordCacheOutcome("report", "hit", "memo");
  }
  if (value === null || value === undefined) edgeL0.invalidate(key);
  return value;
}
