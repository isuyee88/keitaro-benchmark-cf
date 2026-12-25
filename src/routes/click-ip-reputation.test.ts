// click-ip-reputation.test.ts —— B 阶段端到端（应用级）：分类写标记、Campaign 动作、Flow 过滤。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { resetIpReputationGenerationMemo } from "../lib/ip-reputation-lookup";
import { resetFlatSnapshotMemo } from "../lib/ipdb-flat-cache";
import { resetClickIpReputationMemo } from "./click/ip-reputation";
import * as botUa from "../../shared/bot-ua";
import { buildIpIndex, serializeBucket } from "../lib/ip-reputation-index";
import { buildFlatSnapshot, serializeFlatSnapshot } from "../lib/ip-reputation-flat";
import { IPDB_FLAT_BINARY_KEY, encodeFlatSnapshotBinary } from "../lib/ip-reputation-flat-binary";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import type { FlagshipBindingLike } from "../core/click-kernel/flags";

const SECRET = "ip-reputation-test";
const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

const settings = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    enabled: true,
    proxyClasses: ["tor", "vpn", "hosting"],
    useTrustedLists: true,
    observeOnly: false,
    ...over,
  });

function indexKv(gen = "t1"): { get: ReturnType<typeof vi.fn> } {
  const values: Record<string, string> = {
    "ipdb:idx:gen": gen,
    [`ipdb:idx:${gen}:meta`]: JSON.stringify({ version: 2, generation: gen, complete: true }),
    [`ipdb:idx:${gen}:v4:45`]: serializeBucket([
      { n: "45.142.26.2", b: 32, c: "vpn", r: "vpn:mullvad", s: "iplogs-mullvad-relays" },
    ]),
    [`ipdb:idx:${gen}:v4:3`]: serializeBucket([
      { n: "3.5.140.0", b: 22, c: "hosting", r: "dc:aws", s: "aws-ip-ranges" },
    ]),
    [`ipdb:idx:${gen}:asn:hosting`]: JSON.stringify([16509]),
    [`ipdb:idx:${gen}:asn:vpn`]: JSON.stringify([9009]),
  };
  return { get: vi.fn(async (key: string) => values[key] ?? null) };
}

