// ip-reputation-lookup.test.ts —— 点击热路径索引读取的 KV 往返次数与缓存行为。
// 背景：p95 302 有硬指标（<=300ms），ipdb 每击打 3 次 KV（bucket + hosting ASN + vpn ASN）是尾延迟来源。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  resetIpReputationGenerationMemo,
  resetAsnMemo,
  resetBucketMemo,
  classifyClickIp,
  prefetchIpReputation,
  lookupMobileCarrier,
} from "./ip-reputation-lookup";
import type { IpReputationSettings } from "../../shared/ip-reputation";
import { buildIpIndex, serializeBucket } from "./ip-reputation-index";
import { buildFlatSnapshot } from "./ip-reputation-flat";
import { createTestD1 } from "./testing/sqlite-d1";

const GEN = "g-test";

function makeKv(values: Record<string, string>) {
  const get = vi.fn(async (key: string) => values[key] ?? null);
  const put = vi.fn(async () => undefined);
  return { get, put } as unknown as KVNamespace & { get: typeof get; put: typeof put };
}

function kvWithIndex(): KVNamespace & { get: ReturnType<typeof vi.fn> } {
  return makeKv({
    "ipdb:idx:gen": GEN,
    [`ipdb:idx:${GEN}:meta`]: JSON.stringify({ version: 2, generation: GEN, complete: true }),
    [`ipdb:idx:${GEN}:asn:hosting`]: JSON.stringify([16509]),
    [`ipdb:idx:${GEN}:asn:vpn`]: JSON.stringify([9009]),
    [`ipdb:idx:${GEN}:v4:45`]: serializeBucket([
      { n: "45.142.26.2", b: 32, c: "vpn", r: "vpn:mullvad", s: "iplogs-mullvad-relays" },
    ]),
  }) as KVNamespace & { get: ReturnType<typeof vi.fn> };
}

const SETTINGS: IpReputationSettings = {
  enabled: true,
  proxyClasses: ["tor", "vpn", "hosting"],
  useTrustedLists: false,
  observeOnly: false,
};

const BOTS = { enableTrustedBotList: false, trustedIpList: [], trustedAsnList: [] } as never;

const hit = (env: Pick<Env, "IP_DB_CACHE">, ip: string, asn: number) =>
  classifyClickIp(env, { ip, asn, settings: SETTINGS, bots: BOTS, cacheBase: "https://p.isuyee.com" });

const countAsnReads = (kv: { get: ReturnType<typeof vi.fn> }) =>
  kv.get.mock.calls.filter((c) => String(c[0]).includes(":asn:")).length;

beforeEach(() => {
  resetIpReputationGenerationMemo();
  resetAsnMemo();
  resetBucketMemo();
});

describe("classifyClickIp ASN 先行名单（generation 守卫）", () => {
  it("asnLists.generation 与当前代际一致时生效（命中名单 → 免 KV ASN 往返）", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv };
    const result = await classifyClickIp(env, {
      ip: "203.0.113.77",
      asn: 996,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      asnLists: { generation: GEN, hosting: [996], vpn: [] },
    });
    expect(result.ipClass).toBe("hosting");
    // asnLists 命中后不再读 KV 的 asn 键（免 KV 往返）
    expect(countAsnReads(kv)).toBe(0);
  });

  it("asnLists.generation 与当前代际不一致时忽略名单（走 KV asn 路径）", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv };
    const result = await classifyClickIp(env, {
      ip: "203.0.113.77",
      asn: 996,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      asnLists: { generation: "stale-gen", hosting: [996], vpn: [] },
    });
    // 名单被忽略：996 不在 KV hosting[16509]，也不在 vpn[9009] → 无 ASN 命中，桶空 → clean
    expect(result.ipClass).toBe("clean");
    expect(countAsnReads(kv)).toBeGreaterThan(0);
  });

  it("asnLists 覆盖 KV asn 名单：名单命中 vpn、KV 只列 hosting → vpn 胜出", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv };
    const result = await classifyClickIp(env, {
      ip: "203.0.113.77",
      asn: 9009,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      asnLists: { generation: GEN, hosting: [], vpn: [9009] },
    });
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:asn"]);
    expect(countAsnReads(kv)).toBe(0);
  });
});

