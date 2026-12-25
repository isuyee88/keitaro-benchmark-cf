import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { clickPhaseSegments, collectClickMark } from "./click";
import { normalizeClickInput } from "../lib/click-input";
import { matchesNormalizedFlow } from "../lib/flow-filter-match";
import { toFlowConfig, type FlowConfig } from "../lib/flow-config";
import type { Ct3TokenPayload } from "../types";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import {
  globalRulesCacheKey,
  liveConfigCacheKey,
  liveConfigVersionKey,
  resetLiveConfigCacheMemos,
  splitLiveConfigV3,
} from "../lib/live-config-cache";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

// 点击热路径单元测试：全 mock binding（无网络/无真实资源）。
// - AE 本地丢弃 datapoint → 用 vi.fn 捕获 writeDataPoint 槽位，断言 §2 AE 契约严格一致。
// - KV DOMAIN_CONFIG_CACHE.get 返回预埋 offer JSON，断言只读 1 次即可 302。
// - DO UNIQUE_DO stub 返回判别结果；断言 cookie 佐证 Set-Cookie 头。

const SECRET = "secret-test-A";
const PREV = "secret-test-B";
const ct3 = createCt3();

function makePayload(over: Partial<Ct3TokenPayload> = {}): Ct3TokenPayload {
  return {
    clickId: `click-${Math.random().toString(36).slice(2)}`,
    campaignId: "camp-1",
    offerId: "offer-1",
    // Generic Campaign links have no explicit Flow. Missing explicit Flow links fail closed (#242).
    flowId: "",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
    ...over,
  };
}

let writeDataPoint: ReturnType<typeof vi.fn>;
let kvGet: ReturnType<typeof vi.fn>;
let uniqueStub: { isUnique: ReturnType<typeof vi.fn> };

interface EnvHandles {
  env: Record<string, unknown>;
  writeDataPoint: ReturnType<typeof vi.fn>;
  kvGet: ReturnType<typeof vi.fn>;
  uniqueStub: { isUnique: ReturnType<typeof vi.fn> };
}

function makeEnv(
  over: Record<string, unknown> = {},
  offerJson: string | null | undefined = undefined,
  campaignJson: string | null = null,
  flowsJson: string | null = null,
  extraKv: Record<string, string> = {},
): EnvHandles {
  writeDataPoint = vi.fn();
  kvGet = vi.fn(async (key: string) => {
    if (key in extraKv) return extraKv[key];
    if (key.startsWith("offer:")) return offerJson === undefined ? undefined : offerJson;
    if (key.startsWith("campaign:")) return campaignJson;
    if (key.startsWith("flows:")) return flowsJson;
    return null;
  });
  const environmentUniqueStub = { isUnique: vi.fn().mockResolvedValue({ isUnique: true, dupe: "ip_ua" }) };
  uniqueStub = environmentUniqueStub;
  const env: Record<string, unknown> = {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: PREV,
    POSTBACK_KEY: "postback-test",
    CLICK_AE: { writeDataPoint } as unknown as AnalyticsEngineDataset,
    DOMAIN_CONFIG_CACHE: { get: kvGet } as unknown as KVNamespace,
    LANDING_PAGE_CACHE: { get: vi.fn() } as unknown as KVNamespace,
    UNIQUE_DO: {
      idFromName: vi.fn(() => ({}) as never),
      get: vi.fn(() => environmentUniqueStub),
    } as unknown as DurableObjectNamespace,
    DB: null as never,
    ...over,
  };
  return { env, writeDataPoint, kvGet, uniqueStub };
}

const OFFER_JSON = JSON.stringify({
  offerId: "offer-1",
  alias: "o1",
  url: "https://offer.example/landing",
  campaignId: "camp-1",
});

beforeEach(() => {
  vi.restoreAllMocks();
  resetLiveConfigCacheMemos();
});

describe("click test environment isolation", () => {
  it("keeps an earlier environment's Durable Object stub after creating another environment", () => {
    const earlier = makeEnv();
    const later = makeEnv();
    const namespace = (env: Record<string, unknown>) => env.UNIQUE_DO as { get(id: object): EnvHandles["uniqueStub"] };

    expect(earlier.uniqueStub).not.toBe(later.uniqueStub);
    expect(namespace(earlier.env).get({})).toBe(earlier.uniqueStub);
    expect(namespace(later.env).get({})).toBe(later.uniqueStub);
  });
});

describe("#1187 分段耗时聚合（AE d14–d16 口径）", () => {
  it("由已有 ph-* 检查点差值算出三段；完全缺失时三段均为 0 且不抛错", () => {
    const context = {};
    collectClickMark(context, "start", 4);
    collectClickMark(context, "config-loaded", 31);
    collectClickMark(context, "pre-uniqueness", 40);
    collectClickMark(context, "post-uniqueness", 131);
    expect(clickPhaseSegments(context)).toEqual({ configMs: 27, uniqueMs: 91, capacityMs: 0 });
    collectClickMark(context, "pre-capacity-offer", 150);
    collectClickMark(context, "post-capacity-offer", 173);
    expect(clickPhaseSegments(context)).toEqual({ configMs: 27, uniqueMs: 91, capacityMs: 23 });
    expect(clickPhaseSegments({})).toEqual({ configMs: 0, uniqueMs: 0, capacityMs: 0 });
  });

  it("只有一端标记时该段写 0（未采集），不把半段差值当成耗时", () => {
    const context = {};
    collectClickMark(context, "start", 5);
    collectClickMark(context, "pre-capacity-offer", 9);
    expect(clickPhaseSegments(context)).toEqual({ configMs: 0, uniqueMs: 0, capacityMs: 0 });
  });
});

// #UnifiedClickId：CLICK_ID_FORMAT=unified 时，Click ID == 出站 SubID == {click_id} 宏展开，同一串点分两段 ≤32。
describe("#UnifiedClickId generation", () => {
  it("emits one dotted id as clickId, outbound subid and {click_id} macro", async () => {
    const token = await ct3.sign(makePayload({ landingId: "" }), SECRET);
    const { env, writeDataPoint } = makeEnv(
      {
        CLICK_ID_FORMAT: "unified",
        CLICK_CONTEXT_DO: {
          idFromName: () => "attr",
          get: () => ({ putAttribution: async () => "captured" }),
        },
      },
      JSON.stringify({
        ...JSON.parse(OFFER_JSON),
        url: "https://offer.example/path",
        networkOfferParameters: [{ name: "tid", value: "{click_id}" }],
      }),
    );
    const response = await app.request(`/c/${token}`, {}, env);
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!);
    const subid = url.searchParams.get("subid")!;
    expect(subid).toMatch(/^[0-9a-f]{10}\.[0-9a-z]{19}$/);
    expect(subid.length).toBeLessThanOrEqual(32);
    expect(url.searchParams.get("tid")).toBe(subid);
    const clickId = writeDataPoint.mock.calls[0][0].blobs[0] as string;
    expect(clickId).toBe(subid);
  });
});

