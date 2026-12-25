import { describe, expect, it, vi } from "vitest";
import { normalizeIpDbSettings } from "../../shared/ip-db-sources";
import { readIpIndexStatus, rebuildIpReputationIndex } from "./ip-reputation-build";
import { parseBucket } from "./ip-reputation-index";
import { IPDB_FLAT_KEY, IPDB_FLAT_META_KEY, decodeFlatSnapshot } from "./ip-reputation-flat";
import {
  IPDB_FLAT_BINARY_KEY,
  IPDB_FLAT_BINARY_VERSION_PREFIX,
  decodeFlatSnapshotBinary,
} from "./ip-reputation-flat-binary";
import { readD1Bucket } from "./ip-index-d1";
import { createTestD1 } from "./testing/sqlite-d1";

class MemoryKV {
  readonly values = new Map<string, string | ArrayBuffer>();
  readonly ttls = new Map<string, number | undefined>();
  async get(key: string, options?: { type?: string }): Promise<string | ArrayBuffer | null> {
    const value = this.values.get(key);
    if (value === undefined) return null;
    if (options?.type === "arrayBuffer") return value instanceof ArrayBuffer ? value : null;
    return typeof value === "string" ? value : null;
  }
  async put(key: string, value: string | ArrayBuffer, options?: { expirationTtl?: number }): Promise<void> {
    this.values.set(key, value);
    this.ttls.set(key, options?.expirationTtl);
  }
}

const config = normalizeIpDbSettings({
  sources: {
    "iplogs-tor-exits": { enabled: true, cadence: "daily" },
    "iplogs-mullvad-relays": { enabled: true, cadence: "daily" },
    "iplogs-firehol-abusers": { enabled: false, cadence: "daily" },
    "iplogs-datacenter-asns": { enabled: true, cadence: "daily" },
  },
});

function seededKv(): MemoryKV {
  const kv = new MemoryKV();
  kv.values.set("ipdb:raw:iplogs-tor-exits", "ip,date\n171.25.193.25,2026-11-25\n");
  kv.values.set(
    "ipdb:raw:iplogs-mullvad-relays",
    "hostname,country_code,country,city,ipv4,ipv6,provider,type,active,owned\n" +
      "a,al,Albania,Tirana,45.142.26.2,,p,wireguard,1,1\n",
  );
  kv.values.set("ipdb:raw:iplogs-firehol-abusers", "# c\n1.2.3.0/24\n");
  kv.values.set("ipdb:raw:iplogs-datacenter-asns", "asn,name\nAS16509,AWS\n");
  return kv;
}

describe("rebuildIpReputationIndex", () => {
  it("writes buckets, ASN sets, meta and the pointer last", async () => {
    const kv = seededKv();
    const result = await rebuildIpReputationIndex({ IP_DB_CACHE: kv as never }, config, {
      nowMs: Date.parse("2026-11-25T08:00:00.000Z"),
      generation: "gen-test",
    });
    expect(result).toMatchObject({
      generation: "gen-test",
      builtAt: "2026-11-25T08:00:00.000Z",
      buckets: { v4: 2, v6: 0 },
    });
    expect(result.sources["iplogs-tor-exits"]).toBe(1);
    expect(result.sources["iplogs-mullvad-relays"]).toBe(1);
    expect(result.sources["iplogs-datacenter-asns"]).toBe(1);
    expect(result.sources["iplogs-firehol-abusers"]).toBeUndefined();

    expect(kv.values.get("ipdb:idx:gen")).toBe("gen-test");
    const tor = parseBucket(kv.values.get("ipdb:idx:gen-test:v4:171") as string | undefined);
    expect(tor.map((entry) => [entry.n, entry.c, entry.r])).toEqual([["171.25.193.25", "tor", "tor:exit"]]);
    const vpn = parseBucket(kv.values.get("ipdb:idx:gen-test:v4:45") as string | undefined);
    expect(vpn.map((entry) => entry.r)).toEqual(["vpn:mullvad"]);
    expect(JSON.parse((kv.values.get("ipdb:idx:gen-test:asn:hosting") as string) ?? "[]")).toEqual([16509]);
    // #IPDB-Flat（方案 C）：周更 + keep-last-good，索引/快照 TTL 放宽到 30 天。
    expect(kv.ttls.get("ipdb:idx:gen-test:v4:171")).toBe(30 * 86_400);
    // 扁平合并快照（v4 二进制 fixed/versioned + v3 JSON fixed/versioned + 小 meta = 5 键）。
    expect(result.flatKeysWritten).toBe(5);
    expect(result.flatBytes).toBeGreaterThan(0);
    const flatBin = decodeFlatSnapshotBinary(kv.values.get(IPDB_FLAT_BINARY_KEY) as ArrayBuffer | undefined);
    expect(flatBin).not.toBeNull();
    expect(flatBin?.v).toBe(4);
    expect(flatBin?.generation).toBe("gen-test");
    expect(flatBin?.asn).toEqual({ hosting: [16509], vpn: [] });
    expect(flatBin?.v4Count).toBeGreaterThan(0);
    expect(kv.ttls.get(IPDB_FLAT_BINARY_KEY)).toBe(30 * 86_400);
    expect(
      decodeFlatSnapshotBinary(kv.values.get(`${IPDB_FLAT_BINARY_VERSION_PREFIX}gen-test`) as ArrayBuffer | undefined),
    ).not.toBeNull();
    const flat = decodeFlatSnapshot(kv.values.get(IPDB_FLAT_KEY) as string | undefined);
    expect(flat).not.toBeNull();
    expect(flat?.generation).toBe("gen-test");
    expect(flat?.asn).toEqual({ hosting: [16509], vpn: [] });
    expect(flat?.v4.length).toBeGreaterThan(0);
    expect(kv.ttls.get(IPDB_FLAT_KEY)).toBe(30 * 86_400);
    expect(JSON.parse((kv.values.get(IPDB_FLAT_META_KEY) as string) ?? "{}")).toMatchObject({
      v: 3,
      generation: "gen-test",
      builtAt: "2026-11-25T08:00:00.000Z",
      binBytes: result.flatBytes,
    });
    expect(result.d1Written).toBe(0); // 未传 DB → 不双写
  });

  it("builds an empty generation when no IP sources are enabled", async () => {
    const kv = seededKv();
    const empty = normalizeIpDbSettings({ sources: {} });
    // normalize 只补默认；显式全部关闭需要覆盖每个源。
    for (const key of Object.keys(empty.sources)) empty.sources[key] = { ...empty.sources[key], enabled: false };
    const result = await rebuildIpReputationIndex({ IP_DB_CACHE: kv as never }, empty, {
      nowMs: 1,
      generation: "empty",
    });
    expect(result.keysWritten).toBe(1); // 仅 meta
    // 空索引仍写入空扁平快照（5 键：v4 bin fixed/versioned + v3 json fixed/versioned + meta），读侧回退分桶/视为 unclassified。
    expect(result.flatKeysWritten).toBe(5);
    expect(result.buckets).toEqual({ v4: 0, v6: 0 });
    expect(kv.values.get("ipdb:idx:gen")).toBe("empty");
  });

  it("aborts without publishing when a source read fails", async () => {
    const kv = seededKv();
    kv.values.set("ipdb:idx:gen", "previous");
    kv.get = async (key: string) => {
      if (key === "ipdb:raw:iplogs-tor-exits") throw new Error("kv down");
      return kv.values.get(key) ?? null;
    };
    await expect(
      rebuildIpReputationIndex({ IP_DB_CACHE: kv as never }, config, { nowMs: 1, generation: "partial" }),
    ).rejects.toThrow("raw source read failed");
    expect(kv.values.get("ipdb:idx:gen")).toBe("previous");
    expect(kv.values.get("ipdb:idx:partial:meta")).toBeUndefined();
  });

  it("refuses to publish an empty index when enabled sources produced no entries", async () => {
    const kv = seededKv();
    kv.values.delete("ipdb:raw:iplogs-tor-exits");
    kv.values.delete("ipdb:raw:iplogs-mullvad-relays");
    kv.values.delete("ipdb:raw:iplogs-datacenter-asns");
    await expect(
      rebuildIpReputationIndex({ IP_DB_CACHE: kv as never }, config, { nowMs: 1, generation: "emptyish" }),
    ).rejects.toThrow("produced no entries");
    expect(kv.values.get("ipdb:idx:gen")).toBeUndefined();
  });
});

