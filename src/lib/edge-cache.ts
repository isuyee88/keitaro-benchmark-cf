// edge-cache.ts —— 报表/统计结果的 Cache API 读穿缓存（取代 AE_STATS_CACHE KV，#665 M1）。
// 为什么不用 KV：结果只服务少量管理员；KV 每次 miss 都要计一次写（$5/百万）并受单键 1 次/秒限制，
// 而 Cache API 无单独计费、延迟更低。代价：仅本 colo 可见——管理员各 colo 首次未命中会多一次回源，可接受。
// 接口刻意保持 KV 形状（get(key,"json") / put(key,value,{expirationTtl})），调用方读写逻辑不变。
// 键须自带环境与数据集（reportCacheKey），staging 与 prod 共用同一 Worker 时互不串读。

/** 单条缓存值的字节上限：超出不写缓存（报表大页直接回源，不挤占 colo 缓存）。 */
export const EDGE_CACHE_MAX_BYTES = 1024 * 1024;

const ORIGIN = "https://edge-cache.internal/v1/";

export function edgeCacheUrl(key: string): string {
  return `${ORIGIN}${encodeURIComponent(key)}`;
}

export interface EdgeJsonCache {
  get<T = unknown>(key: string, type: "json"): Promise<T | null>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

function defaultCache(): Cache | undefined {
  return (globalThis as { caches?: { default?: Cache } }).caches?.default;
}

/** Returns undefined when no Cache API is available (node tests, workers.dev); callers then compute directly. */
export function edgeCache(cache: Cache | null | undefined = defaultCache()): EdgeJsonCache | undefined {
  if (!cache) return undefined;
  const store = cache;
  async function read(key: string): Promise<string | null> {
    try {
      const hit = await store.match(new Request(edgeCacheUrl(key)));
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
        await store.put(
          new Request(edgeCacheUrl(key)),
          new Response(value, { headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` } }),
        );
      } catch {
        // A cache write failure never blocks the report response.
      }
    },
  } as EdgeJsonCache;
}
