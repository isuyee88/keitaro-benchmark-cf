// src/lib/tiered-cache.ts —— 热路径缓存唯一入口（对齐 #753 子系统 A 分级缓存引擎骨架）。
//
// 本文件只落地 **L0（Isolate 内存 LRU + SWR）** 与 **Singleflight（同 isolate 并发冷击共享同一 Promise）**：
//   - L0 命中（未过期 `ttlMs`）：直接返回。
//   - SWR（过期但仍在 `ttlMs + swrMs` 窗口内）：同步返回旧值，并后台 fire-and-forget 触发一次刷新。
//   - miss（无缓存或超过 SWR 窗口）：经 Singleflight 并发去重，同 key 只调用一次 loader。
//
// L1(Cache API) / L2(KV) 回填与五套缓存合并由后续 A2-A6 任务负责，本文件仅搭骨架 + L0 + Singleflight，
// 不迁移现有 five 套缓存实现。Workers isolate 单线程，无需加锁；pending map 仅做并发去重。

type L0Entry<V> = {
  value: V;
  /** `performance.now()` 纪元内的写入时间戳；由 `performance.now()` 注入以便测试可控。 */
  insertedAt: number;
};

export interface TieredCacheOptions {
  /** 新值的有效期（毫秒）。命中窗口 `[insertedAt, insertedAt + ttlMs)`。 */
  ttlMs: number;
  /** SWR 附加窗口（毫秒）。过期但仍在 `ttlMs + swrMs` 内 → 返回旧值 + 后台刷新。默认 0（关闭 SWR）。 */
  swrMs?: number;
  /** L0 LRU 容量上限，按最近访问淘汰最近最少使用的条目。默认 512。 */
  maxEntries?: number;
  /** 时间源，默认 `performance.now`；测试注入固定时钟。 */
  now?: () => number;
}

export class TieredCache<K = string, V = unknown> {
  private readonly ttlMs: number;
  private readonly swrMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly lru = new Map<K, L0Entry<V>>();
  private readonly pending = new Map<K, Promise<V>>();

  constructor(opts: TieredCacheOptions) {
    this.ttlMs = opts.ttlMs;
    this.swrMs = opts.swrMs ?? 0;
    this.maxEntries = opts.maxEntries ?? 512;
    this.now = opts.now ?? (() => performance.now());
  }

  /**
   * 读热路径：L0 命中直接返回；SWR 期内返回旧值并后台刷新；miss 走 Singleflight 并发去重 loader。
   * 保证同 key 的并发调用只触发一次 loader，所有调用者拿到同一结果或同一错误。
   */
  async get(key: K, loader: () => Promise<V>): Promise<V> {
    const entry = this.lru.get(key);
    const nowAt = this.now();
    if (entry !== undefined) {
      if (nowAt < entry.insertedAt + this.ttlMs) {
        this.#bumpLru(key);
        return entry.value;
      }
      if (this.swrMs > 0 && nowAt < entry.insertedAt + this.ttlMs + this.swrMs) {
        this.#bumpLru(key);
        this.#refresh(key, loader);
        return entry.value;
      }
      // 超过 SWR 窗口：视作 miss，先从 LRU 移除再走 Singleflight。
      this.lru.delete(key);
    }
    return this.#load(key, loader);
  }

  /** Push-on-Write 用：写 L0（更新时间戳并提升 LRU 次序）。 */
  set(key: K, value: V): void {
    this.lru.delete(key);
    if (this.lru.size >= this.maxEntries) {
      const oldest = this.lru.keys().next().value as K | undefined;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
    this.lru.set(key, { value, insertedAt: this.now() });
  }

  invalidate(key: K): void {
    this.lru.delete(key);
  }

  invalidateAll(): void {
    this.lru.clear();
  }

  /** Singleflight：同 key 正在进行的 loader Promise 共享一次；完成后从 pending 移除，不缓存错误。 */
  #load(key: K, loader: () => Promise<V>): Promise<V> {
    const existing = this.pending.get(key);
    if (existing !== undefined) return existing;
    // Isolate 单线程：本 promise 已在 pending 中，同 key 的新 #load 只会在这个 finally
    // （决定 p 之前）同批微任务里出现，因此在 finally 删除不会误删新任务。不缓存错误。
    const run = (async () => {
      try {
        const value = await loader();
        this.set(key, value);
        return value;
      } finally {
        this.pending.delete(key);
      }
    })();
    this.pending.set(key, run);
    return run;
  }

  /** SWR 后台刷新：fire-and-forget；刷新失败不影响已返回的旧值（吞错，不缓存错误）。 */
  #refresh(key: K, loader: () => Promise<V>): void {
    void this.#load(key, loader).catch(() => {
      // 保留旧值；下次 get 视窗口情况再次触发刷新或重新加载。
    });
  }

  /** 提升 LRU 访问次序（Map 以插入顺序为迭代序，末尾 = 最新）。 */
  #bumpLru(key: K): void {
    const entry = this.lru.get(key);
    if (entry === undefined) return;
    this.lru.delete(key);
    this.lru.set(key, entry);
  }
}

/**
 * SWR 后台刷新单飞助手：同 key 同时只保留一个后台任务（防回源惊群）。
 * 任务吞掉异常（保留旧值，下次 get 视窗口再次触发）；`defer` 提供时挂到 waitUntil 以免响应后被取消。
 * 流程：`inFlight` 命中则跳过；否则注册任务 → 不 await（fire-and-forget / defer）。
 */
export function scheduleSwrRefresh<K>(
  inFlight: Map<K, Promise<void>>,
  key: K,
  refresh: () => Promise<unknown>,
  defer?: (task: Promise<unknown>) => void,
): void {
  if (inFlight.has(key)) return;
  const run = (async () => {
    try {
      await refresh();
    } catch {
      // 吞错：保留旧值，不做后台重试风暴。
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, run);
  if (defer) defer(run);
}