describe("GET /c/:token 点击热路径", () => {
  it("appends Network Offer parameters to legacy redirects with final signed attribution and one URL encoding", async () => {
    const token = await ct3.sign(makePayload({ landingId: "" }), SECRET);
    const { env, writeDataPoint } = makeEnv(
      {},
      JSON.stringify({
        ...JSON.parse(OFFER_JSON),
        url: "https://offer.example/path?keep=a%26b#section",
        networkOfferParameters: [
          { name: "tid", value: "{click_id}" },
          { name: "context", value: "{keyword}" },
          { name: "offer", value: "{offer_id}" },
          { name: "subid", value: "forged" },
        ],
      }),
    );
    const response = await app.request(`/c/${token}?keyword=${encodeURIComponent("x & y/#中文")}`, {}, env);
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!);
    expect(url.searchParams.get("tid")).toBe(url.searchParams.get("subid"));
    const point = writeDataPoint.mock.calls[0][0];
    expect(decodeOutboundSubIdToUuid(url.searchParams.get("tid")!)).toBe(point.blobs[0]);
    expect(point.blobs[1]).toBe("offer-1");
    expect(url.searchParams.get("context")).toBe("x & y/#中文");
    expect(url.searchParams.get("keep")).toBe("a&b");
    expect(url.searchParams.get("offer")).toBe("offer-1");
    expect(url.hash).toBe("#section");
  });
  it.each([
    { query: "", keyword: "shoes", source: "referrer", searchEngine: "Google" },
    { query: "?keyword=", keyword: "", source: "referrer", searchEngine: "Google" },
    { query: "?kw=campaign", keyword: "campaign", source: "referrer", searchEngine: "Google" },
    { query: "?kw=", keyword: "", source: "referrer", searchEngine: "Google" },
    {
      query: "?se_referrer=https%3A%2F%2Fwww.bing.com%2Fsearch%3Fq%3Dhats",
      keyword: "hats",
      source: "client_asserted",
      searchEngine: "Bing",
    },
  ])("persists shared search input and provenance for $query", async ({ query, keyword, source, searchEngine }) => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv(
      {},
      OFFER_JSON,
      JSON.stringify({ campaignId: "camp-1", inboundAliases: { keyword: ["kw"] } }),
    );
    const response = await app.request(
      `/c/${token}${query}`,
      { headers: { referer: "https://www.google.com/search?q=shoes" } },
      env,
    );
    expect(response.status).toBe(302);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writeDataPoint.mock.calls[0][0].blobs[19])).toMatchObject({
      ...(keyword ? { keyword } : {}),
      searchEngine,
      searchEngineSource: source,
    });
  });

  it("valid token → KV read once → 302 + AE datapoint slots match contract", async () => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const { env, writeDataPoint, kvGet } = makeEnv({}, OFFER_JSON);

    const res = await app.request(
      `/c/${token}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      env,
    );

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe("https://offer.example/landing");
    const outboundToken = location.searchParams.get("subid");
    expect(outboundToken).toBeTruthy();
    // 点击 302 是实时路径：任何层都不得缓存
    expect(res.headers.get("cache-control")).toBe("no-store");
    // KV 读七次：offer + campaign + flows + settings snapshot + 全局版本 + landing-epoch + landing
    expect(kvGet).toHaveBeenCalledTimes(7);
    expect(kvGet.mock.calls.map(([k]) => k)).toEqual([
      "offer:offer-1",
      "campaign:camp-1",
      "flows:camp-1",
      "settings:runtime:v1:test",
      "livecfg:v1:version",
      "livecfg:v1:landing-epoch:landing-1",
      "landing:landing-1",
    ]);

    // AE datapoint 槽位契约断言（§2）
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.indexes).toEqual(["camp-1"]);
    expect(dp.doubles.slice(0, 6)).toEqual([1, 0, 0, 1, 0, 0]); // d1 unique; d4 常量; d5/d6 stream/global（本场景未判=0）
    expect(dp.doubles[6]).toBeGreaterThanOrEqual(0); // d7 bridgeTimeMs（TTB，动态 ms）
    // d7 必须与响应头同源，否则真实用户的 worker 耗时无法回读（AE 里只会是恒 0）。
    const workerDur = Number(/worker;dur=([\d.]+)/.exec(res.headers.get("server-timing") || "")?.[1]);
    expect(Number.isFinite(workerDur)).toBe(true);
    expect(dp.doubles[6]).toBe(Math.round(workerDur));
    expect(dp.doubles[7]).toBe(8); // d8 schema v8
    expect(dp.doubles[10]).toBe(302); // d11 httpStatus
    expect(dp.doubles[12]).toBe(1); // d13 outboundActionCode=redirect
    // #1187 d14–d16：分段耗时与 Server-Timing 的 ph-* 检查点严格同源（同一批 marks，
    // 都由已有 performance.now() 采样点算出）。配置段两端标记必在；判重/容量段按本路径实际
    // 标记存在与否推导（缺失 = 0 = 未采集），所以用同一批 marks 反推期望值。
    const phaseMarks = Object.fromEntries(
      [...(res.headers.get("server-timing") ?? "").matchAll(/(?:^|, )ph-([\w-]+);dur=([\d.]+)/g)].map((m) => [
        m[1],
        Number(m[2]),
      ]),
    );
    const phaseSegments = (from: string, to: string) =>
      phaseMarks[from] === undefined || phaseMarks[to] === undefined ? 0 : phaseMarks[to] - phaseMarks[from];
    expect(phaseMarks.start).toBeGreaterThanOrEqual(0);
    expect(phaseMarks["config-loaded"]).toBeGreaterThanOrEqual(phaseMarks.start);
    expect(dp.doubles[13]).toBe(phaseSegments("start", "config-loaded"));
    expect(dp.doubles[14]).toBe(phaseSegments("pre-uniqueness", "post-uniqueness"));
    expect(dp.doubles[15]).toBe(phaseSegments("pre-capacity-offer", "post-capacity-offer"));
    expect(dp.doubles.length).toBe(16); // d1–d16（v8 起固定 16 个 double）
    expect(dp.blobs[0]).not.toBe(payload.clickId); // 每击新 clickId，不复用 token 占位
    expect(dp.blobs[1]).toBe("offer-1"); // b2
    expect(dp.blobs[2]).toBe(""); // b3: no configured Flow for this Campaign-level link
    expect(dp.blobs[3]).toBe("landing-1"); // b4
    expect(dp.blobs[4]).toBe(""); // b5 渠道空串
    expect(dp.blobs[11]).toBeTruthy(); // b12 ts
    expect(dp.blobs[12]).toBe(""); // b13 subId（无 ?sub_id=）
    expect(dp.blobs.length).toBe(20);
    expect(JSON.parse(dp.blobs[18])).toMatchObject({ ip: "1.2.3.4", ipSource: "cloudflare_header" });
    expect(JSON.parse(dp.blobs[19]).subIds).toHaveLength(10);

    // 出站短引用的 clickId 必须与 AE b1 对齐，postback 才能回查。
    expect(decodeOutboundSubIdToUuid(outboundToken!)).toBe(dp.blobs[0]);
  });

  it("continues the redirect when the campaign exceeds the AE index byte budget", async () => {
    const campaignId = "活动".repeat(17);
    const token = await ct3.sign(makePayload({ campaignId }), SECRET);
    const { env, writeDataPoint } = makeEnv({}, JSON.stringify({ ...JSON.parse(OFFER_JSON), campaignId }));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await app.request(`/c/${token}`, {}, env);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).origin).toBe("https://offer.example");
    expect(writeDataPoint).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({ event: "click_ae_projection_skipped", reason: "index_budget", indexBytes: 102 }),
    );
  });

  it("invalid/tampered token → 422, no AE write, no KV read, no redirect", async () => {
    const { env, kvGet, writeDataPoint } = makeEnv();
    const res = await app.request(`/c/bad-token`, {}, env);
    expect(res.status).toBe(422);
    expect(kvGet).not.toHaveBeenCalled();
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("valid token but offer not in KV → 404 (no silent redirect)", async () => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const { env } = makeEnv({}, null); // offer 查不到
    const res = await app.request(`/c/${token}`, {}, env);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("#753 B1: 无 uniqueness 消费者 → 纯 Cookie 判重（0 DO 调用），AE d1 乐观置新访客", async () => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON);
    // 无 uniqueness filter / bindVisitors / onDecision → 纯 Cookie 判重，不打 UNIQUE_DO。
    uniqueStub.isUnique.mockResolvedValueOnce({ isUnique: false, dupe: "ip_ua" });
    const res = await app.request(
      `/c/${token}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(uniqueStub.isUnique).not.toHaveBeenCalled();
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.doubles[0]).toBe(1); // d1 乐观 isUnique=1（纯 Cookie 首次访问）
  });

  it("需判重（flow 消费 uniqueness）→ repeat 仍 await 判重，AE d1=0", async () => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const flows = JSON.stringify([
      {
        flowId: "f-rep",
        campaignId: "camp-1",
        offerId: "offer-t",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: '{"uniqueness":["false"]}', // IS NOT → 老访客命中
        weight: 100,
        position: 0,
      },
    ]);
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON, null, flows, { "offer:offer-t": OFFER_JSON });
    uniqueStub.isUnique.mockResolvedValueOnce({ isUnique: false, dupe: "ip_ua" });
    const res = await app.request(
      `/c/${token}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].doubles[0]).toBe(0); // d1 isUnique=0（需判重时真实回落）
  });

  it("sets cookie 佐证 header", async () => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const { env } = makeEnv({}, OFFER_JSON);
    const res = await app.request(
      `/c/${token}`,
      { headers: { "user-agent": "M", "cf-connecting-ip": "1.2.3.4" } },
      env,
    );
    const setCookie = res.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
  });

  it("同一链接两次点击 → clickId / subid 均不同（F1）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON);
    const headers = { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" };

    const r1 = await app.request(`/c/${token}`, { headers }, env);
    const r2 = await app.request(`/c/${token}`, { headers }, env);
    const s1 = new URL(r1.headers.get("location")!).searchParams.get("subid");
    const s2 = new URL(r2.headers.get("location")!).searchParams.get("subid");
    expect(s1).toBeTruthy();
    expect(s2).toBeTruthy();
    expect(s1).not.toBe(s2);

    const id1 = writeDataPoint.mock.calls[0][0].blobs[0];
    const id2 = writeDataPoint.mock.calls[1][0].blobs[0];
    expect(id1).not.toBe(id2);
    expect(decodeOutboundSubIdToUuid(s1!)).toBe(id1);
    expect(decodeOutboundSubIdToUuid(s2!)).toBe(id2);
  });

  it("source_id / utm_source 写入 AE b5（F2）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON);
    const res = await app.request(
      `/c/${token}?source_id=fb-ads&utm_source=facebook`,
      { headers: { "user-agent": "M" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("fb-ads");
  });

  it("无查询参数时回退到 token 绑定的 sourceId（F2）", async () => {
    const token = await ct3.sign(makePayload({ sourceId: "token-src" }), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("token-src");
  });

  it("查询参数 source 优先于 token 绑定的 sourceId（F2）", async () => {
    const token = await ct3.sign(makePayload({ sourceId: "token-src" }), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON);
    const res = await app.request(`/c/${token}?source=query-src`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("query-src");
  });

  it("查询参数与 token 都没有 → 回退到 campaign 默认 source（F2）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const campaignJson = JSON.stringify({ campaignId: "camp-1", defaultSourceId: "camp-default" });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("camp-default");
  });

  it("campaign 默认 source 的优先级低于 token 绑定（F2）", async () => {
    const token = await ct3.sign(makePayload({ sourceId: "token-src" }), SECRET);
    const campaignJson = JSON.stringify({ campaignId: "camp-1", defaultSourceId: "camp-default" });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
    await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("token-src");
  });

  it("campaign 配置缺失/损坏 → 空串放行，不阻断点击（F2 非法值策略）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    for (const campaignJson of [null, "not-json"]) {
      const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
      const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
      expect(res.status).toBe(302);
      expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("");
    }
  });

  it("inactive campaign → 404，不写 AE 不跳转（F3）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const campaignJson = JSON.stringify({ campaignId: "camp-1", state: "inactive", defaultSourceId: "" });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("黑名单命中 → 302 到 blockRedirect，写 blocked AE/不判重（F7 #9）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const campaignJson = JSON.stringify({
      campaignId: "camp-1",
      state: "active",
      defaultSourceId: "",
      listMode: "blacklist",
      blacklist: [{ type: "ip", value: "1.2.3.0/24" }],
      whitelist: [],
      blockRedirect: "https://blocked.example/black",
    });
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON, campaignJson);
    const res = await app.request(
      `/c/${token}`,
      { headers: { "user-agent": "M", "cf-connecting-ip": "1.2.3.9" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://blocked.example/black");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const point = writeDataPoint.mock.calls[0][0];
    expect(point.indexes[0]).toBe("camp-1:blocked");
    expect(point.doubles[9]).toBe(1);
    expect(uniqueStub.isUnique).not.toHaveBeenCalled();
  });

  it("黑名单命中且无跳转 → 404（F7 #9）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const campaignJson = JSON.stringify({
      campaignId: "camp-1",
      state: "active",
      defaultSourceId: "",
      listMode: "blacklist",
      blacklist: [{ type: "country", value: "CN" }],
      whitelist: [],
    });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
    const req = new Request(`http://x/c/${token}`, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
    const res = await app.request(req, undefined, env);
    expect(res.status).toBe(404);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].indexes[0]).toBe("camp-1:blocked");
  });

  it("白名单闸门：不在白名单 → 拦截；双方命中按 list_mode 定优先级（F7 #9）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const base = {
      campaignId: "camp-1",
      state: "active",
      defaultSourceId: "",
      blacklist: [{ type: "ua", value: "bot" }],
    };
    // 白名单仅 US；CN 不在白名单 → 拦截（即使无黑名单命中）
    const whitelistOnly = JSON.stringify({
      ...base,
      listMode: "whitelist",
      whitelist: [{ type: "country", value: "US" }],
      blockRedirect: "https://blocked.example/gate",
    });
    {
      const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, whitelistOnly);
      const req = new Request(`http://x/c/${token}`, { headers: { "user-agent": "M" } });
      (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
      const res = await app.request(req, undefined, env);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("https://blocked.example/gate");
      expect(writeDataPoint).toHaveBeenCalledTimes(1);
      expect(writeDataPoint.mock.calls[0][0].indexes[0]).toBe("camp-1:blocked");
    }
    // 双方命中：blacklist 模式拦，whitelist 模式放行
    for (const [mode, expected] of [
      ["blacklist", 404],
      ["whitelist", 302],
    ] as const) {
      const cfg = JSON.stringify({ ...base, listMode: mode, whitelist: [{ type: "country", value: "US" }] });
      const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, cfg);
      const req = new Request(`http://x/c/${token}`, { headers: { "user-agent": "Mozilla bot" } });
      (req as Request & { cf?: { country?: string } }).cf = { country: "US" };
      const res = await app.request(req, undefined, env);
      expect(res.status, mode).toBe(expected);
      expect(writeDataPoint).toHaveBeenCalledTimes(1);
      expect(writeDataPoint.mock.calls[0][0].indexes[0]).toBe(mode === "blacklist" ? "camp-1:blocked" : "camp-1");
    }
  });

  it("白名单为空时黑名单仍拦截（list_mode=whitelist 不豁免，F7 #9）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const campaignJson = JSON.stringify({
      campaignId: "camp-1",
      state: "active",
      defaultSourceId: "",
      listMode: "whitelist",
      blacklist: [{ type: "country", value: "CN" }],
      whitelist: [],
      blockRedirect: "https://blocked.example/only-black",
    });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
    const req = new Request(`http://x/c/${token}`, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
    const res = await app.request(req, undefined, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://blocked.example/only-black");
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].indexes[0]).toBe("camp-1:blocked");
  });

  it("KV 名单形状损坏 → fail-open 正常放行（F7 #9）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const campaignJson = JSON.stringify({
      campaignId: "camp-1",
      state: "active",
      defaultSourceId: "",
      listMode: "blacklist",
      blacklist: "oops",
      whitelist: { type: "ip", value: "1.2.3.4" },
    });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignJson);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
  });

  it("paused offer → 404，不跳转（F3）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const paused = JSON.stringify({ offerId: "offer-1", url: "https://offer.example/landing", status: "paused" });
    const { env, writeDataPoint } = makeEnv({}, paused);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(404);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  const FLOW_JSON = JSON.stringify([
    {
      flowId: "flow-1",
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: "landing-1",
      isDefault: false,
      state: "active",
    },
  ]);

  it("flow 绑定 landing 且 KV 有 HTML → 200 HTML（F3 LP 路由）", async () => {
    const token = await ct3.sign(makePayload({ flowId: "flow-1" }), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, FLOW_JSON, {
      "landing:landing-1": "<html><body>LP</body></html>",
    });
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("LP");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[1]).toBe("offer-1");
    expect(dp.blobs[2]).toBe("flow-1");
    expect(dp.blobs[3]).toBe("landing-1");
  });

  it("flow 绑定 landing 但 KV 无 HTML → 回退 offer 302（F3）", async () => {
    const token = await ct3.sign(makePayload({ flowId: "flow-1" }), SECRET);
    const { env } = makeEnv({}, OFFER_JSON, null, FLOW_JSON);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).origin).toBe("https://offer.example");
  });

  it("Campaign token 的 inactive flow 不参与决策 → 回退 token offer，AE 不记该 flow（F3）", async () => {
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    const inactive = JSON.stringify([
      {
        flowId: "flow-1",
        campaignId: "camp-1",
        offerId: "offer-9",
        landingId: "landing-1",
        isDefault: false,
        state: "inactive",
      },
    ]);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, inactive);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).origin).toBe("https://offer.example");
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[1]).toBe("offer-1");
    expect(dp.blobs[2]).toBe("");
    expect(dp.blobs[3]).toBe("");
    const bound = await ct3.sign(makePayload({ flowId: "flow-1" }), SECRET);
    writeDataPoint.mockClear();
    const inactiveBoundResponse = await app.request(`/c/${bound}`, { headers: { "user-agent": "M" } }, env);
    expect(inactiveBoundResponse.status).toBe(404);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("token 未绑定 flow → 用 campaign 默认 flow 的 offer（F3）", async () => {
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    const flows = JSON.stringify([
      {
        flowId: "f-default",
        campaignId: "camp-1",
        offerId: "offer-2",
        landingId: null,
        isDefault: true,
        state: "active",
      },
    ]);
    const offer2 = JSON.stringify({ offerId: "offer-2", url: "https://offer.example/two", status: "active" });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, flows, { "offer:offer-2": offer2 });
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/two");
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[1]).toBe("offer-2");
    expect(dp.blobs[2]).toBe("f-default");
  });

  it("flow 过滤器按国家命中/不命中（F3）", async () => {
    const flows = JSON.stringify([
      {
        flowId: "us-flow",
        campaignId: "camp-1",
        offerId: "offer-us",
        landingId: null,
        isDefault: false,
        state: "active",
        filters: '{"country":["US"]}',
        weight: 100,
        position: 0,
      },
      {
        flowId: "cn-flow",
        campaignId: "camp-1",
        offerId: "offer-cn",
        landingId: null,
        isDefault: true,
        state: "active",
        filters: '{"country":["CN"]}',
        weight: 100,
        position: 1,
      },
    ]);
    const offers = {
      "offer:offer-us": JSON.stringify({ offerId: "offer-us", url: "https://offer.example/us", status: "active" }),
      "offer:offer-cn": JSON.stringify({ offerId: "offer-cn", url: "https://offer.example/cn", status: "active" }),
    };
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    for (const [country, expected, flow] of [
      ["US", "/us", "us-flow"],
      ["CN", "/cn", "cn-flow"],
    ] as const) {
      const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, flows, offers);
      const req = new Request(`http://localhost/c/${token}`, { headers: { "user-agent": "M" } });
      (req as Request & { cf?: { country?: string } }).cf = { country };
      const res = await app.request(req, undefined, env);
      expect(res.status).toBe(302);
      expect(new URL(res.headers.get("location")!).pathname).toBe(expected);
      expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe(flow);
    }
  });

  it("加权轮换：25/75 权重下 1000 次点击分配比例在 ±6% 内（F3）", async () => {
    const flows = JSON.stringify([
      {
        flowId: "f-25",
        campaignId: "camp-1",
        offerId: "offer-25",
        landingId: null,
        isDefault: false,
        state: "active",
        filters: null,
        weight: 25,
        position: 0,
      },
      {
        flowId: "f-75",
        campaignId: "camp-1",
        offerId: "offer-75",
        landingId: null,
        isDefault: false,
        state: "active",
        filters: null,
        weight: 75,
        position: 1,
      },
    ]);
    const offers = {
      "offer:offer-25": JSON.stringify({ offerId: "offer-25", url: "https://offer.example/25", status: "active" }),
      "offer:offer-75": JSON.stringify({ offerId: "offer-75", url: "https://offer.example/75", status: "active" }),
    };
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, flows, offers);
    const N = 1000;
    // Sampling asserts routing below; avoid one request-log IPC message per click.
    const requestLog = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (let i = 0; i < N; i++) {
        const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
        expect(res.status).toBe(302);
      }
      const ids = writeDataPoint.mock.calls.map(([dp]) => dp.blobs[2]);
      const share75 = ids.filter((id) => id === "f-75").length / N;
      expect(Math.abs(share75 - 0.75)).toBeLessThanOrEqual(0.06);
    } finally {
      requestLog.mockRestore();
    }
  }, 20000);

  // ---------- #30 设置运行时接线 ----------

  const SETTINGS_KEY = "settings:runtime:v1:test";
  function runtimeJson(over: Record<string, any> = {}): string {
    return JSON.stringify({ version: 1, ...over });
  }

  it("#30 自定义 source 别名 src → AE b5", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, null, {
      [SETTINGS_KEY]: runtimeJson({ main: { aliases: { source: "source, utm_source, src" } } }),
    });
    const res = await app.request(`/c/${token}?src=fb`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe("fb");
  });

  it("#30 sub_id 别名字段写入 AE b13", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, null, {
      [SETTINGS_KEY]: runtimeJson({ main: { aliases: { sub_id_1: "aff_sub" } } }),
    });
    const res = await app.request(`/c/${token}?aff_sub=aff-42`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[12]).toBe("aff-42");
  });

  it("#30 Bot UA 签名命中 → isBot=1 / device=bot", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, null, {
      [SETTINGS_KEY]: runtimeJson({
        bots: { enableUserAgentList: true, extraSignatures: "MyCrawler\nEvilBot" },
      }),
    });
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "Mozilla/5.0 MyCrawler/1.0" } }, env);
    expect(res.status).toBe(302);
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[9]).toBe("1");
    expect(dp.blobs[6]).toBe("bot");
  });

  it("#30 Bot IP CIDR 命中 → isBot=1", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, null, {
      [SETTINGS_KEY]: runtimeJson({ bots: { enableIpList: true, extraIpList: "10.0.0.0/8" } }),
    });
    const res = await app.request(
      `/c/${token}`,
      {
        headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "10.9.8.7" },
      },
      env,
    );
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[9]).toBe("1");
  });

  it("#30 空 UA 按设置判 bot", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, null, {
      [SETTINGS_KEY]: runtimeJson({ bots: { emptyUaAsBot: true } }),
    });
    const res = await app.request(`/c/${token}`, {}, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[9]).toBe("1");
  });

  it("#30 privacy.allowCollectingData=false → 不写 AE、不查 DO，但仍跳转", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON, null, null, {
      [SETTINGS_KEY]: runtimeJson({ privacy: { allowCollectingData: false } }),
    });
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint).not.toHaveBeenCalled();
    expect(uniqueStub.isUnique).not.toHaveBeenCalled();
  });

  it("persists outbound attribution even when collection privacy is disabled", async () => {
    const putAttribution = vi.fn().mockResolvedValue({ status: "captured" });
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv(
      {
        CLICK_CONTEXT_DO: {
          idFromName: () => "attribution-shard",
          get: () => ({ putAttribution }),
        } as unknown as DurableObjectNamespace,
      },
      OFFER_JSON,
      null,
      null,
      { [SETTINGS_KEY]: runtimeJson({ privacy: { allowCollectingData: false } }) },
    );
    const waitUntilTasks: Promise<unknown>[] = [];
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env, {
      waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p),
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext);
    expect(res.status).toBe(302);
    expect(writeDataPoint).not.toHaveBeenCalled();
    const subid = new URL(res.headers.get("location")!).searchParams.get("subid")!;
    await Promise.all(waitUntilTasks);
    expect(putAttribution).toHaveBeenCalledOnce();
    const record = putAttribution.mock.calls[0][0];
    expect(decodeOutboundSubIdToUuid(subid)).toBe(record.clickId);
    expect(record).toMatchObject({
      campaignId: "camp-1",
      offerId: "offer-1",
      flowId: "",
      landingId: "landing-1",
      sourceId: "",
    });
  });

  it("persists outbound attribution for the direct-URL branch even when collection privacy is disabled", async () => {
    const putAttribution = vi.fn().mockResolvedValue({ status: "captured" });
    const flows = JSON.stringify([
      {
        flowId: "f-direct",
        campaignId: "camp-1",
        offerId: "offer-flow",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: null,
        weight: 100,
        position: 0,
        directUrl: "https://d.example/attr",
      },
    ]);
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    const { env, writeDataPoint } = makeEnv(
      {
        CLICK_CONTEXT_DO: {
          idFromName: () => "attribution-shard",
          get: () => ({ putAttribution }),
        } as unknown as DurableObjectNamespace,
      },
      OFFER_JSON,
      null,
      flows,
      { [SETTINGS_KEY]: runtimeJson({ privacy: { allowCollectingData: false } }) },
    );
    const waitUntilTasks: Promise<unknown>[] = [];
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env, {
      waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p),
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext);
    expect(res.status).toBe(302);
    const location = res.headers.get("location")!;
    expect(location).toContain("https://d.example/attr");
    expect(writeDataPoint).not.toHaveBeenCalled();
    await Promise.all(waitUntilTasks);
    expect(putAttribution).toHaveBeenCalledOnce();
    const record = putAttribution.mock.calls[0][0];
    const subid = new URL(location).searchParams.get("subid")!;
    expect(decodeOutboundSubIdToUuid(subid)).toBe(record.clickId);
    expect(record).toMatchObject({ campaignId: "camp-1", offerId: "", flowId: "f-direct", landingId: "" });
  });

  it("#30 运行时设置缺失 → 默认值放行（采集开启、非 bot）", async () => {
    const token = await ct3.sign(makePayload(), SECRET);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "Mozilla/5.0" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].blobs[9]).toBe("0");
  });
});

