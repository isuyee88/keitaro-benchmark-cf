import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EDGE_CACHE_MAX_BYTES,
  EDGE_CACHE_NAME,
  edgeCache,
  edgeCacheUrl,
  observeEdgeCache,
  serverTimingRecorder,
} from "./edge-cache";
import { reportCacheKey } from "./report-cache-key";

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

afterEach(() => vi.unstubAllGlobals());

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
});
