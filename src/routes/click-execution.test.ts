import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ct3TokenPayload, Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { executeClick, type ClickDecisionInfo, type ClickExecutionOptions } from "./click";
import { batchInsertAdminLogs } from "../lib/admin-logs";

vi.mock("../lib/admin-logs", () => ({
  batchInsertAdminLogs: vi.fn().mockResolvedValue(1),
}));

const secret = "click-execution-test-secret-0123456789";
const payload: Ct3TokenPayload = {
  campaignId: "1",
  offerId: "2",
  flowId: "",
  landingId: "",
  clickId: "entry-placeholder",
  issuedAt: new Date().toISOString(),
  variant: "",
};
function setup(
  flow: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
  input: Partial<NonNullable<ClickExecutionOptions["input"]>> = {},
  campaign: Record<string, unknown> = {},
  api = false,
) {
  const observe = vi.fn<(info: ClickDecisionInfo) => void>();
  const writeDataPoint = vi.fn();
  const isUnique = vi.fn().mockResolvedValue({ isUnique: true });
  const values = new Map([
    ["offer:2", JSON.stringify({ offerId: "2", url: "https://offer.example/", status: "active" })],
    [
      "campaign:1",
      JSON.stringify({ campaignId: "1", state: "active", sendQueryParams: true, cookiesTtl: 3600, ...campaign }),
    ],
    [
      "flows:1",
      JSON.stringify([
        {
          flowId: "3",
          campaignId: "1",
          state: "active",
          weight: 100,
          position: 0,
          isDefault: 0,
          offerId: "2",
          ...flow,
        },
      ]),
    ],
    ["settings:runtime:v1:test", JSON.stringify({ version: 1, ...settings })],
  ]);
  const env = {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: secret,
    CLICK_TOKEN_SECRET_PREVIOUS: "",
    DB: null,
    DOMAIN_CONFIG_CACHE: { get: async (key: string) => values.get(key) ?? null },
    CLICK_AE: { writeDataPoint },
    UNIQUE_DO: { idFromName: () => "1", get: () => ({ isUnique }) },
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.get("/execute", (c) =>
    executeClick(c, payload, {
      input: {
        url: new URL("https://tracker.example/execute?keyword=clean"),
        headers: new Headers({ "user-agent": "Mozilla/5.0", "cf-connecting-ip": "203.0.113.8" }),
        ...input,
      },
      onDecision: observe,
      ...(api ? { api: true } : {}),
    }),
  );
  return {
    env,
    observe,
    writeDataPoint,
    isUnique,
    values,
    run: () => app.request("https://tracker.example/execute?token=private-secret&info=1", {}, env),
  };
}

describe("shared click execution", () => {
  it("captures original edge and client fields, complete IPv6 and ten Sub slots once before redirect", async () => {
    const query = new URLSearchParams(Array.from({ length: 10 }, (_, i) => [`sub_id_${i + 1}`, `value-${i + 1}`]));
    const cf = {
      asn: 64512,
      asOrganization: "Example network",
      country: "US",
      city: "City",
      colo: "SJC",
      tlsVersion: "TLSv1.3",
      futureField: { preserved: true },
    };
    const f = setup(
      {},
      { privacy: { allowCollectingData: true } },
      {
        url: new URL(`https://tracker.example/execute?${query}`),
        headers: new Headers({
          "cf-connecting-ip": "2001:db8:1234:5678::1234",
          "user-agent": "Mozilla/5.0",
          "x-requested-with": "sample.app",
          authorization: "never-store-me",
          cookie: "private-cookie",
        }),
        cf,
      },
    );
    const putContext = vi.fn().mockResolvedValue({ status: "captured" });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: (name: string) => name,
      get: () => ({ putContext }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    expect((await f.run()).status).toBe(302);
    expect(putContext).toHaveBeenCalledOnce();
    const captured = putContext.mock.calls[0][0];
    expect(captured).toMatchObject({
      campaignIds: ["1"],
      network: { ip: "2001:db8:1234:5678::1234", asn: "64512", xRequestedWith: "sample.app", rawCfStored: true },
      dimensions: { isBot: false },
      rawCf: cf,
    });
    expect(captured.subIds).toEqual(Array.from({ length: 10 }, (_, i) => `value-${i + 1}`));
    expect(JSON.stringify(captured)).not.toContain("never-store-me");
    expect(JSON.stringify(captured)).not.toContain("private-cookie");
    expect(captured.clickId).toBe(f.observe.mock.calls[0][0].clickId);
    expect(f.env.DB).toBeNull();
    expect(JSON.parse(f.writeDataPoint.mock.calls[0][0].blobs[19]).clickContextStatus).toBe("captured");
  });

  it("#304 shadow: writes bot_reason[]+bot_score to AE b19 and ClickContextShard without changing isBot", async () => {
    const f = setup(
      {},
      { privacy: { allowCollectingData: true } },
      {
        headers: new Headers({
          "cf-connecting-ip": "198.51.100.7",
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "accept-language": "",
        }),
        cf: { verifiedBotCategory: "Likely automated", asn: 16509, tlsVersion: "TLSv1" },
      },
    );
    const putContext = vi.fn().mockResolvedValue({ status: "captured" });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: () => "id",
      get: () => ({ putContext }),
    } as unknown as Env["CLICK_CONTEXT_DO"];

    expect((await f.run()).status).toBe(302);

    // AE b19 = requestContext（index 18）带上影子证据
    const aeRequestContext = JSON.parse(f.writeDataPoint.mock.calls[0][0].blobs[18]);
    expect(aeRequestContext.bot_reason).toEqual(["verified_bot"]);
    expect(aeRequestContext.bot_score).toBe(100);

    // ClickContextShard network 同样带上数组（values() 白名单）
    const captured = putContext.mock.calls[0][0];
    expect(captured.network.bot_reason).toEqual(["verified_bot"]);
    expect(captured.network.bot_score).toBe(100);

    // isBot 布尔绝不变：verified_bot 证据不影响 isBot（阶段2 之前不拦截）
    expect(f.observe.mock.calls[0][0].isBot).toBe(false);
    expect(captured.dimensions.isBot).toBe(false);
    // 且 AE b10 isBot 仍为 "0"
    expect(f.writeDataPoint.mock.calls[0][0].blobs[9]).toBe("0");
  });

  it("#304 shadow: datacenter/blacklist evidence is observed but never flips isBot", async () => {
    const f = setup(
      {},
      {
        privacy: { allowCollectingData: true },
        bots: {
          enableIpList: true,
          extraIpList: "198.51.100.0/24",
          enableDatacenterAsnList: true,
        },
      },
      {
        headers: new Headers({
          "cf-connecting-ip": "198.51.100.7",
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "accept-language": "en-US,en;q=0.9",
        }),
        cf: { asn: 16509, tlsVersion: "TLSv1.3" },
      },
    );
    const putContext = vi.fn().mockResolvedValue({ status: "captured" });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: () => "id",
      get: () => ({ putContext }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    expect((await f.run()).status).toBe(302);

    const aeRequestContext = JSON.parse(f.writeDataPoint.mock.calls[0][0].blobs[18]);
    // list:ip + datacenter_asn 命中（isConfiguredBot 会把 isBot 置 true）
    expect(aeRequestContext.bot_reason).toContain("list:ip");
    expect(aeRequestContext.bot_reason).toContain("datacenter_asn:16509");
    // isBot 布尔仍由 isConfiguredBot 决定（此处为 true），证据不二次改动
    expect(f.observe.mock.calls[0][0].isBot).toBe(true);
    expect(f.writeDataPoint.mock.calls[0][0].blobs[9]).toBe("1");
  });

  it("#304 Task 5 shadow: writes verdict/class/tls_stack into AE b19 without touching isBot/device/cost", async () => {
    const f = setup(
      {},
      { privacy: { allowCollectingData: true } },
      {
        headers: new Headers({
          "cf-connecting-ip": "203.0.113.8",
          "user-agent": "node",
        }),
        cf: { tlsVersion: "TLSv1.3", httpProtocol: "HTTP/2", tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=" },
      },
    );
    expect((await f.run()).status).toBe(302);

    const aeRequestContext = JSON.parse(f.writeDataPoint.mock.calls[0][0].blobs[18]);
    expect(aeRequestContext.bot_verdict).toBe("confirmed");
    expect(aeRequestContext.bot_class).toBe("script_client");
    expect(aeRequestContext.tls_stack).toBe("node");

    // b10 isBot、b7 device、d2 cost 均不受 shadow verdict 影响。
    expect(f.writeDataPoint.mock.calls[0][0].blobs[9]).toBe("0");
    expect(f.writeDataPoint.mock.calls[0][0].blobs[6]).toBe("desktop");
    expect(f.writeDataPoint.mock.calls[0][0].doubles[1]).toBe(0);
  });

  it.each([
    [{}, { privacy: { allowCollectingData: false } }],
    [{ collectClicks: false }, { privacy: { allowCollectingData: true } }],
    [{}, {}],
  ])("does not save new context under collection suppression or unconfirmed privacy", async (flow, settings) => {
    const f = setup(flow, settings);
    const get = vi.fn();
    f.env.CLICK_CONTEXT_DO = { idFromName: () => "id", get } as unknown as Env["CLICK_CONTEXT_DO"];
    expect((await f.run()).status).toBe(302);
    expect(get).not.toHaveBeenCalled();
  });

  it("keeps the redirect and explicitly records an unavailable durable capture", async () => {
    const f = setup({}, { privacy: { allowCollectingData: true } });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: () => "id",
      get: () => ({
        putContext: async () => {
          throw new Error("storage unavailable");
        },
      }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    expect((await f.run()).status).toBe(302);
    expect(JSON.parse(f.writeDataPoint.mock.calls[0][0].blobs[19]).clickContextStatus).toBe("unavailable");
  });

  it("returns the actual decision with one new click and one analytics write", async () => {
    const f = setup();
    const response = await f.run();
    expect(response.status).toBe(302);
    expect(f.observe).toHaveBeenCalledTimes(1);
    expect(f.isUnique).toHaveBeenCalledTimes(1);
    expect(f.writeDataPoint).toHaveBeenCalledTimes(1);
    const info = f.observe.mock.calls[0][0];
    expect(info).toMatchObject({
      campaignId: "1",
      flowId: "3",
      landingId: "",
      offerId: "2",
      unique: true,
      isBot: false,
      cookiesTtlSeconds: 3600,
    });
    expect(info.clickId).not.toBe(payload.clickId);
    const target = new URL(response.headers.get("location")!);
    expect(target.searchParams.get("keyword")).toBe("clean");
    expect(target.searchParams.has("token")).toBe(false);
    expect(target.searchParams.has("info")).toBe(false);
    expect(f.writeDataPoint.mock.calls[0][0].blobs[0]).toBe(info.clickId);
    expect(await createCt3().verify(info.token!, secret, "")).toMatchObject({
      clickId: info.clickId,
      offerId: "2",
      flowId: "3",
    });
  });

  it.each([
    ["show_text", 200, "Hello", 1],
    ["show_html", 200, "<h1>Hello</h1>", 1],
    ["do_nothing", 200, "", 0],
    ["show_404", 404, "", 0],
  ])("preserves %s response and attribution without a second click", async (actionType, status, body, writes) => {
    const f = setup({ actionType, actionPayload: body, offerId: null });
    const response = await f.run();
    expect(response.status).toBe(status);
    if (status === 200) expect(await response.text()).toBe(body);
    expect(f.observe).toHaveBeenCalledTimes(1);
    expect(f.observe.mock.calls[0][0]).toMatchObject({ campaignId: "1", flowId: "3", offerId: "", landingId: "" });
    expect(f.writeDataPoint).toHaveBeenCalledTimes(writes as number);
  });

  it("reports unavailable uniqueness under privacy suppression and respects click collection", async () => {
    const privacy = setup({}, { privacy: { allowCollectingData: false } });
    expect((await privacy.run()).status).toBe(302);
    expect(privacy.isUnique).not.toHaveBeenCalled();
    expect(privacy.writeDataPoint).not.toHaveBeenCalled();
    expect(privacy.observe.mock.calls[0][0].unique).toBeNull();
    const disabled = setup({ collectClicks: false });
    expect((await disabled.run()).status).toBe(302);
    expect(disabled.writeDataPoint).not.toHaveBeenCalled();
  });

  it("#347 Phase 2: global 层判定进 decision 与 AE d6（真值）", async () => {
    const f = setup();
    const globalIsUnique = vi.fn().mockResolvedValue({ isUnique: true });
    f.env.GLOBAL_UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique: globalIsUnique }),
    } as unknown as Env["GLOBAL_UNIQUE_DO"];
    expect((await f.run()).status).toBe(302);
    expect(globalIsUnique).toHaveBeenCalledTimes(1);
    expect(f.observe.mock.calls[0][0].globalUnique).toBe(true);
    expect(f.observe.mock.calls[0][0].unique).toBe(true); // 真实判定，不复用 campaign 值冒充
    expect(f.writeDataPoint.mock.calls[0][0].doubles[5]).toBe(1); // d6 globalUnique
  });

  it("#347 Phase 2: global DO 抛错 → globalUnique=null（不可用）、AE d6=0，不冒充不唯一", async () => {
    const f = setup();
    f.env.GLOBAL_UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({
        isUnique: async () => {
          throw new Error("global shard down");
        },
      }),
    } as unknown as Env["GLOBAL_UNIQUE_DO"];
    expect((await f.run()).status).toBe(302); // 降级不破坏点击
    expect(f.observe.mock.calls[0][0].globalUnique).toBeNull();
    expect(f.observe.mock.calls[0][0].unique).toBe(true); // campaign 仍 true，层间不复用
    expect(f.writeDataPoint.mock.calls[0][0].doubles[5]).toBe(0);
  });

  it("#347 Phase 2: global binding 缺失 → globalUnique=null（不可用）", async () => {
    const f = setup(); // 无 GLOBAL_UNIQUE_DO
    expect((await f.run()).status).toBe(302);
    expect(f.observe.mock.calls[0][0].globalUnique).toBeNull();
    expect(f.observe.mock.calls[0][0].streamUnique).toBeNull(); // isUnique-only stub → stream 未批判定 → null
    expect(f.writeDataPoint.mock.calls[0][0].doubles[5]).toBe(0);
  });

  it("#347 stream 层: 选中 entry flow 且批处理判定 → decision.streamUnique 取真实判定", async () => {
    const f = setup();
    f.env.UNIQUE_DO = {
      idFromName: () => "1",
      get: () => ({
        isUniqueBatch: async () => ({ isUnique: true, dupe: "ip_ua", perFlow: { "3": true } }),
        markFlowSeen: async () => undefined,
      }),
    } as unknown as Env["UNIQUE_DO"];
    const globalIsUnique = vi.fn().mockResolvedValue({ isUnique: false });
    f.env.GLOBAL_UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique: globalIsUnique }),
    } as unknown as Env["GLOBAL_UNIQUE_DO"];
    expect((await f.run()).status).toBe(302);
    expect(f.observe.mock.calls[0][0].streamUnique).toBe(true); // 选中 flow "3" 判新
    expect(f.observe.mock.calls[0][0].globalUnique).toBe(false); // global repeat 是真实 false
    expect(f.writeDataPoint.mock.calls[0][0].doubles[4]).toBe(1); // d5 streamUnique
    expect(f.writeDataPoint.mock.calls[0][0].doubles[5]).toBe(0); // d6 globalUnique
  });
});