// ---------- #101 Forced 三层决策（对齐 Keitaro How flows work：Forced→Regular→Default） ----------
// 快照经 loadCampaignFlows 归一化（boolean→三态数字），下列用例一律写三态数字；
// boolean 兼容由 flow-config 单测与「旧快照 boolean 兼容」用例覆盖。

describe("#101 Forced/Regular/Default 三层决策", () => {
  function flowJson(over: Record<string, unknown>): Record<string, unknown> {
    return {
      flowId: "f-x",
      campaignId: "camp-1",
      offerId: "offer-x",
      landingId: null,
      isDefault: 0,
      state: "active",
      filters: null,
      weight: 100,
      position: 0,
      ...over,
    };
  }
  function offerJson(id: string): string {
    return JSON.stringify({ offerId: id, url: `https://offer.example/${id}`, status: "active" });
  }
  const tokenFor = async (over: Partial<Ct3TokenPayload> = {}) =>
    ct3.sign(makePayload({ flowId: "", landingId: "", ...over }), SECRET);

  it("Forced 命中 → 优先于 Regular 权重，无论 position/weight", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-reg", offerId: "offer-reg", weight: 9900, position: 0 }),
      flowJson({ flowId: "f-forced", offerId: "offer-forced", isDefault: 2, weight: 100, position: 9 }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-forced": offerJson("offer-forced"),
      "offer:offer-reg": offerJson("offer-reg"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-forced");
  });

  it("多个 Forced → position 升序取第一个 filters 命中者", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-forced-2", offerId: "offer-2", isDefault: 2, position: 1, filters: '{"country":["US"]}' }),
      flowJson({ flowId: "f-forced-1", offerId: "offer-1", isDefault: 2, position: 0 }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-1": offerJson("offer-1"),
      "offer:offer-2": offerJson("offer-2"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-forced-1");
  });

  it("Forced 全不命中 filters → 回落 Regular 加权（Forced 不拦组）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-forced", offerId: "offer-forced", isDefault: 2, filters: '{"country":["US"]}' }),
      flowJson({ flowId: "f-reg", offerId: "offer-reg", weight: 10000 }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-forced": offerJson("offer-forced"),
      "offer:offer-reg": offerJson("offer-reg"),
    });
    const req = new Request(`http://localhost/c/${await tokenFor()}`, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
    const res = await app.request(req, undefined, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-reg");
  });

  it("Regular 不命中 + 无 Forced → Default 兜底（Default 不过滤）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-reg", offerId: "offer-reg", filters: '{"country":["US"]}' }),
      flowJson({ flowId: "f-default", offerId: "offer-default", isDefault: 1, filters: '{"country":["DE"]}' }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-default": offerJson("offer-default"),
      "offer:offer-reg": offerJson("offer-reg"),
    });
    const req = new Request(`http://localhost/c/${await tokenFor()}`, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
    const res = await app.request(req, undefined, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-default");
  });

  it("Default flow 未绑 offer → 回落 token offer（门牌语义，非 404）", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-default", offerId: null, isDefault: 1 })]);
    // makeEnv 对一切 offer:* 键返回同一 offerJson（OFFER_JSON → offerId offer-1）
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, flows);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    // 门牌：AE 记 flow=f-default（决策确实选中该 flow），offer 记 token offer
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-1");
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-default");
  });

  it("选中的 flow 绑定 offer 无 URL → 404（不静默回落 token offer）", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-default", offerId: "offer-nourl", isDefault: 1 })]);
    const { env } = makeEnv({}, JSON.stringify({ offerId: "offer-nourl", url: "", status: "active" }), null, flows);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(404);
  });

  it("inactive Forced 不参与决策 → Regular 照常轮换", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-forced", offerId: "offer-forced", isDefault: 2, state: "inactive" }),
      flowJson({ flowId: "f-reg", offerId: "offer-reg" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-forced": offerJson("offer-forced"),
      "offer:offer-reg": offerJson("offer-reg"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-reg");
  });

  it("token 显式绑定 Regular flow 且 active → 绑定优先于 Forced", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-forced", offerId: "offer-forced", isDefault: 2 }),
      flowJson({ flowId: "f-bound", offerId: "offer-bound" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-forced": offerJson("offer-forced"),
      "offer:offer-bound": offerJson("offer-bound"),
    });
    const res = await app.request(
      `/c/${await tokenFor({ flowId: "f-bound" })}`,
      { headers: { "user-agent": "M" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-bound");
  });

  it("旧快照 boolean 兼容：isDefault=true 等价 1（Default 兜底），false 等价 0", async () => {
    const flows = JSON.stringify([
      { ...flowJson({ flowId: "f-reg", offerId: "offer-reg", filters: '{"country":["US"]}' }), isDefault: false },
      { ...flowJson({ flowId: "f-default", offerId: "offer-default" }), isDefault: true },
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-default": offerJson("offer-default"),
      "offer:offer-reg": offerJson("offer-reg"),
    });
    const req = new Request(`http://localhost/c/${await tokenFor()}`, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
    const res = await app.request(req, undefined, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-default");
  });
  it("#104-S1 两行 100/0 → 始终落 A 行 offer（0 权重行不参与）", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-rows",
        offerId: "offer-flow",
        rows: [
          { landingId: null, offerId: "offer-a", weight: 100, position: 0 },
          { landingId: null, offerId: "offer-b", weight: 0, position: 1 },
        ],
      }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-a": offerJson("offer-a"),
      "offer:offer-b": offerJson("offer-b"),
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-a");
  });

  it("两行 50/50 十次 1k 采样（合计 10k）：偏差 <5%", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-rows",
        offerId: "offer-flow",
        rows: [
          { landingId: null, offerId: "offer-a", weight: 50, position: 0 },
          { landingId: null, offerId: "offer-b", weight: 50, position: 1 },
        ],
      }),
    ]);
    const counts: Record<string, number> = { "offer-a": 0, "offer-b": 0 };
    // Keep all 10k route requests while excluding their unasserted request-log output.
    const requestLog = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (let i = 0; i < 10; i++) {
        const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
          "offer:offer-a": offerJson("offer-a"),
          "offer:offer-b": offerJson("offer-b"),
          "offer:offer-flow": offerJson("offer-flow"),
        });
        for (let j = 0; j < 1000; j++) {
          const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
          expect(res.status).toBe(302);
          const offer = writeDataPoint.mock.calls.at(-1)![0].blobs[1] as string; // 每击 1 次调用，取本次（勿读 calls[0]——那是该轮首击）
          counts[offer] = (counts[offer] ?? 0) + 1;
        }
      }
      // 10k 中各 5k 期望；±6% 容差（4700~5300）
      expect(counts["offer-a"]).toBeGreaterThan(4700);
      expect(counts["offer-a"]).toBeLessThan(5300);
      expect(counts["offer-b"]).toBeGreaterThan(4700);
      expect(counts["offer-b"]).toBeLessThan(5300);
    } finally {
      requestLog.mockRestore();
    }
  }, 300_000);

  it("行 offer 缺省 → 回退 flow 顶层 offerId；行 landing 命中 → AE 记行 landing", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-rows",
        offerId: "offer-flow",
        landingId: "landing-flow",
        rows: [{ landingId: "landing-row", offerId: null, weight: 100, position: 0 }],
      }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-flow"); // 行 offer 缺省回退顶层
    expect(writeDataPoint.mock.calls[0][0].blobs[3]).toBe("landing-row"); // 行 landing 命中
  });

  it("rows 权重全 0 → 跳过行级，回退 flow 顶层 offer（不 404）", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-rows",
        offerId: "offer-flow",
        rows: [{ landingId: null, offerId: "offer-a", weight: 0, position: 0 }],
      }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-a": offerJson("offer-a"),
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-flow");
  });

  it("无 rows 字段（旧快照）→ 行为与 S1 前完全一致", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-plain", offerId: "offer-flow" })]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-flow");
  });

  // ---------- #104-S2：Direct URL schema（Keitaro「Direct Redirect」） ----------
  it("directUrl 命中 → 直接 302 目标 URL（带 subid token）；AE offer/landing 记空、flow 记归属", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-direct", offerId: "offer-flow", directUrl: "https://d.example/x" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain("https://d.example/x");
    expect(loc).toContain("subid=");
    expect(res.headers.get("set-cookie")).toContain("ct=");
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[1]).toBe(""); // offerId：Direct URL 无 offer 维度
    expect(dp.blobs[2]).toBe("f-direct"); // flowId 归属保留
    expect(dp.blobs[3]).toBe(""); // landingId
    // #perf d7 口径统一：direct-url 也是真实用户响应，必须写 d7 且与 Server-Timing 同源。
    // 缺了它，按 d7 读 P95 会把这类流量静默排除成 TTB_ABSENT。
    const workerDur = Number(/worker;dur=([\d.]+)/.exec(res.headers.get("server-timing") || "")?.[1]);
    expect(Number.isFinite(workerDur)).toBe(true);
    expect(dp.doubles[6]).toBe(Math.round(workerDur));
  });

  it("Campaign send_query_params 同样作用于 Flow Direct URL", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-direct", directUrl: "https://d.example/x" })]);
    const campaign = JSON.stringify({ campaignId: "camp-1", state: "active", sendQueryParams: true });
    const { env } = makeEnv({}, offerJson("offer-token"), campaign, flows);
    const res = await app.request(`/c/${await tokenFor()}?external_id=ext-7`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("external_id")).toBe("ext-7");
    expect(location.searchParams.get("subid")).toBeTruthy();
  });

  it("directUrl 非 https → 静默回退 offer 链（不让点击落空）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-insec", offerId: "offer-flow", directUrl: "http://d.example/x" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).not.toContain("d.example");
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-flow");
  });

  it("directUrl 指向本域（回环）→ 静默回退 offer 链", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-loop", offerId: "offer-flow", directUrl: "https://localhost:8787/x" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(
      `https://localhost:8787/c/${await tokenFor()}`,
      { headers: { "user-agent": "M" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).not.toContain("localhost:8787/x");
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-flow");
  });

  it("collect_clicks=false + directUrl → 302 直达但零 AE 写（#107 判定沿用）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-nc", offerId: "offer-flow", directUrl: "https://d.example/nc", collectClicks: false }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("https://d.example/nc");
    expect(writeDataPoint.mock.calls.length).toBe(0);
  });

  it("脏快照 directUrl 与 rows 并存 → 点击侧 direct 优先（确定性；写入层已互斥拦截）", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-dirty",
        offerId: "offer-flow",
        directUrl: "https://d.example/dirty",
        rows: [{ landingId: null, offerId: "offer-flow", weight: 100, position: 0 }],
      }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("https://d.example/dirty");
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-dirty");
  });

  // ---------- #104-S3：Action schema（Keitaro「Action」） ----------
  it("actionType=show_text → 200 返回 payload 且写 AE（offer/landing 空、flow 归属保留）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-text", offerId: "offer-flow", actionType: "show_text", actionPayload: "hello action" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello action");
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[1]).toBe(""); // offerId：action 无 offer 维度
    expect(dp.blobs[2]).toBe("f-text"); // flowId 归属保留
    expect(dp.blobs[3]).toBe(""); // landingId
    // #perf d7 口径统一：action 交付也是真实响应，必须写 d7 且与 Server-Timing 同源。
    const workerDur = Number(/worker;dur=([\d.]+)/.exec(res.headers.get("server-timing") || "")?.[1]);
    expect(Number.isFinite(workerDur)).toBe(true);
    expect(dp.doubles[6]).toBe(Math.round(workerDur));
  });

  it("actionType=show_html → 200 text/html 返回 payload 且写 AE", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-html", offerId: "offer-flow", actionType: "show_html", actionPayload: "<b>hi</b>" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toBe("<b>hi</b>");
    expect(writeDataPoint.mock.calls.length).toBe(1);
  });

  it("actionType=show_404 → 404 且不写 AE（与现有 404 不计数口径一致）", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-404", offerId: "offer-flow", actionType: "show_404" })]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(404);
    expect(writeDataPoint.mock.calls.length).toBe(0);
  });

  it("actionType=do_nothing → 200 空体，不写 AE、不跳转", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-dn", offerId: "offer-flow", actionType: "do_nothing", actionPayload: "ignored" }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(res.headers.get("location")).toBeNull();
    expect(writeDataPoint.mock.calls.length).toBe(0);
  });

  it("actionType + collect_clicks=false → show_text 仍 200 但零 AE 写（#107 判定沿用）", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-nc2",
        offerId: "offer-flow",
        actionType: "show_text",
        actionPayload: "quiet",
        collectClicks: false,
      }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("quiet");
    expect(writeDataPoint.mock.calls.length).toBe(0);
  });

  it("脏快照 actionType 界外值 → 收敛 null，走 offer 链（回归不破）", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-bad", offerId: "offer-flow", actionType: "bogus" })]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("offer-flow");
  });

  it("directUrl 与 actionType 并存（脏快照）→ direct 优先（确定性 direct → action → offer）", async () => {
    const flows = JSON.stringify([
      flowJson({
        flowId: "f-da",
        offerId: "offer-flow",
        directUrl: "https://d.example/da",
        actionType: "show_text",
        actionPayload: "nope",
      }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), null, flows, {
      "offer:offer-flow": offerJson("offer-flow"),
    });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("https://d.example/da");
  });
});