describe("rebuildIpReputationIndex D1 dual-write", () => {
  it("dual-writes v4/v6 buckets into D1 when DB is present (ASN/meta keys excluded)", async () => {
    const kv = seededKv();
    const db = await createTestD1();
    try {
      const result = await rebuildIpReputationIndex({ IP_DB_CACHE: kv as never, DB: db }, config, {
        nowMs: Date.parse("2026-11-25T08:00:00.000Z"),
        generation: "gen-test",
      });
      // 两个 v4 桶（171 tor / 45 mullvad）写进 D1；ASN 与 meta 键不落 D1。
      expect(result.d1Written).toBe(2);
      await expect(readD1Bucket(db, "gen-test", "v4", "171")).resolves.toContain("171.25.193.25");
      await expect(readD1Bucket(db, "gen-test", "v4", "45")).resolves.toContain("45.142.26.2");
      await expect(readD1Bucket(db, "gen-test", "v6", "45")).resolves.toBeNull();
      const rows = (await db.prepare("SELECT family, bucket FROM ip_index_buckets ORDER BY family, bucket").all()) as {
        results: Array<{ family: string; bucket: string }>;
      };
      expect(rows.results).toEqual([
        { family: "v4", bucket: "171" },
        { family: "v4", bucket: "45" },
      ]);
      // KV 指针仍照常切
      expect(kv.values.get("ipdb:idx:gen")).toBe("gen-test");
    } finally {
      db.close();
    }
  });

  it("does not block index publish when D1 dual-write fails", async () => {
    const kv = seededKv();
    const failingDb = {
      prepare: () => {
        throw new Error("d1 down");
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await rebuildIpReputationIndex({ IP_DB_CACHE: kv as never, DB: failingDb as never }, config, {
        nowMs: 1,
        generation: "gen-fail",
      });
      expect(result.d1Written).toBe(0);
      expect(result.keysWritten).toBeGreaterThan(0);
      expect(kv.values.get("ipdb:idx:gen")).toBe("gen-fail"); // KV 发布不受阻
      expect(warn).toHaveBeenCalled();
      expect(
        warn.mock.calls.some(([entry]) => (entry as { event?: string })?.event === "ipdb_d1_dualwrite_failed"),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("readIpIndexStatus", () => {
  it("reads the current generation meta", async () => {
    const kv = seededKv();
    expect(await readIpIndexStatus({ IP_DB_CACHE: kv as never })).toEqual({
      generation: null,
      builtAt: null,
      sources: null,
      buckets: null,
    });
    await rebuildIpReputationIndex({ IP_DB_CACHE: kv as never }, config, {
      nowMs: Date.parse("2026-11-25T08:00:00.000Z"),
      generation: "gen-test",
    });
    expect(await readIpIndexStatus({ IP_DB_CACHE: kv as never })).toMatchObject({
      generation: "gen-test",
      builtAt: "2026-11-25T08:00:00.000Z",
      buckets: { v4: 2, v6: 0 },
    });
  });
});
