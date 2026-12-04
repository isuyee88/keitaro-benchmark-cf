import { afterEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  loadFlowRuntimeVersionCached,
  loadLandingRuntimeVersionCached,
  runtimeVersionCacheKey,
  resetRuntimeVersionCache,
} from "./runtime-version-cache";

/** 内存 KV（读写可见，供断言 KV 命中避开 D1 / 回填）。 */
class MemoryKV {
  private m = new Map<string, string>();
  async get(k: string) {
    return this.m.get(k) ?? null;
  }
  async put(k: string, v: string, _o?: { expirationTtl?: number }) {
    this.m.set(k, v);
  }
  count() {
    return this.m.size;
  }
}

describe("#379 runtime version KV read-cache", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  afterEach(async () => {
    await DB?.close();
  });

  it("uses the immutable content key (no invalidation needed)", () => {
    expect(runtimeVersionCacheKey("flow", "f1", "abc123")).toBe("rv:flow:f1:abc123");
  });

  it("short-circuits to KV on hit and does NOT touch D1 (read-side latency win)", async () => {
    const kv = new MemoryKV();
    const cached = { id: "f1", state: "active", offerId: "o1" };
    await kv.put(runtimeVersionCacheKey("flow", "f1", "hash"), JSON.stringify(cached));
    const explodingDb = {
      prepare: () => {
        throw new Error("D1 must not be reached on cache hit");
      },
    };
    const got = await loadFlowRuntimeVersionCached(explodingDb as never, kv as never, "f1", "hash");
    expect(got).toEqual(cached);
  });

  it("falls back to D1 on miss and returns the D1 result", async () => {
    DB = await createTestD1();
    const kv = new MemoryKV();
    const v64 = "a".repeat(64);
    // flow/landing 表空 → D1 返回 null（合法）→ 缓存返回 null，不抛错。
    const got = await loadFlowRuntimeVersionCached(DB, kv as never, "flow1", v64);
    expect(got).toBeNull();
    const gl = await loadLandingRuntimeVersionCached(DB, kv as never, "landing1", v64);
    expect(gl).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// #753 子系统 A：L0 + Singleflight 接入契约（2026-12-04）
// ---------------------------------------------------------------------------

describe("#753 L0 + singleflight in runtime version cache", () => {
  /** 计数 KV：断言 L0 命中后不再触达 KV。 */
  class CountingKV {
    gets = 0;
    puts = 0;
    private m = new Map<string, string>();
    async get(k: string) {
      this.gets += 1;
      return this.m.get(k) ?? null;
    }
    async put(k: string, v: string, _o?: { expirationTtl?: number }) {
      this.puts += 1;
      this.m.set(k, v);
    }
  }

  afterEach(() => resetRuntimeVersionCache());

  it("serves the second read from L0 without touching KV", async () => {
    resetRuntimeVersionCache();
    const kv = new CountingKV();
    await kv.put(runtimeVersionCacheKey("flow", "f9", "h9"), JSON.stringify({ id: "f9" }));
    const before = kv.gets;

    const first = await loadFlowRuntimeVersionCached({} as never, kv as never, "f9", "h9");
    const second = await loadFlowRuntimeVersionCached({} as never, kv as never, "f9", "h9");

    expect(first).toEqual({ id: "f9" });
    expect(second).toEqual({ id: "f9" });
    // 第一次可能命中 KV，第二次必须走 L0 → KV 读次数不增加
    expect(kv.gets).toBe(before + 1);
  });

  it("dedupes concurrent cold reads (singleflight): one KV read for N callers", async () => {
    resetRuntimeVersionCache();
    const kv = new CountingKV();
    await kv.put(runtimeVersionCacheKey("landing", "l1", "hh"), JSON.stringify({ id: "l1" }));
    const before = kv.gets;

    const results = await Promise.all(
      Array.from({ length: 8 }, () => loadLandingRuntimeVersionCached({} as never, kv as never, "l1", "hh")),
    );

    expect(results.every((r) => JSON.stringify(r) === JSON.stringify({ id: "l1" }))).toBe(true);
    // 8 个并发调用只应触发 1 次 KV 读
    expect(kv.gets).toBe(before + 1);
  });

  it("does not memoize a miss, so a later request re-reads", async () => {
    resetRuntimeVersionCache();
    let calls = 0;
    const missingKv = {
      async get() {
        calls += 1;
        return null;
      },
      async put() {},
    };
    const db = {
      prepare: () => {
        throw new Error("D1 reached (expected for miss path)");
      },
    };

    await expect(loadFlowRuntimeVersionCached(db as never, missingKv as never, "nope", "v0")).rejects.toThrow();
    const afterFirst = calls;
    await expect(loadFlowRuntimeVersionCached(db as never, missingKv as never, "nope", "v0")).rejects.toThrow();
    // miss 未被 L0 贴住 → 第二次仍重新读 KV
    expect(calls).toBeGreaterThan(afterFirst);
  });

  it("resetRuntimeVersionCache clears L0 so the next read goes back to KV", async () => {
    resetRuntimeVersionCache();
    const kv = new CountingKV();
    await kv.put(runtimeVersionCacheKey("flow", "f7", "h7"), JSON.stringify({ id: "f7" }));
    await loadFlowRuntimeVersionCached({} as never, kv as never, "f7", "h7");
    const mid = kv.gets;
    resetRuntimeVersionCache();
    await loadFlowRuntimeVersionCached({} as never, kv as never, "f7", "h7");
    expect(kv.gets).toBe(mid + 1);
  });
});
