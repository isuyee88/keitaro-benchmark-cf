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
  /** 写入时间戳（`Date.now` 纪元，便于测试伪造时钟）。 */
  insertedAt: number;
  /** 条目实际采用的 TTL（支持按读覆盖 env 驱动 TTL，缺省为实例构造值）。 */
  ttlMs: number;
};

/** L0（isolate 内存 LRU）统一 TTL/容量 —— 全仓仅此一处定义（缓存管理 SSOT，D-P4）。 */
export const CACHE_L0_TTL_MS = 15_000;
export const CACHE_L0_MAX_ENTRIES = 256;

export interface TieredReadOptions {
  /** 本次读取覆盖 TTL（毫秒）；缺省用条目写入时的 TTL。 */
  ttlMs?: number;
  /** 本次读取覆盖 SWR 附加窗口（毫秒）。 */
  swrMs?: number;
  /** 回读状态回调：fresh=新鲜命中，stale=SWR 命中（返回旧值+后台刷新），load=进入 loader。 */
  onRead?: (state: "fresh" | "stale" | "load") => void;
  /** SWR 后台刷新任务可挂到 waitUntil；缺省 fire-and-forget。 */
  defer?: (task: Promise<unknown>) => void;
}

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
  /** 时间源：缺省 `Date.now`（与既有 memo 的 savedAt 语义一致，便于测试伪造时钟）；测试可注入固定时钟。 */
  private readonly now: () => number;
  private readonly lru = new Map<K, L0Entry<V>>();
  private readonly pending = new Map<K, Promise<V>>();
  /**
   * L0 进程内写栅栏（2026-12-13 tracker-strangler 评审：SWR 旧刷新可能覆盖新值）。
   * 任何 `set` / `invalidate` / `invalidateWhere` / `invalidateAll` 都会自增该纪元；
   * 后台刷新（#load）开始时捕获纪元，完成时若纪元已变 → **丢弃结果，不回填**。
   * 内部提交（#commit）不再自增，避免写穿自身被栅栏误伤。跨 isolate 仍由外层 revision 守卫。
   */
  private epoch = 0;

  constructor(opts: TieredCacheOptions) {
    this.ttlMs = opts.ttlMs;
    this.swrMs = opts.swrMs ?? 0;
    this.maxEntries = opts.maxEntries ?? 512;
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * 读热路径：L0 命中直接返回；SWR 期内返回旧值并后台刷新；miss 走 Singleflight 并发去重 loader。
   * 保证同 key 的并发调用只触发一次 loader，所有调用者拿到同一结果或同一错误。
   */
  async get(key: K, loader: () => Promise<V>, opts?: TieredReadOptions): Promise<V> {
    const entry = this.lru.get(key);
    const nowAt = this.now();
    if (entry !== undefined) {
      const ttlMs = opts?.ttlMs ?? entry.ttlMs;
      const swrMs = opts?.swrMs ?? this.swrMs;
      if (nowAt < entry.insertedAt + ttlMs) {
        this.#bumpLru(key);
        opts?.onRead?.("fresh");
        return entry.value;
      }
      if (swrMs > 0 && nowAt < entry.insertedAt + ttlMs + swrMs) {
        this.#bumpLru(key);
        opts?.onRead?.("stale");
        this.#refresh(key, loader, opts);
        return entry.value;
      }
      // 超过 SWR 窗口：视作 miss，先从 LRU 移除再走 Singleflight。
      this.lru.delete(key);
    }
    opts?.onRead?.("load");
    return this.#load(key, loader, opts);
  }

  /** Push-on-Write 用：写 L0（更新时间戳并提升 LRU 次序）；可选覆盖条目 TTL。写前使所有在途刷新失效。 */
  set(key: K, value: V, opts?: { ttlMs?: number }): void {
    this.epoch++;
    this.#commit(key, value, opts);
  }

  /** 内部写穿：仅由持有当前纪元的合法后台刷新调用（不自增纪元，避免自身被栅栏拦截）。 */
  #commit(key: K, value: V, opts?: { ttlMs?: number }): void {
    this.lru.delete(key);
    if (this.lru.size >= this.maxEntries) {
      const oldest = this.lru.keys().next().value as K | undefined;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
    this.lru.set(key, { value, insertedAt: this.now(), ttlMs: opts?.ttlMs ?? this.ttlMs });
  }

  invalidate(key: K): void {
    this.epoch++;
    this.lru.delete(key);
  }

  invalidateAll(): void {
    this.epoch++;
    this.lru.clear();
  }

  /** 定向失效：删除满足谓词的条目（编辑/定向失效时按 key 前缀精确清 L0）；失效同时栅住在途刷新。 */
  invalidateWhere(predicate: (key: K) => boolean): void {
    let matched = false;
    for (const key of [...this.lru.keys()]) {
      if (predicate(key)) {
        matched = true;
        this.lru.delete(key);
      }
    }
    if (matched) this.epoch++;
  }

  /** Singleflight：同 key 正在进行的 loader Promise 共享一次；完成后从 pending 移除，不缓存错误。 */
  #load(key: K, loader: () => Promise<V>, opts?: TieredReadOptions): Promise<V> {
    const existing = this.pending.get(key);
    if (existing !== undefined) return existing;
    // Isolate 单线程：本 promise 已在 pending 中，同 key 的新 #load 只会在这个 finally
    // （决定 p 之前）同批微任务里出现，因此在 finally 删除不会误删新任务。不缓存错误。
    // L0 写栅栏：完成时纪元已变（期间有 set/失效）→ 丢弃结果不回填，防止旧 SWR 覆盖新值。
    const flightEpoch = this.epoch;
    const run = (async () => {
      try {
        const value = await loader();
        if (this.epoch === flightEpoch) this.#commit(key, value, opts);
        return value;
      } finally {
        this.pending.delete(key);
      }
    })();
    this.pending.set(key, run);
    return run;
  }

  /** SWR 后台刷新；刷新失败不影响已返回的旧值（吞错，不缓存错误）。可挂 waitUntil。 */
  #refresh(key: K, loader: () => Promise<V>, opts?: TieredReadOptions): void {
    const task = this.#load(key, loader, opts).catch(() => {
      // 保留旧值；下次 get 视窗口情况再次触发刷新或重新加载。
    });
    if (opts?.defer) opts.defer(task);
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