describe("campaign bot policy enforcement (Task 9)", () => {
  beforeEach(() => {
    vi.mocked(batchInsertAdminLogs).mockClear();
  });

  it("bot_policy=block + Node/script fingerprint → 403, zero AE write, one bot audit log", async () => {
    const f = setup(
      {},
      {},
      {
        headers: new Headers({
          "cf-connecting-ip": "198.51.100.7",
          "user-agent": "python-requests/2.31.0",
        }),
      },
      { botPolicy: "block", botMinVerdict: "confirmed" },
    );
    const response = await f.run();
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(f.writeDataPoint).not.toHaveBeenCalled();

    const log = vi.mocked(batchInsertAdminLogs);
    expect(log).toHaveBeenCalledTimes(1);
    const entries = log.mock.calls[0][1];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      category: "bot",
      entityType: "campaign_id",
      entityId: "1",
      action: "block",
      status: 403,
    });
    const meta = JSON.parse(entries[0].metadata as string);
    expect(meta).toMatchObject({ verdict: "confirmed", ruleVersion: "botpol:v1" });
    expect(typeof meta.class).toBe("string");
    expect(Array.isArray(meta.evidence)).toBe(true);
    // metadata 只写可解释证据，绝不漏 IP/UA 原文。
    expect(JSON.stringify(meta)).not.toContain("198.51.100.7");
    expect(JSON.stringify(meta)).not.toContain("python-requests");
  });

  it("bot_policy=redirect + bot_redirect=https://safe.example → 302 to that URL, Location never contains offer", async () => {
    const f = setup(
      {},
      {},
      { headers: new Headers({ "cf-connecting-ip": "198.51.100.7", "user-agent": "python-requests/2.31.0" }) },
      { botPolicy: "redirect", botMinVerdict: "confirmed", botRedirect: "https://safe.example" },
    );
    const response = await f.run();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://safe.example/");
    expect(response.headers.get("location")).not.toContain("offer.example");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.writeDataPoint).not.toHaveBeenCalled();
    expect(vi.mocked(batchInsertAdminLogs).mock.calls[0][1][0]).toMatchObject({ action: "redirect", status: 302 });
  });

  it("bot_policy=redirect + invalid bot_redirect → 404, never serve an unvalidated URL", async () => {
    const f = setup(
      {},
      {},
      { headers: new Headers({ "cf-connecting-ip": "198.51.100.7", "user-agent": "python-requests/2.31.0" }) },
      { botPolicy: "redirect", botMinVerdict: "confirmed", botRedirect: "javascript:alert(1)" },
    );
    const response = await f.run();
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(f.writeDataPoint).not.toHaveBeenCalled();
    expect(vi.mocked(batchInsertAdminLogs).mock.calls[0][1][0]).toMatchObject({ action: "redirect", status: 404 });
  });

  it("bot_policy=404 → 404, body carries no offer/flow/landing identifiers", async () => {
    const f = setup(
      {},
      {},
      { headers: new Headers({ "cf-connecting-ip": "198.51.100.7", "user-agent": "python-requests/2.31.0" }) },
      { botPolicy: "404", botMinVerdict: "confirmed" },
    );
    const response = await f.run();
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(f.writeDataPoint).not.toHaveBeenCalled();
    const body = await response.text();
    expect(body).not.toContain("offer.example");
    expect(body).not.toContain("offerId");
    expect(body).not.toContain("flow");
    expect(body).not.toContain("landing");
    expect(vi.mocked(batchInsertAdminLogs).mock.calls[0][1][0]).toMatchObject({ action: "404", status: 404 });
  });

  it("bot_min_verdict=suspected + datacenter ASN proxy evidence → blocked at suspected threshold", async () => {
    const f = setup(
      {},
      { bots: { enableDatacenterAsnList: true } },
      {
        headers: new Headers({
          "cf-connecting-ip": "203.0.113.8",
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "accept-language": "en-US,en;q=0.9",
        }),
        cf: { asn: 16509, tlsVersion: "TLSv1.3", clientTcpRtt: 0.5 },
      },
      { botPolicy: "block", botMinVerdict: "suspected" },
    );
    const response = await f.run();
    expect(response.status).toBe(403);
    expect(f.writeDataPoint).not.toHaveBeenCalled();
    const meta = JSON.parse(vi.mocked(batchInsertAdminLogs).mock.calls[0][1][0].metadata as string);
    expect(meta.verdict).toBe("suspected");
  });

  it("Click API forwarded (input.ip present) + Node UA → never blocked, normal path with AE write", async () => {
    const f = setup(
      {},
      {},
      {
        ip: "9.9.9.9",
        headers: new Headers({ "user-agent": "python-requests/2.31.0" }),
      },
      { botPolicy: "block", botMinVerdict: "confirmed" },
    );
    const response = await f.run();
    expect(response.status).toBe(302);
    expect(f.writeDataPoint).toHaveBeenCalledTimes(1);
    expect(vi.mocked(batchInsertAdminLogs)).not.toHaveBeenCalled();
  });

  it("Click API api:true without asserted ip + Node TLS → never blocked, evidence not confirmed", async () => {
    const f = setup(
      {},
      {},
      {
        headers: new Headers({
          "cf-connecting-ip": "203.0.113.8",
          "user-agent": "node",
        }),
        cf: { tlsVersion: "TLSv1.3", httpProtocol: "HTTP/2", tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=" },
      },
      { botPolicy: "block", botMinVerdict: "confirmed" },
      true,
    );
    const response = await f.run();
    expect(response.status).toBe(302);
    expect(f.writeDataPoint).toHaveBeenCalledTimes(1);
    expect(vi.mocked(batchInsertAdminLogs)).not.toHaveBeenCalled();
    const aeRequestContext = JSON.parse(f.writeDataPoint.mock.calls[0][0].blobs[18]);
    expect(aeRequestContext.bot_verdict).not.toBe("confirmed");
  });

  it("real human Edge HTTP/3 → never blocked", async () => {
    const f = setup(
      {},
      {},
      {
        headers: new Headers({
          "cf-connecting-ip": "203.0.113.8",
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "sec-ch-ua": '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
          "accept-language": "en-US,en;q=0.9",
        }),
        cf: { tlsVersion: "TLSv1.3", httpProtocol: "HTTP/3", clientQuicRtt: 45, asn: 15169 },
      },
      { botPolicy: "block", botMinVerdict: "confirmed" },
    );
    const response = await f.run();
    expect(response.status).toBe(302);
    expect(f.writeDataPoint).toHaveBeenCalledTimes(1);
    expect(vi.mocked(batchInsertAdminLogs)).not.toHaveBeenCalled();
  });
});