// ---------- #102 Flow Filters 求值器（Keitaro IS/IS NOT + AND/OR 对标） ----------
describe("#102 Flow Filters 求值器（Keitaro IS/IS NOT + AND/OR 对标）", () => {
  function flowJson(over: Record<string, unknown>): Record<string, unknown> {
    return {
      flowId: "f-x",
      campaignId: "camp-1",
      offerId: "offer-x",
      landingId: null,
      isDefault: 0,
      state: "active",
      filters: null,
      weight: 100,
      position: 0,
      ...over,
    };
  }
  const tokenFor = async (over: Partial<Ct3TokenPayload> = {}) =>
    ct3.sign(makePayload({ flowId: "", landingId: "", ...over }), SECRET);

  /** 单 flow（无竞争）+ 指定 filters，返回点击是否落到该 flow。 */
  async function hitsFlow(
    filters: string,
    opts: { country?: string; keyword?: string; unique?: boolean; subId?: string } = {},
  ): Promise<boolean> {
    const flows = JSON.stringify([flowJson({ flowId: "f-t", offerId: "offer-t", filters })]);
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON, null, flows, {
      "offer:offer-t": OFFER_JSON,
    });
    if (opts.unique === false) uniqueStub.isUnique.mockResolvedValue({ isUnique: false, dupe: "ip_ua" });
    const url = new URL(`http://localhost/c/${await tokenFor()}`);
    if (opts.keyword !== undefined) url.searchParams.set("keyword", opts.keyword);
    if (opts.subId !== undefined) url.searchParams.set("sub_id", opts.subId);
    const req = new Request(url, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: opts.country ?? "US" };
    const res = await app.request(req, undefined, env);
    return res.status === 302 && writeDataPoint.mock.calls[0]?.[0]?.blobs?.[2] === "f-t";
  }

  it("__mode=OR：任一条命中即选入（country CN + device mobile，UA mobile 命中其一）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-t", offerId: "offer-t", filters: '{"__mode":"OR","country":["CN"],"device":["mobile"]}' }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, flows, { "offer:offer-t": OFFER_JSON });
    const url = new URL(`http://localhost/c/${await tokenFor()}`);
    const req = new Request(url, {
      headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" },
    });
    (req as Request & { cf?: { country?: string } }).cf = { country: "US" };
    const res = await app.request(req, undefined, env);
    expect(res.status === 302 && writeDataPoint.mock.calls[0]?.[0]?.blobs?.[2] === "f-t").toBe(true);
  });

  it("__mode=AND（默认）：须全条命中才选入", async () => {
    expect(await hitsFlow('{"country":["CN"],"device":["mobile"]}', { country: "US" })).toBe(false);
  });

  it("AND 且全部命中 → 选入（回归：存量 4 维语义不变）", async () => {
    expect(await hitsFlow('{"country":["US"],"device":["desktop"]}', { country: "US" })).toBe(true);
  });

  it("OR 且全部不命中 → 不选入", async () => {
    expect(await hitsFlow('{"__mode":"OR","country":["CN"],"device":["mobile"]}', { country: "US" })).toBe(false);
  });

  it("keyword 为包含语义：utm_term 命中 → 选入", async () => {
    expect(await hitsFlow('{"keyword":["shoes"]}', { keyword: "buy-shoes-now" })).toBe(true);
  });

  it("keyword 不命中 → 不选入（不再静默 fail-open）", async () => {
    expect(await hitsFlow('{"keyword":["shoes"]}', { keyword: "hats" })).toBe(false);
  });

  it('uniqueness IS（["true"]）→ 只要新访客', async () => {
    expect(await hitsFlow('{"uniqueness":["true"]}', { unique: true })).toBe(true);
    expect(await hitsFlow('{"uniqueness":["true"]}', { unique: false })).toBe(false);
  });

  it('uniqueness IS NOT（["false"]）→ 只要老访客', async () => {
    expect(await hitsFlow('{"uniqueness":["false"]}', { unique: false })).toBe(true);
    expect(await hitsFlow('{"uniqueness":["false"]}', { unique: true })).toBe(false);
  });

  it("unknown 维度不可用时拒绝该 Flow 并记录原因（#190）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await hitsFlow('{"totally_unknown_dim":["x"]}')).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("空值条目（values=[]）不参与求值，不掐死流量", async () => {
    expect(await hitsFlow('{"country":[]}')).toBe(true);
    expect(await hitsFlow('{"__mode":"AND","country":[],"device":["desktop"]}')).toBe(true);
  });

  it("subId 维度走 resolveSubId（?sub_id= 命中）", async () => {
    expect(await hitsFlow('{"subId":["abc"]}', { subId: "abc" })).toBe(true);
    expect(await hitsFlow('{"subId":["abc"]}', { subId: "zzz" })).toBe(false);
  });

  it("损坏 JSON 拒绝该 Flow；未配置 filters 继续不过滤（#190）", async () => {
    expect(await hitsFlow("{not json")).toBe(false);
    expect(await hitsFlow("")).toBe(true);
  });
});