async function hit(options: {
  ip: string;
  filters?: string;
  campaign?: Record<string, unknown>;
  settings?: string;
  ipDb?: { get: ReturnType<typeof vi.fn> } | null;
  cf?: Record<string, unknown>;
  executionCtx?: ExecutionContext;
  env?: Record<string, unknown>;
  flags?: FlagshipBindingLike;
}) {
  const DB = await createTestD1();
  await DB.batch([
    DB.prepare("INSERT INTO campaigns(id,name,state) VALUES(1,'IP rep','active')"),
    DB.prepare("INSERT INTO flows(id,campaign_id,name) VALUES(1,'1','Main')"),
    DB.prepare(
      "UPDATE flows SET state='active',is_default=0,position=0,weight=100,filters=?,direct_url='https://matched.example/' WHERE id=1",
    ).bind(options.filters ?? null),
    DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('ip_reputation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).bind(options.settings ?? settings()),
    DB.prepare("UPDATE campaigns SET blacklist=?, list_mode=?, block_redirect=? WHERE id=1").bind(
      options.campaign?.blacklist ? JSON.stringify(options.campaign.blacklist) : null,
      (options.campaign?.listMode as string) ?? "blacklist",
      (options.campaign?.blockRedirect as string) ?? null,
    ),
  ]);
  const flows = [
    {
      flowId: "1",
      campaignId: "1",
      state: "active",
      isDefault: 0,
      position: 0,
      weight: 100,
      filters: options.filters ?? null,
      directUrl: "https://matched.example/",
    },
  ];
  const kv = {
    get: vi.fn(async (key: string) => {
      if (key === "campaign:1") return JSON.stringify({ campaignId: "1", state: "active", ...options.campaign });
      if (key === "flows:1") return JSON.stringify(flows);
      return null;
    }),
  };
  const write = vi.fn();
  const env = {
    DB,
    ENVIRONMENT: "preview",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "previous-test",
    DOMAIN_CONFIG_CACHE: kv,
    CLICK_AE: { writeDataPoint: write },
    UNIQUE_DO: {
      idFromName: vi.fn(),
      get: () => ({ isUnique: async () => ({ isUnique: true }) }),
    },
    ...(options.ipDb === undefined
      ? { IP_DB_CACHE: indexKv() }
      : options.ipDb === null
        ? {}
        : { IP_DB_CACHE: options.ipDb }),
    ...(options.env ?? {}),
    ...(options.flags ? { FLAGS: options.flags } : {}),
  };
  const token = await createCt3().sign(
    {
      clickId: "seed",
      campaignId: "1",
      offerId: "",
      flowId: "",
      landingId: "",
      variant: "v1",
      issuedAt: new Date(Date.now()).toISOString(),
    },
    SECRET,
  );
  const request = new Request(`https://tracker.example/c/${token}`, {
    headers: { "user-agent": ua, "cf-connecting-ip": options.ip },
  });
  Object.assign(request, {
    cf: options.cf ?? { country: "US", asn: 123, asOrganization: "Test ISP" },
  });
  try {
    const response = await app.request(request, undefined, env, options.executionCtx);
    return { response, write, host: new URL(response.headers.get("location") ?? "https://none.example").hostname };
  } finally {
    (DB as Awaited<ReturnType<typeof createTestD1>>).close();
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetIpReputationGenerationMemo();
  resetFlatSnapshotMemo();
  resetClickIpReputationMemo();
});

function flagshipFor(value: unknown): FlagshipBindingLike {
  const getObjectDetails = vi.fn(async () => ({ flagKey: "ipdb-asn-lists", value, reason: "static" }));
  return { getObjectDetails } as unknown as FlagshipBindingLike;
}

describe("IP reputation at the real click boundary", () => {
  it("marks a Mullvad IP as vpn/proxy and keeps the click flowing", async () => {
    const result = await hit({ ip: "45.142.26.2" });
    expect(result.host).toBe("matched.example");
    const point = result.write.mock.calls[0][0];
    const ctx = JSON.parse(point.blobs[18]);
    expect(ctx).toMatchObject({
      ip_class: "vpn",
      ip_proxy: true,
      ip_score: 80,
      ip_reason: ["vpn:mullvad"],
      ip_src: ["iplogs-mullvad-relays"],
    });
    expect(point.blobs[9]).toBe("0"); // isBot 不受 IP 信誉影响
    expect(point.doubles[8]).toBe(80); // d9 ip_score
    expect(point.doubles[9]).toBe(0); // d10 blocked
  });

  it("marks a cloud IP as hosting/proxy by default", async () => {
    const result = await hit({ ip: "3.5.140.1" });
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "hosting", ip_proxy: true, ip_score: 40, ip_reason: ["dc:aws"] });
  });

  it("#IPDB-Flat（方案 C）：flat 模式下点击优先走 v4 二进制快照（且兼容 v3 JSON 回退），不读分桶 KV", async () => {
    const index = buildIpIndex(new Map([["iplogs-tor-exits", "ip,date\n1.2.3.4,2026-12-01\n"]]), ["iplogs-tor-exits"]);
    const bin = encodeFlatSnapshotBinary(
      buildFlatSnapshot(index, { generation: "gen-click-flat-v4", builtAt: "2026-12-15T00:00:00.000Z" }),
    );
    const get = vi.fn(async (key: string, opts?: { type?: string }) =>
      key === IPDB_FLAT_BINARY_KEY && opts?.type === "arrayBuffer" ? bin : null,
    );
    const result = await hit({
      ip: "1.2.3.4",
      ipDb: { get },
      env: { CLICK_IPDB_READ_MODE: "flat" },
    });
    expect(result.host).toBe("matched.example");
    const point = result.write.mock.calls[0][0];
    const ctx = JSON.parse(point.blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "tor", ip_proxy: true, ip_score: 95, ip_reason: ["tor:exit"] });
    // 只允许读取固定扁平快照键；不得回退读 gen/meta/桶。
    expect(get.mock.calls.map(([k]) => String(k)).filter((k) => k.startsWith("ipdb:idx:"))).toEqual([]);
    expect(get.mock.calls.map(([k]) => String(k))).toContain(IPDB_FLAT_BINARY_KEY);

    // 缺少 v4 时自动回退 v3 JSON
    resetFlatSnapshotMemo();
    const raw = serializeFlatSnapshot(
      buildFlatSnapshot(index, { generation: "gen-click-flat-v3", builtAt: "2026-12-15T00:00:00.000Z" }),
    );
    const v3Get = vi.fn(async (key: string) => (key === "ipdb:flat:v3" ? raw : null));
    const v3Result = await hit({
      ip: "1.2.3.4",
      ipDb: { get: v3Get },
      env: { CLICK_IPDB_READ_MODE: "flat" },
    });
    expect(JSON.parse(v3Result.write.mock.calls[0][0].blobs[18])).toMatchObject({
      ip_class: "tor",
      ip_proxy: true,
      ip_score: 95,
    });
    expect(v3Get.mock.calls.map(([k]) => String(k))).toContain("ipdb:flat:v3");
  });

  it("writes clean for an unknown IP", async () => {
    const result = await hit({ ip: "203.0.113.77" });
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "clean", ip_proxy: false, ip_score: 0 });
    expect(ctx.ip_reason).toBeUndefined();
  });

  it("uses Flagship ASN lists when generation matches the active index (bucket empty → hosting)", async () => {
    const result = await hit({
      ip: "198.51.100.10",
      cf: { country: "US", asn: 64500, asOrganization: "Test Hosting ASN" },
      flags: flagshipFor({ generation: "t1", hosting: [64500], vpn: [] }),
    });
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({
      ip_class: "hosting",
      ip_proxy: true,
      ip_score: 40,
      ip_reason: ["dc:asn"],
      ip_src: ["iplogs-datacenter-asns"],
    });
  });

  it("ignores Flagship ASN lists when generation is stale (falls back to KV asn lists)", async () => {
    const result = await hit({
      ip: "198.51.100.10",
      cf: { country: "US", asn: 64500, asOrganization: "Test Hosting ASN" },
      flags: flagshipFor({ generation: "stale-gen", hosting: [64500], vpn: [] }),
    });
    // 旧代际名单被忽略；KV 名单只含 16509，64500 未命中且桶为空 → clean（而不是被旧名单误判 hosting）
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "clean", ip_proxy: false, ip_score: 0 });
  });

  it("stale Flagship ASN lists fall back to the KV asn lists (KV hosting ASN still classified)", async () => {
    const result = await hit({
      ip: "198.51.100.11",
      cf: { country: "US", asn: 16509, asOrganization: "Amazon" },
      flags: flagshipFor({ generation: "stale-gen", hosting: [64500], vpn: [] }),
    });
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({
      ip_class: "hosting",
      ip_proxy: true,
      ip_score: 40,
      ip_reason: ["dc:asn"],
      ip_src: ["iplogs-datacenter-asns"],
    });
  });

  it("does not classify when the feature is disabled", async () => {
    const result = await hit({ ip: "45.142.26.2", settings: settings({ enabled: false }) });
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx.ip_class).toBeUndefined();
    expect(ctx.ip_reason).toBeUndefined();
  });

  it("marks unclassified when the index is unavailable", async () => {
    const result = await hit({ ip: "45.142.26.2", ipDb: { get: vi.fn(async () => null) } });
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "unclassified", ip_proxy: false, ip_score: 0 });
  });

  it("observe-only keeps list rules and flow filters from acting", async () => {
    const observe = settings({ observeOnly: true });
    const blocked = await hit({
      ip: "45.142.26.2",
      settings: observe,
      campaign: { blacklist: [{ type: "ip_class", value: "vpn" }], listMode: "blacklist" },
    });
    expect(blocked.host).toBe("matched.example");
    const filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "ip_class", values: ["vpn"], mode: "IS", valueMode: "OR" }],
    });
    // observe 模式下不注入 ip_class：过滤器行 unavailable → 不入选该 Flow。
    expect((await hit({ ip: "45.142.26.2", settings: observe, filters })).response.status).toBe(404);
  });

  it("blocks a configured ip_class through the campaign list with 404 and records a blocked row", async () => {
    const result = await hit({
      ip: "45.142.26.2",
      campaign: { blacklist: [{ type: "ip_class", value: "vpn" }], listMode: "blacklist" },
    });
    expect(result.response.status).toBe(404);
    const point = result.write.mock.calls[0][0];
    expect(point.indexes[0]).toBe("1:blocked");
    expect(point.blobs[9]).toBe("0");
    expect(point.doubles[9]).toBe(1); // blocked
    expect(point.doubles[8]).toBe(80); // ip_score
    const ctx = JSON.parse(point.blobs[18]);
    expect(ctx).toMatchObject({ blocked: true, blocked_reason: "ip_class:vpn", ip_class: "vpn" });
  });

  it("uses block_redirect for a matching ip_class", async () => {
    const result = await hit({
      ip: "45.142.26.2",
      campaign: {
        blacklist: [{ type: "ip_class", value: "vpn" }],
        listMode: "blacklist",
        blockRedirect: "https://blocked.example/",
      },
    });
    expect(result.response.status).toBe(302);
    expect(result.host).toBe("blocked.example");
    expect(result.write).toHaveBeenCalledTimes(1);
  });

  it("ignores ip_class list rules when classification is unavailable", async () => {
    const result = await hit({
      ip: "45.142.26.2",
      ipDb: null,
      campaign: { blacklist: [{ type: "ip_class", value: "vpn" }], listMode: "blacklist" },
    });
    expect(result.response.status).toBe(302);
    expect(result.host).toBe("matched.example");
  });

  it("routes vpn traffic through a proxy filter and falls back otherwise", async () => {
    const filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [
        { type: "proxy", values: ["true"], mode: "IS", valueMode: "OR" },
        { type: "ip_class", values: ["vpn", "tor"], mode: "IS", valueMode: "OR" },
      ],
    });
    expect((await hit({ ip: "45.142.26.2", filters })).host).toBe("matched.example");
    expect((await hit({ ip: "3.5.140.1", filters })).response.status).toBe(404);
    expect((await hit({ ip: "203.0.113.77", filters })).response.status).toBe(404);
  });

  it("returns 302 immediately on slow IP_DB_CACHE without ip_class rules, then enriches AE asynchronously via waitUntil (never blank)", async () => {
    const baseKv = indexKv();
    const baseGet = baseKv.get as unknown as (key: string) => Promise<string | null>;
    let releaseKv!: () => void;
    const kvGate = new Promise<void>((resolve) => {
      releaseKv = resolve;
    });
    const slowKv = {
      get: vi.fn(async (key: string) => {
        await kvGate;
        return baseGet(key);
      }),
    };
    const deferred: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (p: Promise<unknown>) => deferred.push(p),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    // 即使 IP_DB_CACHE 尚未返回（kvGate 未放行），302 依然立刻返回、绝不死等！
    const result = await hit({
      ip: "45.142.26.2",
      ipDb: slowKv,
      settings: settings({ observeOnly: true }),
      executionCtx,
    });
    expect(result.response.status).toBe(302);
    expect(result.host).toBe("matched.example");
    // 此时尚未写空白 AE 行（等 waitUntil 异步富化完成）
    expect(result.write).not.toHaveBeenCalled();

    // 放行 KV 后，waitUntil 完成 IP 分类并写入完整 AE 行，绝不留空！
    releaseKv();
    await Promise.all(deferred);
    expect(result.write).toHaveBeenCalledTimes(1);
    const point = result.write.mock.calls[0][0];
    expect(point.doubles[8]).toBe(80);
    const ctx = JSON.parse(point.blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "vpn", ip_proxy: true, ip_score: 80, ip_reason: ["vpn:mullvad"] });
  });

  it("#IPDB-Flat：经 ctx.exports.IpdbSnapshot loopback 走 v4 二进制缓存入口，不直读 KV 快照", async () => {
    const index = buildIpIndex(new Map([["iplogs-tor-exits", "ip,date\n1.2.3.4,2026-12-01\n"]]), ["iplogs-tor-exits"]);
    const bin = encodeFlatSnapshotBinary(
      buildFlatSnapshot(index, { generation: "gen-loopback", builtAt: "2026-12-15T00:00:00.000Z" }),
    );
    const fetchMock = vi.fn(
      async (_request: Request) =>
        new Response(bin, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
            "cf-cache-status": "HIT",
          },
        }),
    );
    const deferred: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (task: Promise<unknown>) => deferred.push(task),
      passThroughOnException: () => {},
      exports: { IpdbSnapshot: { fetch: fetchMock } },
    } as unknown as ExecutionContext;
    const get = vi.fn(async () => null);
    const getObjectDetails = vi.fn(async (_key: string, _defaultValue?: unknown, _context?: unknown) => ({
      flagKey: "ipdb-asn-lists",
      value: { generation: "gen-loopback", hosting: [64500], vpn: [] },
      reason: "static",
    }));
    const result = await hit({
      ip: "1.2.3.4",
      ipDb: { get },
      env: { CLICK_IPDB_READ_MODE: "flat" },
      flags: { getObjectDetails } as unknown as FlagshipBindingLike,
      executionCtx,
    });
    expect(result.response.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0][0];
    expect(new URL(request.url).pathname).toBe("/__ipdb/flat-bin");
    // 入口命中后不再直读 KV（包括 ipdb:flat:v4 / v3 / gen / 桶 / ASN / carrier）。
    expect(get).not.toHaveBeenCalled();
    // flat 主路用快照内 ASN，不再等待 Flagship ASN flag（冷 colo 省 ~50ms）。
    expect(getObjectDetails.mock.calls.filter(([key]) => key === "ipdb-asn-lists")).toEqual([]);
    expect(result.response.headers.get("server-timing") ?? "").toContain("ipdb-flat:cache:HIT");
    await Promise.all(deferred);
    const point = result.write.mock.calls[0][0];
    const ctx = JSON.parse(point.blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "tor", ip_proxy: true, ip_score: 95, ip_reason: ["tor:exit"] });
  });

  it("skips IPDB flat snapshot and KV reads when CLICK_RAW_CONTEXT_MODE=off and no ip_class/bot rules apply", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const deferred: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (task: Promise<unknown>) => deferred.push(task),
      passThroughOnException: () => {},
      exports: { IpdbSnapshot: { fetch: fetchMock } },
    } as unknown as ExecutionContext;
    const get = vi.fn(async () => null);
    const result = await hit({
      ip: "45.142.26.2",
      ipDb: { get },
      env: { CLICK_IPDB_READ_MODE: "flat", CLICK_RAW_CONTEXT_MODE: "off" },
      executionCtx,
    });
    expect(result.response.status).toBe(302);
    expect(result.host).toBe("matched.example");
    await Promise.all(deferred);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("prefetches flat IPDB snapshot at t0 when CLICK_RAW_CONTEXT_MODE=off and BOT_IPDB_SYNC_BUDGET_MS>0", async () => {
    const index = buildIpIndex(new Map([["iplogs-tor-exits", "ip,date\n1.2.3.4,2026-12-01\n"]]), ["iplogs-tor-exits"]);
    const raw = serializeFlatSnapshot(
      buildFlatSnapshot(index, { generation: "gen-t0-bot", builtAt: "2026-12-15T00:00:00.000Z" }),
    );
    const fetchMock = vi.fn(
      async (_request: Request) =>
        new Response(raw, {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
            "cf-cache-status": "HIT",
          },
        }),
    );
    const deferred: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (task: Promise<unknown>) => deferred.push(task),
      passThroughOnException: () => {},
      exports: { IpdbSnapshot: { fetch: fetchMock } },
    } as unknown as ExecutionContext;
    const get = vi.fn(async () => null);
    const result = await hit({
      ip: "1.2.3.4",
      ipDb: { get },
      env: { CLICK_IPDB_READ_MODE: "flat", CLICK_RAW_CONTEXT_MODE: "off", BOT_IPDB_SYNC_BUDGET_MS: "80" },
      executionCtx,
    });
    expect(result.response.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
    await Promise.all(deferred);
  });

  it("still runs IPDB when CLICK_RAW_CONTEXT_MODE=off if flow has ip_class rules", async () => {
    const deferred: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (task: Promise<unknown>) => deferred.push(task),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "ip_class", values: ["vpn"], mode: "IS", valueMode: "OR" }],
    });
    const result = await hit({
      ip: "45.142.26.2",
      filters,
      env: { CLICK_RAW_CONTEXT_MODE: "off" },
      executionCtx,
    });
    expect(result.response.status).toBe(302);
    expect(result.host).toBe("matched.example");
    await Promise.all(deferred);
    const ctx = JSON.parse(result.write.mock.calls[0][0].blobs[18]);
    expect(ctx).toMatchObject({ ip_class: "vpn", ip_proxy: true });
  });

  it("#1899 rule-driven gating: skips t0FlatPrefetch on warm clicks once shadow+no-IP-rules observed, and re-enables immediately when ip_class rule is added", async () => {
    const index = buildIpIndex(new Map([["iplogs-tor-exits", "ip,date\n1.2.3.4,2026-12-01\n"]]), ["iplogs-tor-exits"]);
    const bin = encodeFlatSnapshotBinary(
      buildFlatSnapshot(index, { generation: "gen-gating", builtAt: "2026-12-15T00:00:00.000Z" }),
    );
    const fetchMock = vi.fn(
      async () =>
        new Response(bin, {
          status: 200,
          headers: { "content-type": "application/octet-stream", "cf-cache-status": "HIT" },
        }),
    );
    const makeCtx = () => {
      const deferred: Promise<unknown>[] = [];
      const ctx = {
        waitUntil: (task: Promise<unknown>) => deferred.push(task),
        passThroughOnException: () => {},
        exports: { IpdbSnapshot: { fetch: fetchMock } },
      } as unknown as ExecutionContext;
      return { ctx, deferred };
    };
    const env = { CLICK_IPDB_READ_MODE: "flat", CLICK_RAW_CONTEXT_MODE: "off", BOT_IPDB_SYNC_BUDGET_MS: "80" };
    // 第 1 次点击（冷 isolate）：未知 evidenceMode，预取一次并学习到 shadow + 无 ip_class 规则
    const firstCtx = makeCtx();
    await hit({ ip: "1.2.3.4", ipDb: { get: vi.fn(async () => null) }, env, executionCtx: firstCtx.ctx });
    await Promise.all(firstCtx.deferred);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 清空 flat L0 memo 但保留 rule-gating 暖提示 → 第 2 次点击（无 IP 规则 + shadow）彻底跳过 IPDB（0 次拉取）
    resetFlatSnapshotMemo();
    fetchMock.mockClear();
    const secondCtx = makeCtx();
    const second = await hit({
      ip: "1.2.3.4",
      ipDb: { get: vi.fn(async () => null) },
      env,
      executionCtx: secondCtx.ctx,
    });
    await Promise.all(secondCtx.deferred);
    expect(second.response.status).toBe(302);
    expect(fetchMock).not.toHaveBeenCalled();

    // 后台动态新增 ip_class 规则 → 下一次点击立刻按需加载 IPDB 并完整拦截（零漏检）
    const thirdCtx = makeCtx();
    const third = await hit({
      ip: "1.2.3.4",
      ipDb: { get: vi.fn(async () => null) },
      campaign: { blacklist: [{ type: "ip_class", value: "tor" }], listMode: "blacklist" },
      env,
      executionCtx: thirdCtx.ctx,
    });
    await Promise.all(thirdCtx.deferred);
    expect(third.response.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(third.write.mock.calls[0][0].blobs[18])).toMatchObject({
      blocked: true,
      blocked_reason: "ip_class:tor",
      ip_class: "tor",
    });
  });

  it("#1899 deduplicates matchesConfiguredUa to at most 1 scan per click while preserving bot_reason/isBot", async () => {
    const uaSpy = vi.spyOn(botUa, "matchesConfiguredUa");
    const result = await hit({
      ip: "203.0.113.77",
      env: { CLICK_RAW_CONTEXT_MODE: "off" },
    });
    expect(result.response.status).toBe(302);
    // 此前 uniqueness + evaluateBotEvidence + enforceBotDecision 重复扫描 2-3 次；优化后至多 1 次
    expect(uaSpy).toHaveBeenCalledTimes(1);
  });
});
