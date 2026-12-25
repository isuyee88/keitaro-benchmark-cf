import { beforeEach, describe, expect, it } from "vitest";
import {
  IPDB_FLAT_CACHE_SWR_DEFAULT_SEC,
  ipdbFlatCacheHeaders,
  ipdbFlatFormat,
  ipdbFlatReadEnabled,
  ipdbFlatL0TtlMs,
  isFlatReindexDue,
  loadFlatIpSnapshot,
  readFlatSnapshotMeta,
  resetFlatSnapshotMemo,
} from "./ipdb-flat-cache";
import { IPDB_FLAT_KEY, IPDB_FLAT_META_KEY, buildFlatSnapshot, serializeFlatSnapshot } from "./ip-reputation-flat";
import { IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary } from "./ip-reputation-flat-binary";
import { buildIpIndex } from "./ip-reputation-index";

class MemoryKV {
  readonly values = new Map<string, string | ArrayBuffer>();
  gets = 0;
  async get(key: string, options?: { type?: string }): Promise<string | ArrayBuffer | null> {
    this.gets += 1;
    const value = this.values.get(key);
    if (value === undefined) return null;
    if (options?.type === "arrayBuffer") return value instanceof ArrayBuffer ? value : null;
    return typeof value === "string" ? value : null;
  }
  async put(key: string, value: string | ArrayBuffer): Promise<void> {
    this.values.set(key, value);
  }
}

function snapshotFor(generation: string, builtAt = "2026-12-15T00:00:00.000Z") {
  return buildFlatSnapshot(buildIpIndex(new Map(), []), { generation, builtAt });
}

function envFor(kv: MemoryKV, extra: Record<string, string> = {}) {
  return {
    IP_DB_CACHE: kv as never,
    CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400",
    IPDB_FLAT_L0_TTL_SEC: "60",
    IPDB_FLAT_L0_SWR_SEC: "120",
    IPDB_FLAT_CACHE_MAX_AGE_SEC: "86400",
    IPDB_FLAT_CACHE_SWR_SEC: "604800",
    IPDB_REBUILD_INTERVAL_HOURS: "168",
    ...extra,
  };
}

