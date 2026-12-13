// read-cached.ts —— 统一 L0 缓存读 port（D-P3，缓存管理最高优先批次）。
//
// 单一入口：业务模块不再各自维护 memo/inFlight/SWR/telmetry，而是持有一个 `CachedReader<T>`
// （内部为 `TieredCache`：L0 LRU + SWR 旧值 + Singleflight 并发去重），并统一接入
// `recordCacheOutcome` 遥测与 waitUntil（响应后不取消后台刷新）。
//
// 约定（保持全仓缓存不变量）：
// - loader 只做「回源」：任何 KV/Cache API/D1 读都要先套用户重试/降级，本 port 不做回源路径判断；
// - TTL/SWR 可按读覆盖（env 驱动 TTL 场景），键由调用方构造（含 version/epoch 分片）；
// - 写端失效用 `invalidate`/`invalidateAll`（编辑/epoch bump 时调用方显式清 L0）。
import { TieredCache } from "./tiered-cache";
import { recordCacheOutcome, type CacheLayer } from "./cache-telemetry";

export type CachedReadState = "hit" | "swr" | "miss";

export interface CachedReaderOptions {
  /** 生产下的默认 TTL（毫秒）；可按读覆盖。 */
  ttlMs: number;
  /** SWR 宽限窗（毫秒），默认 0（关闭）。 */
  swrMs?: number;
  /** L0 LRU 容量上限。 */
  maxEntries?: number;
  /** 遥测 layer 名（recordCacheOutcome 的第一个参数）。 */
  layer: CacheLayer;
  /** 时钟注入（测试可控），缺省 performance.now。 */
  now?: () => number;
}

export interface CachedReadCall<T> {
  key: string;
  /** 回源 loader；只做回源，不做 memo 判断。 */
  loader: () => Promise<T | null>;
  /** 按读覆盖 TTL（毫秒）。 */
  ttlMs?: number;
  /** 按读覆盖 SWR 宽限（毫秒）。 */
  swrMs?: number;
  /** SWR 后台刷新挂到 waitUntil，避免响应后被取消。 */
  defer?: (task: Promise<unknown>) => void;
  /** 命中源回报；缺省仅记遥测。 */
  onSource?: (source: "memo" | "memo_swr" | "memo_miss") => void;
  /** 读状态回报（供调用方做命中率/日志）。 */
  onRead?: (state: CachedReadState) => void;
}

/**
 * 统一 L0 缓存读 port：`read()` 一次性完成 命中/SWR 旧值/单飞回源 与遥测。
 * `set`/`invalidate` 供写端失效闭环（Push-on-Write / 编辑时清 L0）。
 */
export class CachedReader<T> {
  private readonly tier: TieredCache<string, T | null>;
  private readonly layer: CacheLayer;

  constructor(opts: CachedReaderOptions) {
    this.layer = opts.layer;
    this.tier = new TieredCache<string, T | null>({
      ttlMs: opts.ttlMs,
      swrMs: opts.swrMs ?? 0,
      maxEntries: opts.maxEntries ?? 512,
      now: opts.now,
    });
  }

  async read(call: CachedReadCall<T>): Promise<T | null> {
    const observedBox: { value: CachedReadState } = { value: "miss" };
    const value = await this.tier.get(call.key, call.loader, {
      ttlMs: call.ttlMs,
      swrMs: call.swrMs,
      defer: call.defer,
      onRead: (state) => {
        observedBox.value = state === "fresh" ? "hit" : state === "stale" ? "swr" : "miss";
      },
    });
    const observed = observedBox.value;
    const source = observed === "hit" ? "memo" : observed === "swr" ? "memo_swr" : "memo_miss";
    recordCacheOutcome(this.layer, observed === "hit" || observed === "swr" ? "hit" : "miss", source);
    call.onRead?.(observed);
    call.onSource?.(source);
    return value;
  }

  /** Push-on-Write：写 L0（更新时间戳并提升 LRU 次序），覆盖条目 TTL 可选。 */
  set(key: string, value: T | null, opts?: { ttlMs?: number }): void {
    this.tier.set(key, value, opts);
  }

  invalidate(key: string): void {
    this.tier.invalidate(key);
  }

  invalidateAll(): void {
    this.tier.invalidateAll();
  }

  /** 定向失效：按 key 谓词精确清 L0（编辑/定向失效场景）。 */
  invalidateWhere(predicate: (key: string) => boolean): void {
    this.tier.invalidateWhere(predicate);
  }
}
