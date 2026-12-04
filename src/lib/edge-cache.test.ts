import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EDGE_CACHE_MAX_BYTES,
  EDGE_CACHE_NAME,
  edgeCache,
  edgeCacheUrl,
  observeEdgeCache,
  readThroughEdgeJson,
  resetEdgeCacheL0,
  serverTimingRecorder,
} from "./edge-cache";
import { reportCacheKey } from "./report-cache-key";
import { getCacheTelemetrySnapshot, resetCacheTelemetry } from "./cache-telemetry";

/** Minimal in-memory Cache API double: stores Responses by URL and records put metadata. */
function memoryCache() {
  const store = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (req: Request | string) => store.get(typeof req === "string" ? req : req.url)?.clone()),
    put: vi.fn(async (req: Request | string, res: Response) => {
      store.set(typeof req === "string" ? req : req.url, res);
    }),
    delete: vi.fn(async () => true),
  };
  return { cache: cache as unknown as Cache, spy: cache, store };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetEdgeCacheL0();
  resetCacheTelemetry();
});

describe("edgeCache (Cache API adapter with a KV-shaped surface)", () => {
  it("returns undefined when the Cache API is unavailable so callers fall back to compute", () => {
    vi.stubGlobal("caches", undefined);
    expect(edgeCache()).toBeUndefined();
    expect(edgeCache(null)).toBeUndefined();
  });

  it("stores JSON with max-age equal to expirationTtl and reads it back parsed", async () => {
    const { cache, spy } = memoryCache();
    const kv = edgeCache(cache)!;
    await kv.put("stats:v6:campaign:abc", JSON.stringify([{ clicks: 5 }]), { expirationTtl: 120 });
    const [request, response] = spy.put.mock.calls[0];
    expect(String((request as Request).url ?? request)).toBe(edgeCacheUrl("stats:v6:campaign:abc"));
    expect((response as Response).headers.get("cache-control")).toBe("max-age=120");
    expect(await kv.get("stats:v6:campaign:abc", "json")).toEqual([{ clicks: 5 }]);
    expect(await kv.get("stats:v6:campaign:abc")).toBe(JSON.stringify([{ clicks: 5 }]));
  });

  it("returns null on miss and when match throws (never propagates cache faults)", async () => {
    const { cache, spy } = memoryCache();
    const kv = edgeCache(cache)!;
    expect(await kv.get("absent", "json")).toBeNull();
    spy.match.mockRejectedValueOnce(new Error("cache down"));
    expect(await kv.get("absent", "json")).toBeNull();
  });

  it("returns null for unparseable JSON instead of throwing", async () => {
    const { cache } = memoryCache();
    const kv = edgeCache(cache)!;
    await kv.put("bad", "{not json", { expirationTtl: 60 });
    expect(await kv.get("bad", "json")).toBeNull();
  });

  it("does not store payloads larger than the byte budget and swallows put failures", async () => {
    const { cache, spy } = memoryCache();
    const kv = edgeCache(cache)!;
    await kv.put("big", "x".repeat(EDGE_CACHE_MAX_BYTES + 1), { expirationTtl: 60 });
    expect(spy.put).not.toHaveBeenCalled();
    spy.put.mockRejectedValueOnce(new Error("quota"));
    await expect(kv.put("small", "1", { expirationTtl: 60 })).resolves.toBeUndefined();
  });

  it("uses the named edge-cache-v1 cache by default, never the zone-shared caches.default", async () => {
    const named = memoryCache();
    const shared = memoryCache();
    const open = vi.fn(async () => named.cache);
    vi.stubGlobal("caches", { default: shared.cache, open });
    await edgeCache()!.put("k", "1", { expirationTtl: 60 });
    expect(open).toHaveBeenCalledWith(EDGE_CACHE_NAME);
    expect(named.spy.put).toHaveBeenCalledOnce();
    expect(shared.spy.put).not.toHaveBeenCalled();
    expect(await edgeCache()!.get("k")).toBe("1");
  });

  it("treats a failing caches.open as a miss and never throws", async () => {
    vi.stubGlobal("caches", { open: vi.fn(async () => Promise.reject(new Error("no cache"))) });
    const kv = edgeCache()!;
    expect(await kv.get("k", "json")).toBeNull();
    await expect(kv.put("k", "1", { expirationTtl: 60 })).resolves.toBeUndefined();
  });

  it("observeEdgeCache reports hit, miss and off for every read", async () => {
    const { cache } = memoryCache();
    const outcomes: string[] = [];
    const kv = observeEdgeCache(edgeCache(cache), (outcome) => outcomes.push(outcome))!;
    expect(await kv.get("k", "json")).toBeNull();
    await kv.put("k", JSON.stringify({ a: 1 }), { expirationTtl: 60 });
    expect(await kv.get("k", "json")).toEqual({ a: 1 });
    expect(observeEdgeCache(undefined, (outcome) => outcomes.push(outcome))).toBeUndefined();
    expect(outcomes).toEqual(["miss", "hit", "off"]);
  });

  it("serverTimingRecorder appends an rc entry per outcome", () => {
    const header = vi.fn();
    serverTimingRecorder({ header })("hit");
    expect(header).toHaveBeenCalledWith("Server-Timing", "rc;desc=hit", { append: true });
  });

  it("staging and production report keys never collide (shared Worker)", async () => {
    expect(await reportCacheKey("campaign", "staging", ["1"])).not.toBe(
      await reportCacheKey("campaign", "production", ["1"]),
    );
    expect(edgeCacheUrl("a/b c")).toBe("https://edge-cache.internal/v1/a%2Fb%20c");
  });

  it("readThroughEdgeJson uses L0 + singleflight and still records 'hit' via observeEdgeCache", async () => {
    const { cache, spy } = memoryCache();
    const outcomes: string[] = [];
    const observed = observeEdgeCache(edgeCache(cache), (o) => outcomes.push(o));
    let computes = 0;
    const compute = async () => {
      computes += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { total: 42 };
    };

    // 6 concurrent callers -> 1 Cache API read + 1 compute (singleflight)
    const first = await Promise.all(
      Array.from({ length: 6 }, () => readThroughEdgeJson(observed, "rt:k1", 60, compute)),
    );
    expect(first.every((x) => x.total === 42)).toBe(true);
    expect(computes).toBe(1);
    expect(spy.match).toHaveBeenCalledTimes(1);

    // Subsequent read hits L0 (0 Cache API reads) and records "hit"
    const second = await readThroughEdgeJson(observed, "rt:k1", 60, compute);
    expect(second).toEqual({ total: 42 });
    expect(spy.match).toHaveBeenCalledTimes(1);
    expect(outcomes[0]).toBe("miss");
    expect(outcomes.slice(1).every((o) => o === "hit")).toBe(true);
  });

  it("readThroughEdgeJson bypasses L0 when cache is undefined", async () => {
    let n = 0;
    const compute = async () => ({ n: ++n });
    expect(await readThroughEdgeJson(undefined, "rt:off", 60, compute)).toEqual({ n: 1 });
    expect(await readThroughEdgeJson(undefined, "rt:off", 60, compute)).toEqual({ n: 2 });
    const snap = getCacheTelemetrySnapshot().layers.report;
    expect(snap.bypasses).toBe(2);
  });

  it("records report cache hit/miss telemetry for both observed and plain Edge caches", async () => {
    const { cache } = memoryCache();
    const observed = observeEdgeCache(edgeCache(cache), () => {});
    await readThroughEdgeJson(observed, "rt:obs", 60, async () => ({ ok: 1 }));
    await readThroughEdgeJson(observed, "rt:obs", 60, async () => ({ ok: 2 }));
    resetEdgeCacheL0();
    await readThroughEdgeJson(edgeCache(cache), "rt:obs", 60, async () => ({ ok: 3 }));
    const snap = getCacheTelemetrySnapshot().layers.report;
    expect(snap.misses).toBe(1);
    expect(snap.hits).toBe(2);
    expect(snap.sources).toEqual({ cache: 2, memo: 1 });
  });
});