describe("ipdb ASN 读取的 KV 往返", () => {
  it("records request-local cache layers for cold and warm lookups", async () => {
    const env = { IP_DB_CACHE: kvWithIndex() };
    const cold = vi.fn();
    const warm = vi.fn();
    const cacheBase = "https://p.isuyee.com";
    for (const observe of [cold, warm]) {
      const prefetched = prefetchIpReputation(env, "45.142.26.2", cacheBase, Date.now(), undefined, observe);
      await classifyClickIp(env, {
        ip: "45.142.26.2",
        asn: 9009,
        settings: SETTINGS,
        bots: BOTS,
        cacheBase,
        prefetched,
      });
    }
    expect(cold).toHaveBeenCalledWith("generation", "kv", "value", expect.any(Number));
    expect(cold).toHaveBeenCalledWith("metadata", "kv", "value", expect.any(Number), GEN);
    expect(cold).toHaveBeenCalledWith("bucket", "kv", "value", expect.any(Number));
    expect(cold).toHaveBeenCalledWith("asn_vpn", "kv", "value", expect.any(Number));
    expect(warm).toHaveBeenCalledWith("generation", "memo", "value", 0, GEN);
    expect(warm).toHaveBeenCalledWith("bucket", "memo", "value", 0);
    expect(warm).toHaveBeenCalledWith("asn_vpn", "memo", "value", 0);
    expect(warm.mock.calls.some(([part]) => part === "metadata")).toBe(false);
  });
  it("首次点击读 ASN，后续点击全部命中 memo", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv } as unknown as Pick<Env, "IP_DB_CACHE">;

    const first = await hit(env, "45.142.26.2", 9009);
    expect(first.proxy).toBe(true);
    const afterFirst = countAsnReads(kv);
    expect(afterFirst).toBeGreaterThan(0);

    for (let i = 0; i < 9; i++) await hit(env, "45.142.26.2", 9009);
    // 后续 9 次点击不应新增任何 ASN KV 读
    expect(countAsnReads(kv)).toBe(afterFirst);
  });

  it("memo 区分 hosting 与 vpn 且 generation 切换时自然隔离", async () => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const nextGen = "g-test-next";
    let activeGen = GEN;
    const get = vi.fn(async (key: string) => {
      if (key === "ipdb:idx:gen") return activeGen;
      if (key === `ipdb:idx:${nextGen}:meta`) {
        return JSON.stringify({ version: 2, generation: nextGen, complete: true });
      }
      if (key === `ipdb:idx:${nextGen}:asn:hosting`) return JSON.stringify([16509]);
      if (key === `ipdb:idx:${nextGen}:asn:vpn`) return JSON.stringify([9009]);
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;

    await hit(env, "8.8.8.8", 16509);
    const oldVpnKey = `ipdb:idx:${GEN}:asn:vpn`;
    const oldHostingKey = `ipdb:idx:${GEN}:asn:hosting`;
    expect(get.mock.calls.filter(([key]) => key === oldVpnKey)).toHaveLength(1);
    expect(get.mock.calls.filter(([key]) => key === oldHostingKey)).toHaveLength(1);

    // Invalidate only the generation pointer. ASN memo entries remain and must not cross generations.
    activeGen = nextGen;
    resetIpReputationGenerationMemo();
    await hit(env, "8.8.8.8", 16509);
    expect(get.mock.calls.filter(([key]) => key === `ipdb:idx:${nextGen}:asn:vpn`)).toHaveLength(1);
    expect(get.mock.calls.filter(([key]) => key === `ipdb:idx:${nextGen}:asn:hosting`)).toHaveLength(1);
    expect(get.mock.calls.filter(([key]) => key === oldVpnKey)).toHaveLength(1);
    expect(get.mock.calls.filter(([key]) => key === oldHostingKey)).toHaveLength(1);
  });

  it("ASN KV 临时失败后重试并缓存恢复后的值", async () => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
    let failOnce = true;
    const get = vi.fn(async (key: string) => {
      if (key === asnKey && failOnce) {
        failOnce = false;
        throw new Error("temporary KV failure");
      }
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;

    const failed = await hit(env, "8.8.8.8", 9009);
    expect(failed.proxy).toBe(false);

    const recovered = await hit(env, "8.8.8.8", 9009);
    expect(recovered.proxy).toBe(true);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);

    await hit(env, "8.8.8.8", 9009);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
  });

  it("ASN KV 返回无效结构后保持可重试", async () => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
    let firstRead = true;
    const get = vi.fn(async (key: string) => {
      if (key === asnKey && firstRead) {
        firstRead = false;
        return "{}";
      }
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;

    const invalid = await hit(env, "8.8.8.8", 9009);
    expect(invalid.proxy).toBe(false);

    const recovered = await hit(env, "8.8.8.8", 9009);
    expect(recovered.proxy).toBe(true);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
  });

  it("ASN KV 返回无效 JSON 后保持可重试", async () => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
    let firstRead = true;
    const get = vi.fn(async (key: string) => {
      if (key === asnKey && firstRead) {
        firstRead = false;
        return "{";
      }
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;

    const invalid = await hit(env, "8.8.8.8", 9009);
    expect(invalid.proxy).toBe(false);

    const recovered = await hit(env, "8.8.8.8", 9009);
    expect(recovered.proxy).toBe(true);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
  });

  it("ASN KV 暂时缺键后过期重试并缓存恢复后的值", async () => {
    vi.useFakeTimers();
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
    let visible = false;
    const get = vi.fn(async (key: string) => {
      if (key === asnKey && !visible) return null;
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;

    const missing = await hit(env, "8.8.8.8", 9009);
    expect(missing.proxy).toBe(false);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(1);
    await hit(env, "8.8.8.8", 9009);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(1);

    visible = true;
    vi.advanceTimersByTime(15_001);
    const recovered = await hit(env, "8.8.8.8", 9009);
    expect(recovered.proxy).toBe(true);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
    vi.useRealTimers();
  });

  it.each(['[9009,"bad"]', "[0]", "[-1]"])("ASN KV 返回非法数组 %s 后保持可重试", async (invalidValue) => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
    let firstRead = true;
    const get = vi.fn(async (key: string) => {
      if (key === asnKey && firstRead) {
        firstRead = false;
        return invalidValue;
      }
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;

    const invalid = await hit(env, "8.8.8.8", 9009);
    expect(invalid.proxy).toBe(false);

    const recovered = await hit(env, "8.8.8.8", 9009);
    expect(recovered.proxy).toBe(true);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
  });

  it("a late KV miss cannot replace a recovered list", async () => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
    let finish!: (value: null) => void;
    let signal!: () => void;
    const slow = new Promise<null>((resolve) => {
      finish = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signal = resolve;
    });
    let first = true;
    const get = vi.fn(async (key: string) => {
      if (key === asnKey && first) {
        first = false;
        signal();
        return slow;
      }
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;
    const beforeRecovery = hit(env, "8.8.8.8", 9009);
    await started;
    expect((await hit(env, "8.8.8.8", 9009)).proxy).toBe(true);
    finish(null);
    await beforeRecovery;
    expect((await hit(env, "8.8.8.8", 9009)).proxy).toBe(true);
    expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
  });

  it("backs off after consecutive read errors and recovers when the delay expires", async () => {
    vi.useFakeTimers();
    try {
      const kv = kvWithIndex();
      const originalGet = kv.get;
      const asnKey = `ipdb:idx:${GEN}:asn:vpn`;
      let unavailable = true;
      const get = vi.fn(async (key: string) => {
        if (key === asnKey && unavailable) throw new Error("KV unavailable");
        return originalGet(key);
      });
      const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;
      for (let i = 0; i < 4; i++) expect((await hit(env, "8.8.8.8", 9009)).proxy).toBe(false);
      expect(get.mock.calls.filter(([key]) => key === asnKey)).toHaveLength(2);
      unavailable = false;
      vi.advanceTimersByTime(5_001);
      expect((await hit(env, "8.8.8.8", 9009)).proxy).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks up mobile carrier from KV and caches in isolate memo", async () => {
    const kv = makeKv({
      "ipdb:idx:gen": GEN,
      [`ipdb:idx:${GEN}:meta`]: JSON.stringify({ version: 2, generation: GEN, complete: true }),
      [`ipdb:idx:${GEN}:asn:mobile-carrier`]: JSON.stringify({ "9808": "China Mobile" }),
    });
    const env = { IP_DB_CACHE: kv } as unknown as Pick<Env, "IP_DB_CACHE">;
    expect(await lookupMobileCarrier(env, 9808)).toBe("China Mobile");
    expect(await lookupMobileCarrier(env, "AS9808")).toBe("China Mobile");
    expect(await lookupMobileCarrier(env, 12345)).toBeNull();
    expect(kv.get.mock.calls.filter(([k]) => k === `ipdb:idx:${GEN}:asn:mobile-carrier`)).toHaveLength(1);
  });
});

describe("#IPDB-Flat（方案 C）：classifyClickIp 扁平快照主路", () => {
  it("uses the in-memory flat snapshot and performs zero KV reads (CIDR + ASN override)", async () => {
    const kv = makeKv({});
    const env = { IP_DB_CACHE: kv } as unknown as Env;
    const index = buildIpIndex(new Map([["iplogs-tor-exits", "ip,date\n1.2.3.4,2026-12-01\n"]]), ["iplogs-tor-exits"]);
    const snapshot = buildFlatSnapshot(index, { generation: "gen-flat-lookup", builtAt: "2026-12-15T00:00:00.000Z" });
    const flat = await classifyClickIp(env, {
      ip: "1.2.3.4",
      asn: 64500,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      flat: Promise.resolve(snapshot),
    });
    expect(flat.ipClass).toBe("tor");
    expect(flat.proxy).toBe(true);
    expect(flat.reasons).toContain("tor:exit");
    expect(kv.get).not.toHaveBeenCalled();

    // ASN 覆盖名单（generation 匹配）无需任何 KV；不匹配则回落快照内 ASN（此处为空 → clean）。
    const viaOverride = await classifyClickIp(env, {
      ip: "8.8.8.8",
      asn: 64501,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      flat: Promise.resolve(snapshot),
      asnLists: { generation: "gen-flat-lookup", hosting: [], vpn: [64501] },
    });
    expect(viaOverride.ipClass).toBe("vpn");
    const staleOverride = await classifyClickIp(env, {
      ip: "8.8.8.8",
      asn: 64501,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      flat: Promise.resolve(snapshot),
      asnLists: { generation: "old-gen", hosting: [], vpn: [64501] },
    });
    expect(staleOverride.ipClass).toBe("clean");
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("falls back to the bucket path when the flat snapshot is unavailable", async () => {
    resetIpReputationGenerationMemo();
    resetAsnMemo();
    resetBucketMemo();
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv } as unknown as Env;
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 9009,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
      flat: Promise.resolve(null),
    });
    expect(result.ipClass).toBe("vpn");
    expect(kv.get.mock.calls.length).toBeGreaterThan(0);
  });
});

describe("ipdb v4/v6 索引桶 isolate 内 memo（消热路径每击桶取数）", () => {
  it("首次点击读桶，后续点击全部命中桶 memo（不再读 v4 KV）", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv } as unknown as Pick<Env, "IP_DB_CACHE">;
    const countV4 = () => kv.get.mock.calls.filter((c) => String(c[0]).includes(":v4:")).length;
    expect((await hit(env, "45.142.26.2", 9009)).proxy).toBe(true);
    const afterFirst = countV4();
    expect(afterFirst).toBeGreaterThan(0);
    for (let i = 0; i < 9; i++) await hit(env, "45.142.26.2", 9009);
    expect(countV4()).toBe(afterFirst);
  });

  it("代际切换自动隔离桶 memo（新 gen 重新读桶）", async () => {
    const kv = kvWithIndex();
    const originalGet = kv.get;
    const nextGen = "g-bucket-next";
    let activeGen = GEN;
    const get = vi.fn(async (key: string) => {
      if (key === "ipdb:idx:gen") return activeGen;
      if (key === `ipdb:idx:${nextGen}:meta`)
        return JSON.stringify({ version: 2, generation: nextGen, complete: true });
      if (key === `ipdb:idx:${nextGen}:v4:45`) return originalGet(`ipdb:idx:${GEN}:v4:45`);
      return originalGet(key);
    });
    const env = { IP_DB_CACHE: { ...kv, get } } as unknown as Pick<Env, "IP_DB_CACHE">;
    const countV4 = (gen: string) => get.mock.calls.filter((c) => String(c[0]).includes(`:${gen}:v4:`)).length;
    await hit(env, "45.142.26.2", 9009);
    await hit(env, "45.142.26.2", 9009); // memo 命中
    const oldGenReads = countV4(GEN);
    activeGen = nextGen; // 切换代际 → 桶 memo 因 key 前缀不同而隔离，需重新读新 gen 桶
    resetIpReputationGenerationMemo(); // 代际指针 60s memo 需失效，readGeneration 才会读到新 gen
    await hit(env, "45.142.26.2", 9009);
    expect(get.mock.calls.filter((c) => String(c[0]).includes(`:${nextGen}:v4:`)).length).toBeGreaterThan(0);
    expect(countV4(GEN)).toBe(oldGenReads);
  });
});

// #1187（2026-12-10）：IPDB 键含代际 gen，同一代际不可变 → 读侧必须带边缘缓存 TTL。
// 此前是裸 get（只吃 KV 默认 60s），低流量 colo 每击回中心，实测 US colo 多付 ~300ms。
describe("#1187 IPDB KV 读的边缘缓存", () => {
  it("桶 / ASN / carrier 的 KV 读都携带 cacheTtl（代际指针与 meta 除外）", async () => {
    resetIpReputationGenerationMemo();
    resetAsnMemo();
    resetBucketMemo();
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv, CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400" } as unknown as Env;
    await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 16509,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    await lookupMobileCarrier(env, 9808);
    const calls = kv.get.mock.calls as unknown as Array<[string, unknown]>;
    expect(calls.length).toBeGreaterThan(0);
    const ttlCalls = calls.filter((c) => (c[1] as { cacheTtl?: number } | undefined)?.cacheTtl === 86400);
    expect(ttlCalls.length).toBeGreaterThan(0);
    // 除「代际指针」与「meta 探测」外，任何 ipdb:idx 索引键都不允许裸读
    const bare = calls.filter((c) => {
      const key = String(c[0]);
      if (c[1] !== undefined) return false;
      if (key === "ipdb:idx:gen") return false;
      if (key.endsWith(":meta")) return false;
      return true;
    });
    expect(bare).toEqual([]);
  });

  it("gen 指针 KV 读默认使用 86400s 边缘缓存并受 IPDB_GENERATION_TTL_SEC 控制", async () => {
    resetIpReputationGenerationMemo();
    resetAsnMemo();
    resetBucketMemo();
    const kv = kvWithIndex();
    const envDefault = { IP_DB_CACHE: kv } as unknown as Env;
    await classifyClickIp(envDefault, {
      ip: "8.8.8.8",
      asn: 16509,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    const genCallDefault = kv.get.mock.calls.find(([k]) => k === "ipdb:idx:gen") as [string, { cacheTtl?: number }];
    expect(genCallDefault[1]).toEqual({ cacheTtl: 86_400 });

    resetIpReputationGenerationMemo();
    const kvCustom = kvWithIndex();
    const envCustom = { IP_DB_CACHE: kvCustom, IPDB_GENERATION_TTL_SEC: "300" } as unknown as Env;
    await classifyClickIp(envCustom, {
      ip: "8.8.8.8",
      asn: 16509,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    const genCallCustom = kvCustom.get.mock.calls.find(([k]) => k === "ipdb:idx:gen") as [
      string,
      { cacheTtl?: number },
    ];
    expect(genCallCustom[1]).toEqual({ cacheTtl: 300 });
  });
});

describe("classifyClickIp D1 就近副本读（CLICK_IPDB_READ_MODE=flat|d1|kv）", () => {
  const MULLVAD_BUCKET = serializeBucket([
    { n: "45.142.26.2", b: 32, c: "vpn", r: "vpn:mullvad", s: "iplogs-mullvad-relays" },
  ]);
  const openDbs: Array<Awaited<ReturnType<typeof createTestD1>>> = [];

  afterEach(() => {
    for (const db of openDbs.splice(0)) db.close();
    vi.restoreAllMocks();
  });

  async function dbWithBucket(generation: string, family: string, bucket: string, payload: string) {
    const db = await createTestD1();
    openDbs.push(db);
    await db
      .prepare("INSERT INTO ip_index_buckets (generation, family, bucket, payload) VALUES (?, ?, ?, ?)")
      .bind(generation, family, bucket, payload)
      .run();
    return db;
  }

  const countBucketKv = (kv: { get: ReturnType<typeof vi.fn> }) =>
    kv.get.mock.calls.filter((c) => String(c[0]).includes(":v4:")).length;

  it("默认（flat）且 D1 有桶：优先读 D1，不再回 KV 桶（KV 桶读计数=0）", async () => {
    const kv = kvWithIndex();
    const db = await dbWithBucket(GEN, "v4", "45", MULLVAD_BUCKET);
    const env = { IP_DB_CACHE: kv, DB: db }; // 无 CLICK_IPDB_READ_MODE → flat
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:mullvad"]);
    expect(countBucketKv(kv)).toBe(0);
  });

  it("d1 模式且 D1 有桶：优先读 D1，不再回 KV 桶（KV 桶读计数=0）", async () => {
    const kv = kvWithIndex();
    const db = await dbWithBucket(GEN, "v4", "45", MULLVAD_BUCKET);
    const env = { IP_DB_CACHE: kv, DB: db, CLICK_IPDB_READ_MODE: "d1" };
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:mullvad"]);
    expect(countBucketKv(kv)).toBe(0);
  });

  it("flat 模式但 D1 缺行：回退 KV 桶读（覆盖不丢）", async () => {
    const kv = kvWithIndex();
    const db = await dbWithBucket(GEN, "v4", "999", "[]"); // 桶 45 缺行
    const env = { IP_DB_CACHE: kv, DB: db };
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    // D1 缺 v4:45 → 回退 KV 读到 mullvad → vpn
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:mullvad"]);
    expect(countBucketKv(kv)).toBeGreaterThan(0);
  });

  it("d1 模式且 D1 行是坏 JSON：回退 KV（不把故障当 clean）", async () => {
    const kv = kvWithIndex();
    const db = await dbWithBucket(GEN, "v4", "45", '{"v":1,"e":[]}');
    const env = { IP_DB_CACHE: kv, DB: db, CLICK_IPDB_READ_MODE: "d1" };
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:mullvad"]);
    expect(countBucketKv(kv)).toBeGreaterThan(0);
  });

  it("d1 模式且 D1 读抛错：回退 KV", async () => {
    const kv = kvWithIndex();
    const failingDb = {
      prepare: () => {
        throw new Error("d1 down");
      },
    };
    const env = { IP_DB_CACHE: kv, DB: failingDb, CLICK_IPDB_READ_MODE: "d1" };
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:mullvad"]);
    expect(countBucketKv(kv)).toBeGreaterThan(0);
  });

  it("D1 坏 JSON 且 KV 桶读也失败：返回 unclassified，不把故障当 clean", async () => {
    const baseKv = kvWithIndex();
    const baseGet = baseKv.get as unknown as (key: string) => Promise<string | null>;
    const failingKv = {
      get: vi.fn(async (key: string) => {
        if (key.includes(":v4:")) throw new Error("kv bucket down");
        return baseGet(key);
      }),
      put: baseKv.put,
    } as unknown as KVNamespace & { get: ReturnType<typeof vi.fn> };
    const db = await dbWithBucket(GEN, "v4", "45", "not-json");
    const env = { IP_DB_CACHE: failingKv, DB: db, CLICK_IPDB_READ_MODE: "flat" };
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    expect(result.ipClass).toBe("unclassified");
    expect(result.proxy).toBe(false);
    expect(result.score).toBe(0);
  });

  it("kv 模式：完全走 KV，不触 D1", async () => {
    const kv = kvWithIndex();
    const db = await dbWithBucket(GEN, "v4", "45", MULLVAD_BUCKET);
    const prepareSpy = vi.spyOn(db, "prepare");
    const env = { IP_DB_CACHE: kv, DB: db, CLICK_IPDB_READ_MODE: "kv" };
    const result = await classifyClickIp(env, {
      ip: "45.142.26.2",
      asn: 1,
      settings: SETTINGS,
      bots: BOTS,
      cacheBase: "https://p.isuyee.com",
    });
    expect(result.ipClass).toBe("vpn");
    expect(countBucketKv(kv)).toBeGreaterThan(0);
    expect(prepareSpy).not.toHaveBeenCalled();
  });
});
