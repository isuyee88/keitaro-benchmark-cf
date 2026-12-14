import { describe, expect, it, vi } from "vitest";
import { TieredCache } from "./tiered-cache";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 构造一个时钟可手动推进的 TieredCache。 */
function makeCache<V>(opts: { ttlMs: number; swrMs?: number; maxEntries?: number }) {
  let now = 0;
  const startingAt = now;
  const cache = new TieredCache<string, V>({ ...opts, now: () => startingAt + now });
  const advance = (ms: number): void => {
    now += ms;
  };
  return { cache, advance };
}

describe("TieredCache L0 + SWR + Singleflight", () => {
  it("L0 命中（未过期）直接返回缓存且不再调用 loader", async () => {
    const { cache, advance } = makeCache<number>({ ttlMs: 100, swrMs: 50 });
    const loader = vi.fn(async () => 1);
    expect(await cache.get("a", loader)).toBe(1);
    expect(loader).toHaveBeenCalledTimes(1);

    advance(99);
    expect(await cache.get("a", loader)).toBe(1);
    expect(loader).toHaveBeenCalledTimes(1); // 未过期，不再回源
  });

  it("miss 时经 loader 加载并回填 L0", async () => {
    const { cache } = makeCache<number>({ ttlMs: 100 });
    const loader = vi.fn(async () => 42);
    expect(await cache.get("k1", loader)).toBe(42);
    expect(await cache.get("k1", loader)).toBe(42);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("SWR 期内返回旧值并后台刷新，刷新完成后读到新值", async () => {
    const { cache, advance } = makeCache<number>({ ttlMs: 100, swrMs: 50 });
    // loader：首次返回 1，之后返回 777（模拟回源数据变化）。
    const loader = vi
      .fn()
      .mockImplementationOnce(async () => 1)
      .mockImplementation(async () => 777);
    expect(await cache.get("s", loader)).toBe(1);
    expect(loader).toHaveBeenCalledTimes(1);

    // 推进到过期但在 SWR 窗口内（120 > ttl 100，且 < 100+50=150）。
    advance(120);
    const stale = await cache.get("s", loader);
    expect(stale).toBe(1); // 同步返回旧值
    expect(loader).toHaveBeenCalledTimes(2); // 已触发后台刷新

    // 后台刷新完成后，新值已写回 L0，下一次 get 直接命中新值。
    await vi.waitFor(async () => expect(await cache.get("s", loader)).toBe(777));
    expect(loader).toHaveBeenCalledTimes(2); // 命中新值不再回源
  });

  it("超过 SWR 窗口视作 miss，重新同步加载（不返回旧值）", async () => {
    const { cache, advance } = makeCache<number>({ ttlMs: 100, swrMs: 50 });
    const loader = vi
      .fn()
      .mockImplementationOnce(async () => 1)
      .mockImplementation(async () => 9);
    expect(await cache.get("s", loader)).toBe(1);

    advance(160); // > ttl+swr = 150，已超出 SWR 窗口
    expect(await cache.get("s", loader)).toBe(9); // 不返回旧值，重新回源
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("Singleflight：≥5 并发同 key 只调用一次 loader", async () => {
    const { cache } = makeCache<number>({ ttlMs: 100 });
    const d = deferred<number>();
    const loader = vi.fn(() => d.promise);
    const pending = [0, 1, 2, 3, 4].map(() => cache.get("dup", loader));
    // 并发请求在同一 pending 周期内返回，loader 必须只调用一次。
    expect(loader).toHaveBeenCalledTimes(1);
    d.resolve(7);
    const results = await Promise.all(pending);
    expect(results).toEqual([7, 7, 7, 7, 7]);
    expect(await Promise.all([cache.get("dup", loader), cache.get("dup", loader)])).toEqual([7, 7]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("Singleflight：loader 抛错，所有并发等待者收到同错误且不缓存错误", async () => {
    const { cache } = makeCache<number>({ ttlMs: 100 });
    const d = deferred<number>();
    const loader = vi.fn(() => d.promise);
    const p1 = cache.get("err", loader);
    const p2 = cache.get("err", loader);
    const p3 = cache.get("err", loader);
    d.reject(new Error("boom"));
    await expect(p1).rejects.toThrow("boom");
    await expect(p2).rejects.toThrow("boom");
    await expect(p3).rejects.toThrow("boom");
    expect(loader).toHaveBeenCalledTimes(1);
    // 不缓存错误：下一次 get 重新调用 loader。
    const fix = deferred<number>();
    const loader2 = vi.fn(() => fix.promise);
    const retry = cache.get("err", loader2);
    fix.resolve(5);
    await expect(retry).resolves.toBe(5);
    expect(loader2).toHaveBeenCalledTimes(1);
  });

  it("invalidate / invalidateAll 移除 L0 条目，之后重走 loader", async () => {
    const { cache } = makeCache<number>({ ttlMs: 1000 });
    const loader = vi.fn(async () => 1);
    await cache.get("one", loader);
    await cache.get("two", loader);
    expect(loader).toHaveBeenCalledTimes(2);

    cache.invalidate("one");
    await cache.get("one", loader);
    expect(loader).toHaveBeenCalledTimes(3); // one 被失效后重新回源

    cache.invalidateAll();
    await cache.get("two", loader);
    expect(loader).toHaveBeenCalledTimes(4); // two 也被全量失效后重新回源
  });

  it("LRU 按 maxEntries 淘汰最近最少使用", async () => {
    const { cache } = makeCache<string>({ ttlMs: 1000, maxEntries: 2 });
    // loader 无参调用；用自增下标返回不同值以区分每次回源。
    const values = ["v0", "v1", "v2", "v3", "v4"];
    let i = 0;
    const loader = vi.fn(async () => values[i++]);
    await cache.get("a", loader); // 1: v0
    await cache.get("b", loader); // 2: v1
    await cache.get("c", loader); // 3: v2，触发淘汰（容量 2 → 移除最旧的 "a"）
    expect(loader).toHaveBeenCalledTimes(3);

    expect(await cache.get("b", loader)).toBe("v1"); // b 仍在缓存，不回源
    expect(loader).toHaveBeenCalledTimes(3);

    expect(await cache.get("a", loader)).toBe("v3"); // a 已被淘汰，重新回源
    expect(loader).toHaveBeenCalledTimes(4);
  });

  describe("L0 进程内写栅栏（评审：旧 SWR 刷新不得覆盖新值）", () => {
    it("旧后台刷新晚于权威 set 完成 → 不得覆盖新值（rev1 不回流）", async () => {
      const { cache, advance } = makeCache<string>({ ttlMs: 100, swrMs: 100 });
      await cache.get("k", async () => "rev1"); // 初值 rev1
      advance(150); // 过期但 SWR 窗口内 → 触发后台刷新 A
      const a = deferred<string>();
      const read = cache.get("k", () => a.promise); // A 在途（捕获纪元）
      cache.set("k", "rev2"); // 权威写入 → 纪元 +1
      a.resolve("rev1-stale"); // 旧刷新完成（晚于 set）
      await read;
      await Promise.resolve(); // 让 #load 完成与 finally 落定
      expect(await cache.get("k", async () => "unused")).toBe("rev2"); // 仍是新值
    });

    it("失效后在途刷新不得回填（越过失效的 backfill 丢弃）", async () => {
      const { cache, advance } = makeCache<string>({ ttlMs: 100, swrMs: 100 });
      await cache.get("k", async () => "old");
      advance(150);
      const a = deferred<string>();
      const read = cache.get("k", () => a.promise); // A 在途
      cache.invalidate("k"); // 失效 → 纪元 +1，且清条目
      a.resolve("stale");
      await read;
      await Promise.resolve();
      // 缓存必须为空：随后冷读走 loader 得到新值，而不是借取旧 flight 结果
      expect(await cache.get("k", async () => "fresh")).toBe("fresh");
    });

    it("全量失效拦截所有在途刷新；旧任务结束后新读不受污染", async () => {
      const { cache, advance } = makeCache<string>({ ttlMs: 100, swrMs: 100 });
      await cache.get("k", async () => "old");
      advance(150);
      const a = deferred<string>();
      const read = cache.get("k", () => a.promise);
      cache.invalidateAll(); // 全局失效 → 纪元 +1
      a.resolve("stale");
      await read;
      await Promise.resolve();
      expect(await cache.get("k", async () => "fresh")).toBe("fresh");
    });
  });
});
