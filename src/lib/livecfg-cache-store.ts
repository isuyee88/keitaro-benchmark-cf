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