// ---------- #103 flow_rotation 档位（对齐 Keitaro streams.html「Split-testing」） ----------
describe("#103 Regular 组按 campaign.flow_rotation 档位抽签", () => {
  function flowJson(over: Record<string, unknown>): Record<string, unknown> {
    return {
      flowId: "f-x",
      campaignId: "camp-1",
      offerId: "offer-x",
      landingId: null,
      isDefault: 0,
      state: "active",
      filters: null,
      weight: 100,
      position: 0,
      ...over,
    };
  }
  function offerJson(id: string): string {
    return JSON.stringify({ offerId: id, url: `https://offer.example/${id}`, status: "active" });
  }
  const tokenFor = async () => ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
  const campaignCfg = (rotation: unknown) =>
    JSON.stringify({
      campaignId: "camp-1",
      state: "active",
      ...(rotation === undefined ? {} : { flowRotation: rotation }),
    });
  const TWO_FLOWS = JSON.stringify([
    flowJson({ flowId: "f-a", offerId: "offer-a", weight: 100, position: 0 }),
    flowJson({ flowId: "f-b", offerId: "offer-b", weight: 100, position: 1 }),
  ]);
  const OFFERS = {
    "offer:offer-a": offerJson("offer-a"),
    "offer:offer-b": offerJson("offer-b"),
  };

  it("sequential → 多击全落 position 最小者（确定性首位优先，忽略权重）", async () => {
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), campaignCfg("sequential"), TWO_FLOWS, OFFERS);
    for (let i = 0; i < 20; i++) {
      const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
      expect(res.status).toBe(302);
      expect(writeDataPoint.mock.calls[i][0].blobs[2]).toBe("f-a");
    }
  });

  it("random → 忽略权重等权分布：100/100 两 flow 各 ~50%（20 击两种都有）", async () => {
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), campaignCfg("random"), TWO_FLOWS, OFFERS);
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
      expect(res.status).toBe(302);
      seen.add(writeDataPoint.mock.calls[i][0].blobs[2] as string);
    }
    // hash 均匀性下 20 击两 flow 均出现（全落一边概率 2^-19，工程上视为不可能）
    expect(seen.has("f-a")).toBe(true);
    expect(seen.has("f-b")).toBe(true);
  });

  it("weighted（默认档）→ 100/0 全落前者；旧 KV 快照无 flowRotation 字段 → 回归不破", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-a", offerId: "offer-a", weight: 100 }),
      flowJson({ flowId: "f-zero", offerId: "offer-zero", weight: 0 }),
    ]);
    const OFFERS2 = { ...OFFERS, "offer:offer-zero": offerJson("offer-zero") };
    for (const cfg of [campaignCfg("weighted"), campaignCfg(undefined)]) {
      const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), cfg, flows, OFFERS2);
      const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
      expect(res.status).toBe(302);
      expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-a");
    }
  });

  it("sequential 首位 filters 不命中 → 取下一个命中者（position 序，非权重）", async () => {
    const flows = JSON.stringify([
      flowJson({ flowId: "f-first", offerId: "offer-a", position: 0, filters: '{"country":["US"]}' }),
      flowJson({ flowId: "f-second", offerId: "offer-b", position: 1 }),
    ]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), campaignCfg("sequential"), flows, OFFERS);
    const req = new Request(`http://localhost/c/${await tokenFor()}`, { headers: { "user-agent": "M" } });
    (req as Request & { cf?: { country?: string } }).cf = { country: "CN" };
    const res = await app.request(req, undefined, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-second");
  });
});

