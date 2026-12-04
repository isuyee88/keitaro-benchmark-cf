/**
 * src/infra/cache/index.test.ts —— 统一缓存门面契约测试。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getCacheTelemetrySnapshot,
  invalidateKvKey,
  readThroughKvJson,
  resetCacheTelemetry,
  resetKvCacheL0,
  writeThroughKvJson,
  type KvLike,
} from "./index";

function makeCountingKv() {
  const store = new Map<string, string>();
  const get = vi.fn(async (k: string) => store.get(k) ?? null);
  const put = vi.fn(async (k: string, v: string) => {
    store.set(k, v);
  });
  const del = vi.fn(async (k: string) => {
    store.delete(k);
  });
  return { kv: { get, put, delete: del } as KvLike, get, put, del, store };
}

describe("src/infra/cache facade", () => {
  afterEach(() => {
    resetKvCacheL0();
    resetCacheTelemetry();
  });

  it("readThroughKvJson dedupes concurrent misses via singleflight and serves subsequent reads from L0", async () => {
    const { kv, get, put } = makeCountingKv();
    let loads = 0;
    const loader = async () => {
      loads += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true, count: 7 };
    };

    const batch = await Promise.all(Array.from({ length: 6 }, () => readThroughKvJson(kv, "k:single", 120, loader)));
    expect(batch.every((r) => r.count === 7)).toBe(true);
    expect(loads).toBe(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);

    // 二次读取命中 L0，0 次 KV get
    const second = await readThroughKvJson(kv, "k:single", 120, loader);
    expect(second).toEqual({ ok: true, count: 7 });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("readThroughKvJson does not cache null misses", async () => {
    const { kv, get, put } = makeCountingKv();
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return null;
    };
    expect(await readThroughKvJson(kv, "k:null", 60, loader)).toBeNull();
    expect(await readThroughKvJson(kv, "k:null", 60, loader)).toBeNull();
    expect(calls).toBe(2);
    expect(get).toHaveBeenCalledTimes(2);
    expect(put).not.toHaveBeenCalled();
  });

  it("writeThroughKvJson updates L0 and invalidateKvKey clears both L0 and KV", async () => {
    const { kv, get, del } = makeCountingKv();
    await writeThroughKvJson(kv, "k:wt", { v: 1 }, 60);
    const loader = vi.fn(async () => ({ v: 99 }));
    expect(await readThroughKvJson(kv, "k:wt", 60, loader)).toEqual({ v: 1 });
    expect(get).not.toHaveBeenCalled();
    expect(loader).not.toHaveBeenCalled();

    await invalidateKvKey(kv, "k:wt");
    expect(del).toHaveBeenCalledWith("k:wt");
    expect(await readThroughKvJson(kv, "k:wt", 60, loader)).toEqual({ v: 99 });
  });

  it("readThroughKvJson bypasses L0 when kv is undefined", async () => {
    let n = 0;
    const loader = async () => ++n;
    expect(await readThroughKvJson(undefined, "k:nokv", 60, loader)).toBe(1);
    expect(await readThroughKvJson(undefined, "k:nokv", 60, loader)).toBe(2);
    const snap = getCacheTelemetrySnapshot().layers["kv-store"];
    expect(snap.bypasses).toBe(2);
  });

  it("records kv-store hit/miss telemetry across origin, kv and L0 memo", async () => {
    const { kv } = makeCountingKv();
    await readThroughKvJson(kv, "k:tel", 60, async () => ({ v: 1 }));
    await readThroughKvJson(kv, "k:tel", 60, async () => ({ v: 2 }));
    resetKvCacheL0();
    await readThroughKvJson(kv, "k:tel", 60, async () => ({ v: 3 }));
    const snap = getCacheTelemetrySnapshot().layers["kv-store"];
    expect(snap.misses).toBe(1);
    expect(snap.hits).toBe(2);
    expect(snap.sources).toEqual({ origin: 1, memo: 1, kv: 1 });
  });
});
