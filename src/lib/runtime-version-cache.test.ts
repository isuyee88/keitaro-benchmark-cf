import { afterEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  loadFlowRuntimeVersionCached,
  loadLandingRuntimeVersionCached,
  runtimeVersionCacheKey,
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