// ---------- #107 collect_clicks（对齐 Keitaro streams.html「Collect clicks」） ----------
describe("#107 关闭采集的 flow 被选中：跳转照常、不写 AE", () => {
  function flowJson(over: Record<string, unknown>): Record<string, unknown> {
    return {
      flowId: "f-x",
      campaignId: "camp-1",
      offerId: "offer-x",
      landingId: null,
      isDefault: 0,
      state: "active",
      filters: null,
      weight: 100,
      position: 0,
      ...over,
    };
  }
  function offerJson(id: string): string {
    return JSON.stringify({ offerId: id, url: `https://offer.example/${id}`, status: "active" });
  }
  const tokenFor = async () => ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
  const campaignCfg = JSON.stringify({ campaignId: "camp-1", state: "active" });
  const OFFERS = { "offer:offer-a": offerJson("offer-a"), "offer:offer-b": offerJson("offer-b") };

  it("collectClicks=false flow 抽中 → 302 照常、writeDataPoint 零调用", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-a", offerId: "offer-a", collectClicks: false })]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), campaignCfg, flows, OFFERS);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("offer.example/offer-a");
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("旧 KV 快照无 collectClicks 字段（undefined）→ 正常写 AE（回归不破）", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-a", offerId: "offer-a" })]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), campaignCfg, flows, OFFERS);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("f-a");
  });

  it("toFlowConfig 映射：collect_clicks 0→false / 1→true / 缺失→true", async () => {
    const { toFlowConfig } = await import("../lib/flow-config");
    expect(toFlowConfig({ id: "f1", collect_clicks: 0 }).collectClicks).toBe(false);
    expect(toFlowConfig({ id: "f1", collect_clicks: 1 }).collectClicks).toBe(true);
    expect(toFlowConfig({ id: "f1" }).collectClicks).toBe(true);
  });

  it("collectClicks=false 的 Default flow 兜底命中 → 同样不写 AE（三态均受控）", async () => {
    const flows = JSON.stringify([flowJson({ flowId: "f-d", offerId: "offer-b", isDefault: 1, collectClicks: false })]);
    const { env, writeDataPoint } = makeEnv({}, offerJson("offer-token"), campaignCfg, flows, OFFERS);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("offer.example/offer-b");
    expect(writeDataPoint).not.toHaveBeenCalled();
  });
});

// ---------- #135 Campaign 配置闭环 runtime（cost 群 + uniqueness 群） ----------
// 存储半边（0029 列 + read-back）已在 main；本组验证点击热路径运行时消费：
// cost 四折算 + cost_auto 参数优先 + TTL 可配 + bindVisitors 维度 + 旧快照回退。
describe("#135 Campaign cost 群：per-click cost 写入 AE d2", () => {
  const SETTINGS_KEY = "settings:runtime:v1:test";
  const runtimeJson = (over: Record<string, unknown>): string => JSON.stringify({ version: 1, ...over });
  const campaignCfg = (over: Record<string, unknown>): string =>
    JSON.stringify({ campaignId: "camp-1", state: "active", ...over });
  const tokenFor = async () => ct3.sign(makePayload(), SECRET);

  it("静态 cost cpc：campaign.cost=2.5 → AE d2=2.5（原值 per-click）", async () => {
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignCfg({ cost: 2.5, costModel: "cpc" }));
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles.slice(0, 6)).toEqual([1, 2.5, 0, 1, 0, 0]); // d8 schema v5（d7 bridgeTimeMs 动态不计精确） schema v4
  });

  it("cpm 折算：campaign.cost=3000 cost_model=cpm → AE d2=3（3000/1000 per-click）", async () => {
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignCfg({ cost: 3000, costModel: "cpm" }));
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(3);
  });

  it("cpa/fixed：cost 原值不折算（cost=7 → d2=7）", async () => {
    for (const model of ["cpa", "fixed"]) {
      const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignCfg({ cost: 7, costModel: model }));
      const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
      expect(res.status).toBe(302);
      expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(7);
    }
  });

  it("cost_auto=1 且出站 cost 别名参数命中 → 参数值优先于静态值", async () => {
    const { env, writeDataPoint } = makeEnv(
      {},
      OFFER_JSON,
      campaignCfg({ cost: 2.5, costModel: "cpc", costAuto: 1 }),
      null,
      { [SETTINGS_KEY]: runtimeJson({ main: { aliases: { cost: "cost, cpc" } } }) },
    );
    const res = await app.request(`/c/${await tokenFor()}?cpc=0.42`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(0.42);
  });

  it("Campaign tracking 与 parameters 快照驱动出站参数映射", async () => {
    const { env } = makeEnv(
      {},
      OFFER_JSON,
      campaignCfg({
        sendSeReferrer: true,
        useTitleAsKeyword: true,
        sendQueryParams: true,
        parameters: [
          { name: "aff_sub", value: "{sub_id_1}" },
          { name: "campaign_ref", value: "{referrer}" },
          { name: "title_kw", value: "{title}" },
        ],
      }),
      null,
      {
        [SETTINGS_KEY]: runtimeJson({ main: { aliases: { keyword: "keyword, utm_term", sub_id_1: "partner_sub" } } }),
      },
    );
    const res = await app.request(
      `/c/${await tokenFor()}?utm_term=summer&partner_sub=partner-1&extra=kept`,
      { headers: { referer: "https://source.example/page?x=1", "user-agent": "M" } },
      env,
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("subid")).not.toBe("attacker");
    expect(location.searchParams.get("keyword")).toBe("summer");
    expect(location.searchParams.get("se_referrer")).toBe("https://source.example/page?x=1");
    expect(location.searchParams.get("aff_sub")).toBe("partner-1");
    expect(location.searchParams.get("campaign_ref")).toBe("https://source.example/page?x=1");
    expect(location.searchParams.get("title_kw")).toBe("summer");
    expect(location.searchParams.get("extra")).toBe("kept");
    expect(location.searchParams.get("q_params")).toBeNull();
  });

  it("cost_auto=1 但参数未命中 → 回退静态 cost", async () => {
    const { env, writeDataPoint } = makeEnv(
      {},
      OFFER_JSON,
      campaignCfg({ cost: 2.5, costModel: "cpc", costAuto: 1 }),
      null,
      { [SETTINGS_KEY]: runtimeJson({ main: { aliases: { cost: "cost, cpc" } } }) },
    );
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(2.5);
  });

  it("bots.skipBotCost=1 且点击已判定为 Bot → 每击成本归零（#135 运行消费）", async () => {
    const { env, writeDataPoint } = makeEnv(
      {},
      OFFER_JSON,
      campaignCfg({ cost: 2.5, costModel: "cpc", costAuto: 0 }),
      null,
      {
        [SETTINGS_KEY]: runtimeJson({ bots: { skipBotCost: true } }),
      },
    );
    const res = await app.request(
      `/c/${await tokenFor()}?cost=99`,
      { headers: { "user-agent": "Googlebot/2.1" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(0);
  });

  it("bots.skipBotCost 未开启时 Bot 点击仍记成本（默认不改变既有口径）", async () => {
    const { env, writeDataPoint } = makeEnv(
      {},
      OFFER_JSON,
      campaignCfg({ cost: 2.5, costModel: "cpc", costAuto: 0 }),
      null,
      {
        [SETTINGS_KEY]: runtimeJson({ bots: { skipBotCost: false } }),
      },
    );
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "Googlebot/2.1" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(2.5);
  });

  it("cost_auto=0（默认）参数命中也不用 → 静态 cost", async () => {
    const { env, writeDataPoint } = makeEnv(
      {},
      OFFER_JSON,
      campaignCfg({ cost: 2.5, costModel: "cpc", costAuto: 0 }),
      null,
      {
        [SETTINGS_KEY]: runtimeJson({ main: { aliases: { cost: "cost, cpc" } } }),
      },
    );
    const res = await app.request(`/c/${await tokenFor()}?cost=99`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(2.5);
  });

  it("非法参数值（非数字/负数）不消费 → 回退静态 cost", async () => {
    for (const q of ["?cpc=abc", "?cpc=-5"]) {
      const { env, writeDataPoint } = makeEnv(
        {},
        OFFER_JSON,
        campaignCfg({ cost: 2.5, costModel: "cpc", costAuto: 1 }),
        null,
        { [SETTINGS_KEY]: runtimeJson({ main: { aliases: { cost: "cost, cpc" } } }) },
      );
      const res = await app.request(`/c/${await tokenFor()}${q}`, { headers: { "user-agent": "M" } }, env);
      expect(res.status).toBe(302);
      expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(2.5);
    }
  });

  it("旧 KV 快照无 cost 字段 → d2=0（回归不破）", async () => {
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, campaignCfg({}));
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(0);
  });

  it("campaign 配置缺失 → d2=0（fail-open 同口径）", async () => {
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[1]).toBe(0);
  });
});

describe("#135 uniqueness 群：cookiesTtl/bindVisitors 进判重调用", () => {
  const campaignCfg = (over: Record<string, unknown>): string =>
    JSON.stringify({ campaignId: "camp-1", state: "active", ...over });
  const tokenFor = async () => ct3.sign(makePayload(), SECRET);
  // 需启用 uniqueness 消费者才进入 DO 判重路径（无消费者时走纯 Cookie 零 DO 模式）。
  const uniqueFlow = JSON.stringify([
    {
      flowId: "f-u",
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: null,
      isDefault: 0,
      state: "active",
      filters: '{"uniqueness":["true"]}',
      weight: 100,
      position: 0,
    },
  ]);

  it("campaign.cookies_ttl=7776000 → isUnique 收到 ttlMs=7776000000", async () => {
    const { env, uniqueStub } = makeEnv({}, OFFER_JSON, campaignCfg({ cookiesTtl: 7776000 }), uniqueFlow);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(uniqueStub.isUnique).toHaveBeenCalledWith("0.0.0.0", "M", {
      ttlMs: 7776000 * 1000,
      bindVisitors: undefined,
      landingId: undefined,
      offerId: undefined,
    });
  });

  it("旧快照无 cookiesTtl → ttlMs undefined（DO 回退默认窗口；#347 P0 起为 24h）", async () => {
    const { env, uniqueStub } = makeEnv({}, OFFER_JSON, campaignCfg({}), uniqueFlow);
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(uniqueStub.isUnique.mock.calls[0][2]).toEqual({
      ttlMs: undefined,
      bindVisitors: undefined,
      landingId: undefined,
      offerId: undefined,
    });
  });

  it("bindVisitors=sl → 绑定键 + landingId 进调用（slo 再加 offerId）", async () => {
    const { env, uniqueStub } = makeEnv({}, OFFER_JSON, campaignCfg({ bindVisitors: "sl" }));
    await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(uniqueStub.isUnique.mock.calls[0][2]).toEqual({
      ttlMs: undefined,
      bindVisitors: "sl",
      landingId: "landing-1",
      offerId: undefined,
    });
    const { env: env2, uniqueStub: stub2 } = makeEnv({}, OFFER_JSON, campaignCfg({ bindVisitors: "slo" }));
    await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env2);
    expect(stub2.isUnique.mock.calls[0][2]).toEqual({
      ttlMs: undefined,
      bindVisitors: "slo",
      landingId: "landing-1",
      offerId: "offer-1",
    });
  });

  it("bindVisitors=s / null / 界外值 → 不进绑定键（仅 ip_ua）", async () => {
    for (const bind of ["s", null, "x"]) {
      const { env, uniqueStub } = makeEnv({}, OFFER_JSON, campaignCfg({ bindVisitors: bind }), uniqueFlow);
      await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
      expect(uniqueStub.isUnique.mock.calls[0][2]).toEqual({
        ttlMs: undefined,
        bindVisitors: undefined,
        landingId: undefined,
        offerId: undefined,
      });
    }
  });
});