describe("ipdb-flat-cache: L0 SWR + tiered entrypoint + KV fallback", () => {
  beforeEach(() => resetFlatSnapshotMemo());

  it("loads v4 binary from KV when entrypoint is unavailable, then serves from L0 memo", async () => {
    const kv = new MemoryKV();
    kv.values.set(IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary(snapshotFor("g1")));
    const env = envFor(kv);
    const first = await loadFlatIpSnapshot(env, null, undefined, 1_000_000);
    expect(first?.snapshot.generation).toBe("g1");
    expect(first?.snapshot.v).toBe(4);
    expect(first?.source).toBe("kv");
    expect(kv.gets).toBe(1);
    const second = await loadFlatIpSnapshot(env, null, undefined, 1_000_000 + 30_000);
    expect(second?.source).toBe("memo");
    expect(second?.snapshot.generation).toBe("g1");
    expect(kv.gets).toBe(1);
  });

  it("falls back to v3 JSON in KV when v4 binary is absent, and honors IPDB_FLAT_FORMAT=json rollback", async () => {
    const kv = new MemoryKV();
    kv.values.set(IPDB_FLAT_KEY, serializeFlatSnapshot(snapshotFor("v3-fallback")));
    const fallback = await loadFlatIpSnapshot(envFor(kv), null, undefined, 1_500_000);
    expect(fallback?.snapshot.generation).toBe("v3-fallback");
    expect(fallback?.snapshot.v).toBe(3);
    expect(fallback?.source).toBe("kv");
    expect(kv.gets).toBe(2);

    resetFlatSnapshotMemo();
    kv.gets = 0;
    const jsonForced = await loadFlatIpSnapshot(envFor(kv, { IPDB_FLAT_FORMAT: "json" }), null, undefined, 1_600_000);
    expect(jsonForced?.snapshot.generation).toBe("v3-fallback");
    expect(kv.gets).toBe(1);
  });

  it("prefers binary /__ipdb/flat-bin entrypoint, falls back to /__ipdb/flat JSON, then KV", async () => {
    const kv = new MemoryKV();
    kv.values.set(IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary(snapshotFor("kv-gen")));
    const env = envFor(kv);
    const cachedBin = encodeFlatSnapshotBinary(snapshotFor("cache-bin-gen"));
    const paths: string[] = [];
    const exports = {
      IpdbSnapshot: {
        fetch: async (req: RequestInfo | URL) => {
          const url = typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url;
          paths.push(new URL(url).pathname);
          return new Response(cachedBin, {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
              "cf-cache-status": "HIT",
            },
          });
        },
      },
    };
    const hit = await loadFlatIpSnapshot(env, exports, undefined, 2_000_000);
    expect(hit?.snapshot.generation).toBe("cache-bin-gen");
    expect(hit?.snapshot.v).toBe(4);
    expect(hit?.source).toBe("cache");
    expect(hit?.cacheStatus).toBe("HIT");
    expect(paths).toEqual(["/__ipdb/flat-bin"]);
    expect(kv.gets).toBe(0);

    // /__ipdb/flat-bin 503 → 自动平滑回退 /__ipdb/flat (v3 JSON)
    resetFlatSnapshotMemo();
    const cachedJson = serializeFlatSnapshot(snapshotFor("cache-json-gen"));
    const fallbackPaths: string[] = [];
    const jsonFallbackEntrypoint = {
      IpdbSnapshot: {
        fetch: async (req: RequestInfo | URL) => {
          const url = typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url;
          const p = new URL(url).pathname;
          fallbackPaths.push(p);
          if (p === "/__ipdb/flat-bin") return new Response("missing", { status: 503 });
          return new Response(cachedJson, {
            status: 200,
            headers: { "content-type": "application/json", "cf-cache-status": "HIT" },
          });
        },
      },
    };
    const jsonHit = await loadFlatIpSnapshot(env, jsonFallbackEntrypoint, undefined, 2_100_000);
    expect(jsonHit?.snapshot.generation).toBe("cache-json-gen");
    expect(jsonHit?.snapshot.v).toBe(3);
    expect(fallbackPaths).toEqual(["/__ipdb/flat-bin", "/__ipdb/flat"]);
    expect(kv.gets).toBe(0);

    resetFlatSnapshotMemo();
    const failing = { IpdbSnapshot: { fetch: async () => new Response("no", { status: 503 }) } };
    const fallback = await loadFlatIpSnapshot(env, failing, undefined, 2_200_000);
    expect(fallback?.snapshot.generation).toBe("kv-gen");
    expect(fallback?.source).toBe("kv");
    expect(kv.gets).toBe(1);
  });

  it("serves stale L0 snapshot immediately and refreshes in the background inside the SWR window", async () => {
    const kv = new MemoryKV();
    kv.values.set(IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary(snapshotFor("g1")));
    const env = envFor(kv);
    const base = 3_000_000;
    await loadFlatIpSnapshot(env, null, undefined, base);
    expect(kv.gets).toBe(1);
    // 超过 L0 TTL（60s）但在 SWR 窗口（+120s）内：先回旧值，后台刷新拿新快照。
    kv.values.set(IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary(snapshotFor("g2")));
    const deferred: Promise<unknown>[] = [];
    const stale = await loadFlatIpSnapshot(env, null, (task) => deferred.push(task), base + 90_000);
    expect(stale?.source).toBe("memo_swr");
    expect(stale?.snapshot.generation).toBe("g1");
    await Promise.all(deferred);
    expect(kv.gets).toBe(2);
    const fresh = await loadFlatIpSnapshot(env, null, undefined, base + 90_000);
    expect(fresh?.source).toBe("memo");
    expect(fresh?.snapshot.generation).toBe("g2");
  });

  it("keeps the last good snapshot when a refresh fails inside the SWR window", async () => {
    const kv = new MemoryKV();
    kv.values.set(IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary(snapshotFor("g1")));
    const env = envFor(kv);
    const base = 4_000_000;
    await loadFlatIpSnapshot(env, null, undefined, base);
    kv.values.clear();
    const deferred: Promise<unknown>[] = [];
    const stale = await loadFlatIpSnapshot(env, null, (task) => deferred.push(task), base + 90_000);
    expect(stale?.snapshot.generation).toBe("g1");
    await Promise.all(deferred);
    const still = await loadFlatIpSnapshot(env, null, undefined, base + 100_000);
    expect(still?.snapshot.generation).toBe("g1");
    // 仍处于 SWR 窗口（60s TTL + 120s SWR）内且刷新失败 → 继续回旧值（stale-if-error）。
    expect(still?.source).toBe("memo_swr");
  });

  it("reads the small meta and gates weekly rebuilds", async () => {
    const kv = new MemoryKV();
    const env = envFor(kv);
    expect(await isFlatReindexDue(env, 5_000_000)).toBe(true);
    kv.values.set(IPDB_FLAT_META_KEY, JSON.stringify({ ...snapshotFor("g1", "2026-12-08T00:00:00.000Z"), bytes: 10 }));
    resetFlatSnapshotMemo();
    const meta = await readFlatSnapshotMeta(env, 5_000_000);
    expect(meta?.generation).toBe("g1");
    const builtAt = Date.parse("2026-12-08T00:00:00.000Z");
    expect(await isFlatReindexDue(env, builtAt + 6 * 86_400_000 + 1_000)).toBe(false);
    expect(await isFlatReindexDue(env, builtAt + 7 * 86_400_000 + 1_000)).toBe(true);
  });
});

describe("ipdb-flat-cache: config helpers", () => {
  it("defaults to flat+bin mode and keeps env/clamp semantics", () => {
    expect(ipdbFlatFormat({})).toBe("bin");
    expect(ipdbFlatFormat({ IPDB_FLAT_FORMAT: "bin" })).toBe("bin");
    expect(ipdbFlatFormat({ IPDB_FLAT_FORMAT: "json" })).toBe("json");
    expect(ipdbFlatReadEnabled({})).toBe(true);
    expect(ipdbFlatReadEnabled({ CLICK_IPDB_READ_MODE: "flat" })).toBe(true);
    expect(ipdbFlatReadEnabled({ CLICK_IPDB_READ_MODE: "d1" })).toBe(false);
    expect(ipdbFlatReadEnabled({ CLICK_IPDB_READ_MODE: "kv" })).toBe(false);
    expect(ipdbFlatL0TtlMs({})).toBe(3_600_000);
    expect(ipdbFlatL0TtlMs({ IPDB_FLAT_L0_TTL_SEC: "1" })).toBe(60_000);
    expect(ipdbFlatL0TtlMs({ IPDB_FLAT_L0_TTL_SEC: "999999" })).toBe(7 * 86_400_000);
    expect(ipdbFlatCacheHeaders({})["cache-control"]).toBe(
      `public, max-age=86400, stale-while-revalidate=${IPDB_FLAT_CACHE_SWR_DEFAULT_SEC}`,
    );
    expect(
      ipdbFlatCacheHeaders({ IPDB_FLAT_CACHE_MAX_AGE_SEC: "60", IPDB_FLAT_CACHE_SWR_SEC: "0" })["cache-control"],
    ).toBe("public, max-age=60");
  });
});
