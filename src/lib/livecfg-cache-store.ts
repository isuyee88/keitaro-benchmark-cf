// src/lib/livecfg-cache-store.ts —— 点击热路径内部配置缓存的命名 Cache API 句柄。
//
// 为什么用 caches.open("livecfg-v1") 而非 caches.default：
//   - 与 zone 内 fetch 共享缓存隔离：内部 `__livecfg` / `.ipdb-cache` 探针不再并入对外
//      HTTP 命中率报表，也不暴露为可被浏览器/第三方直接抓取的公开 URL。
//   - 同一命名缓存被 live-config / offer-capacity / ipdb 三处复用，命中共享。
//
// 缓存内容 TTL 由各方用 CLICK_CONFIG_CACHE_TTL 决定（统一），本模块只负责打开句柄。
export interface LiveConfigApiCache {
  match(request: string | Request): Promise<Response | undefined>;
  put(request: string | Request, response: Response): Promise<void>;
  delete(request: string | Request): Promise<boolean>;
}

const CACHE_NAME = "livecfg-v1";

let openPromise: Promise<LiveConfigApiCache> | null = null;

/**
 * 打开命名缓存。无 caches（node 单测 / 不可用）→ null；调用方据此静默降级为 KV/D1 回源。
 * Promise 在 isolate 内只打开一次并缓存，避免每层重复 open 的开销与并发。
 */
export function liveConfigApiCache(): Promise<LiveConfigApiCache> | null {
  const storage = (globalThis as { caches?: { open?: (name: string) => Promise<unknown> } }).caches;
  if (!storage || typeof storage.open !== "function") return null;
  if (!openPromise) openPromise = storage.open(CACHE_NAME) as Promise<LiveConfigApiCache>;
  return openPromise;
}

/** 测试/运维：清空已打开的句柄（配合 caches 夹具替换）。 */
export function resetLiveConfigApiCache(): void {
  openPromise = null;
}

/**
 * 命名缓存的通用 JSON 读：命中且通过形状校验才返回值；解析失败即删条目并回源。
 * 无 caches / 读写抛错 → undefined（调用方静默降级到 KV/D1）。
 */
export async function readCacheJson<T>(url: string, validate: (value: unknown) => value is T): Promise<T | undefined> {
  const cache = liveConfigApiCache();
  if (!cache) return undefined;
  let res: Response | undefined;
  try {
    res = await (await cache).match(url);
  } catch {
    return undefined;
  }
  if (!res) return undefined;
  try {
    const parsed = JSON.parse(await res.text()) as unknown;
    if (validate(parsed)) return parsed;
  } catch {
    /* 落到删除 + 回源 */
  }
  try {
    await (await cache).delete(url);
  } catch {
    /* 删除失败不影响回源 */
  }
  return undefined;
}

/** 命名缓存的通用 JSON 写（`cache-control: max-age=<ttlSeconds>`）；失败静默。 */
export async function writeCacheJson(url: string, value: unknown, ttlSeconds: number): Promise<void> {
  const cache = liveConfigApiCache();
  if (!cache) return;
  try {
    await (
      await cache
    ).put(url, new Response(JSON.stringify(value), { headers: { "cache-control": `max-age=${ttlSeconds}` } }));
  } catch {
    /* 写失败不影响本次响应 */
  }
}

/** 命名缓存条目删除（仅当前 colo 生效，best-effort）。 */
export async function deleteCacheEntry(url: string): Promise<void> {
  const cache = liveConfigApiCache();
  if (!cache) return;
  try {
    await (await cache).delete(url);
  } catch {
    /* 删除失败由 TTL 兜底 */
  }
}