// #347 stream 层数据面：单 RPC 批判定（campaign + 候选 flow 复合键）→ AE d5=streamUnique，
// 选中 flow 的首见写回走 waitUntil（不在响应热路径上，无 executionCtx 时落地为自吞 promise）。
describe("#347 stream 层：isUniqueBatch 批判定 + AE d5", () => {
  const flowJson = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    flowId: "f-t",
    campaignId: "camp-1",
    offerId: "offer-t",
    landingId: null,
    isDefault: 0,
    state: "active",
    filters: null,
    weight: 100,
    position: 0,
    ...over,
  });
  const tokenFor = async () => ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
  type StreamStub = {
    isUnique: ReturnType<typeof vi.fn>;
    isUniqueBatch: ReturnType<typeof vi.fn>;
    markFlowSeen: ReturnType<typeof vi.fn>;
  };
  const makeStreamEnv = (perFlow: Record<string, boolean>, flowOver: Record<string, unknown> = {}) => {
    const flows = JSON.stringify([flowJson(flowOver)]);
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON, null, flows, { "offer:offer-t": OFFER_JSON });
    const withBatch = uniqueStub as unknown as StreamStub;
    withBatch.isUniqueBatch = vi.fn().mockResolvedValue({ isUnique: true, dupe: "ip_ua", perFlow });
    withBatch.markFlowSeen = vi.fn().mockResolvedValue(undefined);
    return { env, writeDataPoint, uniqueStub: withBatch };
  };

  it("批判定替换单判 isUnique：收到候选 flows，选中 flow 判新 → d5=1 且写回 markFlowSeen", async () => {
    // flow 消费 uniqueness（IS 只看新访客）→ 属“需判重”场景，B1 不异步化，批判定 await 后回落 d5/写回。
    const { env, writeDataPoint, uniqueStub } = makeStreamEnv({ "f-t": true }, { filters: '{"uniqueness":["true"]}' });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);
    expect(uniqueStub.isUniqueBatch.mock.calls[0][2]).toMatchObject({ flows: ["f-t"] });
    expect(uniqueStub.isUnique).not.toHaveBeenCalled();
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].doubles[4]).toBe(1); // d5 streamUnique
    expect(uniqueStub.markFlowSeen).toHaveBeenCalledWith("f-t", "0.0.0.0", "M", { ttlMs: undefined });
  });

  it("选中 flow 判 repeat → d5=0 且不写回（固定窗口首见不重置）", async () => {
    const { env, writeDataPoint, uniqueStub } = makeStreamEnv({ "f-t": false });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(writeDataPoint.mock.calls[0][0].doubles[4]).toBe(0);
    expect(uniqueStub.markFlowSeen).not.toHaveBeenCalled();
  });

  it("旧 stub 只有 isUnique（回滚/既有测试替身）→ 回退单判，d5=0 不崩", async () => {
    const flows = JSON.stringify([flowJson({ filters: '{"uniqueness":["true"]}' })]);
    const { env, writeDataPoint, uniqueStub } = makeEnv({}, OFFER_JSON, null, flows, { "offer:offer-t": OFFER_JSON });
    const res = await app.request(`/c/${await tokenFor()}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(uniqueStub.isUnique).toHaveBeenCalledTimes(1);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0].doubles[4]).toBe(0);
  });
});

describe("#138 过滤器 per-row IS NOT（__negate）+ Limit clicks + offer_selection 快照", () => {
  // 直测求值器纯函数（matchesNormalizedFlow）；请求级接线（预取门控/计数/回退）由末两条用例覆盖。
  const evalFlow = (
    flow: FlowConfig,
    d: { country: string; device: string; subId: string; keyword: string },
    sourceId: string,
    unique = true,
    clicks24h: Map<string, number> | null = null,
  ) => {
    const input = normalizeClickInput({
      url: new URL("https://input.example/"),
      cf: { country: d.country },
      sourceFallback: sourceId,
    });
    const avail = (value: string) => ({ state: "available" as const, value });
    const values = {
      ...input.values,
      device: avail(d.device),
      subid: avail(d.subId),
      keyword: avail(d.keyword),
    };
    const counts = clicks24h
      ? new Map([...clicks24h].map(([id, value]) => [id, { per_hour: 0, rolling_24h: value, all_time: value }]))
      : null;
    return matchesNormalizedFlow(flow, { ...input, values }, unique, counts);
  };
  const baseFlow = {
    flowId: "f-1",
    campaignId: "camp-1",
    offerId: "offer-1",
    landingId: null,
    isDefault: 0 as const,
    state: "active",
    filters: null,
    weight: 100,
    position: 0,
  };
  const dims = { country: "US", device: "desktop", subId: "", keyword: "" };

  it("__negate：country IS NOT US → US 不匹配、DE 匹配", () => {
    const f = { ...baseFlow, filters: '{"__negate":["country"],"country":["US"]}' };
    expect(evalFlow(f, dims, "", true)).toBe(false);
    expect(evalFlow(f, { ...dims, country: "DE" }, "", true)).toBe(true);
  });

  it("__negate 与正向条 AND 组合：IS US + IS NOT keyword vpn", () => {
    const f = { ...baseFlow, filters: '{"__negate":["keyword"],"country":["US"],"keyword":["vpn"]}' };
    expect(evalFlow(f, { ...dims, keyword: "vpn-offer" }, "", true)).toBe(false);
    expect(evalFlow(f, { ...dims, keyword: "shoes" }, "", true)).toBe(true);
    expect(evalFlow(f, { ...dims, country: "DE", keyword: "shoes" }, "", true)).toBe(false);
  });

  it("存量 uniqueness hack 回归：values ['false'] 仍表 IS NOT（老访客才命中）", () => {
    const f = { ...baseFlow, filters: '{"uniqueness":["false"]}' };
    expect(evalFlow(f, dims, "", false)).toBe(true);
    expect(evalFlow(f, dims, "", true)).toBe(false);
  });

  it("limit_clicks：未达上限命中，达上限或计数不可用不命中（#190）", () => {
    const f = { ...baseFlow, filters: '{"limit_clicks":["100"]}' };
    expect(evalFlow(f, dims, "", true, new Map([["f-1", 99]]))).toBe(true);
    expect(evalFlow(f, dims, "", true, new Map([["f-1", 100]]))).toBe(false);
    expect(evalFlow(f, dims, "", true, new Map([["f-1", 150]]))).toBe(false);
    // 不可用计数不能伪装成 0 或被 IS NOT 反转为匹配。
    expect(evalFlow(f, dims, "", true, null)).toBe(false);
    expect(evalFlow(f, dims, "", true)).toBe(false);
  });

  it("limit_clicks 非法阈值拒绝该 Flow（#190）", () => {
    const f = { ...baseFlow, filters: '{"limit_clicks":["0"]}' };
    expect(evalFlow(f, dims, "", true, new Map([["f-1", 999]]))).toBe(false);
  });

  it("toFlowConfig：offer_selection 缺省/界外收敛 before_click；after_click 透传", () => {
    expect(toFlowConfig({ id: 1 }).offerSelection).toBe("before_click");
    expect(toFlowConfig({ id: 1, offer_selection: "after_click" }).offerSelection).toBe("after_click");
    expect(toFlowConfig({ id: 1, offer_selection: "junk" }).offerSelection).toBe("before_click");
  });

  it("#190 请求级：计数服务不可用时降级放行限额 Flow（由 DO reserveFlowClick 兜底硬容量）", async () => {
    const flows = JSON.stringify([
      {
        flowId: "f-lc",
        campaignId: "camp-1",
        offerId: "offer-t",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: '{"__mode":"AND","limit_clicks":["1000"]}',
        weight: 100,
        position: 0,
      },
    ]);
    const reserveFlowClick = vi.fn().mockResolvedValue({ admitted: true, reservationId: "res-1" });
    const { env, writeDataPoint } = makeEnv({}, OFFER_JSON, null, flows, { "offer:offer-t": OFFER_JSON });
    (env.UNIQUE_DO as { get: ReturnType<typeof vi.fn> }).get.mockReturnValue({
      isUnique: vi.fn().mockResolvedValue({ isUnique: true, dupe: "ip_ua" }),
      reserveFlowClick,
    });
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(reserveFlowClick).toHaveBeenCalledOnce();
    expect(writeDataPoint.mock.calls[0]?.[0]?.blobs?.[2]).toBe("f-lc");
  });

  it("#138 请求级：AE 当日计数达上限 → flow 失配回退 token offer，AE 不记该 flow", async () => {
    const flows = JSON.stringify([
      {
        flowId: "f-cap",
        campaignId: "camp-1",
        offerId: "offer-1",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: '{"__mode":"AND","limit_clicks":["5"]}',
        weight: 100,
        position: 0,
      },
    ]);
    const analyticsSql = {
      query: vi.fn().mockResolvedValue({ data: [{ flowId: "f-cap", per_hour: 1, rolling_24h: 10, all_time: 20 }] }),
    };
    const statsCache = {
      get: vi.fn().mockResolvedValue(null),
      put: vi.fn().mockResolvedValue(undefined),
    };
    const { env, writeDataPoint } = makeEnv(
      { ANALYTICS_SQL: analyticsSql, ...withEdgeCache(statsCache) },
      OFFER_JSON,
      null,
      flows,
    );
    const token = await ct3.sign(makePayload({ flowId: "", landingId: "" }), SECRET);
    const res = await app.request(`/c/${token}`, { headers: { "user-agent": "M" } }, env);
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // 门控触发：先查 5s 缓存，未命中再按 campaign 维度聚合（blob3=flowId 契约、24h 窗口）并回填缓存。
    expect(statsCache.get).toHaveBeenCalledTimes(1);
    expect(analyticsSql.query).toHaveBeenCalledTimes(1);
    expect(statsCache.put).toHaveBeenCalledTimes(1);
    expect(analyticsSql.query.mock.calls[0][0].params).toMatchObject({ campaign: "camp-1" });
    // 计数 10 ≥ 上限 5 → 唯一 flow 失配 → 回退 token offer（offer-1）→ b3 不记 flow。
    const dp = writeDataPoint.mock.calls[0][0];
    expect(dp.blobs[1]).toBe("offer-1");
    expect(dp.blobs[2]).toBe("");
  });
});

it("projects normalized Sub IDs independently and stores actual request headers", async () => {
  const token = await ct3.sign(makePayload(), SECRET);
  const { env, writeDataPoint } = makeEnv({}, OFFER_JSON);
  const response = await app.request(
    `/c/${token}?sub_id_1=one&sub_id_2=two&sub_id_5=five&sub_id_10=ten&se=claimed`,
    {
      headers: {
        "user-agent": "Mozilla/5.0",
        "cf-connecting-ip": "2001:db8::1234",
        "x-requested-with": "XMLHttpRequest",
      },
    },
    env,
  );
  expect(response.status).toBe(302);
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.blobs.slice(13, 18)).toEqual(["one", "two", "", "", "five"]);
  expect(JSON.parse(point.blobs[18])).toMatchObject({ ip: "2001:db8::1234", xRequestedWith: "XMLHttpRequest" });
  expect(JSON.parse(point.blobs[19])).toMatchObject({
    subIds: [null, null, null, null, null, "", "", "", "", "ten"],
    searchEngine: "claimed",
    searchEngineSource: "client_asserted",
  });
});

describe("#379 live-config 边缘缓存（点击热路径）", () => {
  it("命中 KV 配置缓存时路由读取零 D1（direct flow 直接 302）", async () => {
    const token = await ct3.sign(makePayload({ flowId: "", offerId: "", landingId: "" }), SECRET);

    // 预热 livecfg 缓存：direct flow + privacy 关闭 → 整条热路径不读 D1 offer/LP/容量。
    const cachedConfig = {
      campaign: { id: 1, default_offer_id: "", default_source_id: "src-1" },
      campaignConfig: {
        campaignId: "camp-1",
        state: "active",
        defaultSourceId: "src-1",
        flowRotation: "weighted",
      },
      flows: [
        {
          flowId: "flow-1",
          campaignId: "camp-1",
          state: "active",
          isDefault: 1,
          weight: 1,
          position: 0,
          landingId: null,
          offerId: "",
          filters: null,
          landingOfferMode: "paired",
          flowVersionId: null,
          directUrl: "https://direct.example/go",
          actionType: null,
          actionPayload: "",
          collectClicks: true,
        },
      ],
      runtimeSettings: {
        main: { trackingCookies: false, aliases: {} },
        bots: {},
        privacy: { allowCollectingData: false, privacySnapshotConfirmed: true },
      },
      sourceAliases: {},
    };
    const VERSION = "ver-camp-a";
    const split = splitLiveConfigV3(VERSION, cachedConfig as never);
    const kvStore = new Map<string, string>([
      [liveConfigVersionKey, VERSION],
      [globalRulesCacheKey(VERSION), JSON.stringify(split.globalBlock)],
      [liveConfigCacheKey(VERSION, "camp-1"), JSON.stringify(split.campaignBlock)],
    ]);
    const cache = {
      get: vi.fn(async (k: string) => kvStore.get(k) ?? null),
      put: vi.fn(async (k: string, v: string) => {
        kvStore.set(k, v);
      }),
      delete: vi.fn(async (k: string) => {
        kvStore.delete(k);
      }),
    };

    // 空库 + 缓存命中 → 断言 D1（prepare/batch）全程未被调用。
    const raw = await createTestD1();
    const DB = { ...raw, prepare: vi.fn(raw.prepare.bind(raw)), batch: vi.fn(raw.batch.bind(raw)) };

    const env: Record<string, unknown> = {
      ENVIRONMENT: "test",
      CLICK_TOKEN_SECRET: SECRET,
      CLICK_TOKEN_SECRET_PREVIOUS: PREV,
      POSTBACK_KEY: "postback-test",
      CLICK_AE: { writeDataPoint: vi.fn() } as unknown as AnalyticsEngineDataset,
      DOMAIN_CONFIG_CACHE: cache as unknown as KVNamespace,
      LANDING_PAGE_CACHE: { get: vi.fn() } as unknown as KVNamespace,
      DB,
    };
    const res = await app.request(`/c/${token}`, undefined, env);
    expect(res.status).toBe(302);
    // direct 分支会携带 subid/token 等出站参数，只断言目标 URL 前缀。
    expect(res.headers.get("location")).toMatch(/^https:\/\/direct\.example\/go(\?|$)/);
    expect(DB.prepare).not.toHaveBeenCalled();
    expect(DB.batch).not.toHaveBeenCalled();
  });

  it("#1033 edge 档零 I/O 契约：暖路径不触及 DB.prepare / KV.get / DO.idFromName 且 302 正常", async () => {
    const { app } = await import("../app");
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const {
      resetLiveConfigCacheMemos,
      liveConfigVersionKey,
      liveConfigCacheKey,
      globalRulesCacheKey,
      splitLiveConfigV3,
    } = await import("../lib/live-config-cache");
    resetLiveConfigCacheMemos();
    const token = await ct3.sign(
      makePayload({ campaignId: "camp-edge", flowId: "", offerId: "", landingId: "" }),
      SECRET,
    );
    const cachedConfig = {
      campaign: {
        id: "camp-edge",
        state: "active",
        cost: 0,
        cost_model: "cpc",
        cost_auto: 1,
        default_source_id: null,
        state_policy: "edge",
      },
      campaignConfig: {
        campaignId: "camp-edge",
        state: "active",
        defaultSourceId: "",
        listMode: "blacklist",
        blacklist: [],
        whitelist: [],
        blockRedirect: "",
        statePolicy: "edge",
      },
      flows: [
        {
          flowId: "flow-edge",
          campaignId: "camp-edge",
          name: "Edge Direct",
          offerId: "",
          landingId: "",
          isDefault: 1,
          state: "active",
          filters: null,
          weight: 100,
          position: 0,
          collectClicks: 1,
          schemaType: "direct",
          actionType: null,
          actionPayload: null,
          directUrl: "https://edge-target.example/go",
        },
      ],
      runtimeSettings: {
        main: { attributionWindowMinutes: 10080, trackingCookies: false, aliases: {} },
        bots: {},
        privacy: { allowCollectingData: true, privacySnapshotConfirmed: true },
      },
      sourceAliases: {},
    };
    const VERSION = "ver-edge-1";
    const splitEdge = splitLiveConfigV3(VERSION, cachedConfig as never);
    const kvStore = new Map<string, string>([
      [liveConfigVersionKey, VERSION],
      [globalRulesCacheKey(VERSION), JSON.stringify(splitEdge.globalBlock)],
      [liveConfigCacheKey(VERSION, "camp-edge"), JSON.stringify(splitEdge.campaignBlock)],
    ]);
    const kvGet = vi.fn(async (k: string) => kvStore.get(k) ?? null);
    const cache = {
      get: kvGet,
      put: vi.fn(async (k: string, v: string) => {
        kvStore.set(k, v);
      }),
      delete: vi.fn(async (k: string) => {
        kvStore.delete(k);
      }),
    };
    const raw = await createTestD1();
    const DB = { ...raw, prepare: vi.fn(raw.prepare.bind(raw)), batch: vi.fn(raw.batch.bind(raw)) };
    const uniqueIdFromName = vi.fn(() => {
      throw new Error("UNIQUE_DO.idFromName must not be called in edge tier");
    });
    const ctxIdFromName = vi.fn(() => {
      throw new Error("CLICK_CONTEXT_DO.idFromName must not be called in edge tier");
    });
    const globalIdFromName = vi.fn(() => {
      throw new Error("GLOBAL_UNIQUE_DO.idFromName must not be called in edge tier");
    });
    const writeDataPoint = vi.fn();
    const env: Record<string, unknown> = {
      ENVIRONMENT: "test",
      CLICK_TOKEN_SECRET: SECRET,
      CLICK_TOKEN_SECRET_PREVIOUS: PREV,
      POSTBACK_KEY: "postback-test",
      CLICK_AE: { writeDataPoint } as unknown as AnalyticsEngineDataset,
      DOMAIN_CONFIG_CACHE: cache as unknown as KVNamespace,
      LANDING_PAGE_CACHE: { get: vi.fn() } as unknown as KVNamespace,
      UNIQUE_DO: { idFromName: uniqueIdFromName, get: vi.fn() },
      CLICK_CONTEXT_DO: { idFromName: ctxIdFromName, get: vi.fn() },
      GLOBAL_UNIQUE_DO: { idFromName: globalIdFromName, get: vi.fn() },
      DB,
    };
    // 1) 首击填充 isolate memo（冷隔离）
    const warmUp = await app.request(`/c/${token}`, undefined, env);
    expect(warmUp.status).toBe(302);
    expect(uniqueIdFromName).not.toHaveBeenCalled();
    expect(ctxIdFromName).not.toHaveBeenCalled();
    expect(globalIdFromName).not.toHaveBeenCalled();

    // 2) 暖路径第二击：断言 DB.prepare / KV.get / DO.idFromName 全部 0 次调用
    DB.prepare.mockClear();
    DB.batch.mockClear();
    kvGet.mockClear();
    const warmHit = await app.request(`/c/${token}`, undefined, env);
    expect(warmHit.status).toBe(302);
    expect(warmHit.headers.get("location")).toMatch(/^https:\/\/edge-target\.example\/go(\?|$)/);
    expect(DB.prepare).not.toHaveBeenCalled();
    expect(DB.batch).not.toHaveBeenCalled();
    expect(kvGet).not.toHaveBeenCalled();
    expect(uniqueIdFromName).not.toHaveBeenCalled();
    expect(ctxIdFromName).not.toHaveBeenCalled();
    expect(globalIdFromName).not.toHaveBeenCalled();
    expect(writeDataPoint).toHaveBeenCalled();
  });
});

describe("#1198 P1-ak consentMode & GPC/DNT gating on /c/", () => {
  const SETTINGS_KEY = "settings:runtime:v1:test";
  const runtimeJson = (over: Record<string, unknown>): string => JSON.stringify({ version: 1, ...over });
  it("consentMode=enforce with Sec-GPC: 1 or tc_consent=denied writes 0 AE and 0 Set-Cookie while still 302 redirecting", async () => {
    const token = await ct3.sign(makePayload(), SECRET);

    const makePrivacyEnv = (privacy: Record<string, unknown>) =>
      makeEnv({}, OFFER_JSON, null, null, {
        [SETTINGS_KEY]: runtimeJson({ privacy }),
      });

    // 1) enforce + honorGpc=true + Sec-GPC: 1 -> 302, 0 AE, 0 Set-Cookie
    const gpcHandles = makePrivacyEnv({ allowCollectingData: true, consentMode: "enforce", honorGpc: true });
    const gpcRes = await app.request(
      `/c/${token}`,
      { headers: { "sec-gpc": "1", "user-agent": "Mozilla/5.0" } },
      gpcHandles.env,
    );
    expect(gpcRes.status).toBe(302);
    expect(gpcRes.headers.get("location")).toMatch(/^https:\/\/offer\.example\/landing/);
    expect(gpcHandles.writeDataPoint).not.toHaveBeenCalled();
    expect(gpcRes.headers.get("set-cookie")).toBeNull();

    // 2) enforce + honorGpc=true + DNT: 1 -> 302, 0 AE, 0 Set-Cookie
    const dntHandles = makePrivacyEnv({ allowCollectingData: true, consentMode: "enforce", honorGpc: true });
    const dntRes = await app.request(
      `/c/${token}`,
      { headers: { dnt: "1", "user-agent": "Mozilla/5.0" } },
      dntHandles.env,
    );
    expect(dntRes.status).toBe(302);
    expect(dntHandles.writeDataPoint).not.toHaveBeenCalled();
    expect(dntRes.headers.get("set-cookie")).toBeNull();

    // 3) enforce + tc_consent=denied cookie -> 302, 0 AE, 0 Set-Cookie
    const deniedHandles = makePrivacyEnv({ allowCollectingData: true, consentMode: "enforce", honorGpc: false });
    const deniedRes = await app.request(
      `/c/${token}`,
      { headers: { cookie: "foo=bar; tc_consent=denied", "user-agent": "Mozilla/5.0" } },
      deniedHandles.env,
    );
    expect(deniedRes.status).toBe(302);
    expect(deniedHandles.writeDataPoint).not.toHaveBeenCalled();
    expect(deniedRes.headers.get("set-cookie")).toBeNull();

    // 4) off mode (backward-compatible default) with Sec-GPC: 1 and tc_consent=denied -> still collects AE & Set-Cookie
    const offHandles = makePrivacyEnv({ allowCollectingData: true, consentMode: "off", honorGpc: true });
    const offRes = await app.request(
      `/c/${token}`,
      { headers: { "sec-gpc": "1", cookie: "tc_consent=denied", "user-agent": "Mozilla/5.0" } },
      offHandles.env,
    );
    expect(offRes.status).toBe(302);
    expect(offHandles.writeDataPoint).toHaveBeenCalled();
    expect(offRes.headers.get("set-cookie")).not.toBeNull();
  });
});
