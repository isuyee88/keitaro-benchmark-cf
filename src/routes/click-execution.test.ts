import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { Ct3TokenPayload, Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { executeClick, type ClickDecisionInfo, type ClickExecutionOptions } from "./click";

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
  opts: { withDecision?: boolean; dryRun?: boolean } = {},
) {
  const observe = vi.fn<(info: ClickDecisionInfo) => void>();
  const writeDataPoint = vi.fn();
  const isUnique = vi.fn().mockResolvedValue({ isUnique: true });
  const values = new Map([
    ["offer:2", JSON.stringify({ offerId: "2", url: "https://offer.example/", status: "active" })],
    ["campaign:1", JSON.stringify({ campaignId: "1", state: "active", sendQueryParams: true, cookiesTtl: 3600 })],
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
      onDecision: opts.withDecision === false ? undefined : observe,
      dryRun: opts.dryRun,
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
  it.each(["node", "Mozilla/5.0 B2bSharedFlow"])(
    "uses a structured UA rule for %s before Flow filtering and writes the same Bot evidence",
    async (ua) => {
      const f = setup(
        {
          filters: JSON.stringify({
            version: 2,
            mode: "AND",
            rows: [{ type: "bot", values: ["true"], mode: "IS", valueMode: "OR" }],
          }),
        },
        {
          privacy: { allowCollectingData: true },
          bots: {
            uaRules: [
              {
                id: "confirmed",
                pattern: ua,
                match: "exact",
                enabled: true,
                category: "programmatic",
                source: "fixture",
                comment: "",
              },
            ],
          },
        },
        { headers: new Headers({ "user-agent": ua, "cf-connecting-ip": "203.0.113.8" }) },
      );
      expect((await f.run()).status).toBe(302);
      expect(f.observe.mock.calls[0][0]).toMatchObject({ isBot: true, flowId: "3" });
      const point = f.writeDataPoint.mock.calls[0][0];
      expect(point.blobs[9]).toBe("1");
      expect(JSON.parse(point.blobs[18])).toMatchObject({ bot_reason: expect.arrayContaining(["list:ua"]) });
      expect(f.env.DB).toBeNull();
    },
  );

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

  it.each([
    [{}, { privacy: { allowCollectingData: false } }],
    [{ collectClicks: false }, { privacy: { allowCollectingData: true } }],
    [{}, {}],
  ])("does not save new context under collection suppression or unconfirmed privacy", async (flow, settings) => {
    const f = setup(flow, settings);
    const contextGet = vi.fn();
    const attributionGet = vi.fn(() => ({ putAttribution: async () => "captured" }));
    f.env.CLICK_CONTEXT_DO = {
      idFromName: (name: string) => name,
      get: (id: string) => (id.startsWith("click-attr:v1:") ? attributionGet() : contextGet()),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    expect((await f.run()).status).toBe(302);
    // Attribution records are privacy-independent; only the entry context namespace stays unwritten.
    expect(contextGet).not.toHaveBeenCalled();
    expect(attributionGet).toHaveBeenCalledOnce();
  });

  it("captures CLICK_CONTEXT_DO on tracked tier when UNIQUE_DO is skipped (uniqueStub=null)", async () => {
    const f = setup({}, { privacy: { allowCollectingData: true } }, {}, { withDecision: false });
    const putContext = vi.fn().mockResolvedValue({ status: "captured" });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: (name: string) => name,
      get: () => ({ putContext }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    const res = await f.run();
    expect(res.status).toBe(302);
    expect(f.isUnique).not.toHaveBeenCalled();
    expect(putContext).toHaveBeenCalledOnce();
  });

  it("keeps the redirect and (deferred capture) does not block the 302 on durable failure", async () => {
    // #perf A1：click-context DO 写入改为 waitUntil 后台执行，不再 await 在 302 主路径上（消冷分片等待）。
    // 语义取舍（见 click.ts）：同击 AE 行的 clickContextStatus 不再反映本次 DO 结果（无 executionCtx 的
    // app.request 测试里 deferred 任务与 AE 写并发，结果本就不确定）。故此处只断言 302 照常返回、且
    // DO 后台 putContext 仍被尝试（失败不阻断响应、可异步落 DO 查证）。
    const putContext = vi.fn(async () => {
      throw new Error("storage unavailable");
    });
    const f = setup({}, { privacy: { allowCollectingData: true } });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: () => "id",
      get: () => ({ putContext }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    expect((await f.run()).status).toBe(302);
    expect(putContext).toHaveBeenCalled();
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

  // #753 fix-loop #2：B1 只对「无 uniqueness 消费者 + 无 bindVisitors + 无 onDecision + 非 dryRun」
  // 的场景异步化本地判重。bindVisitors / onDecision / dryRun 三者都必须维持「不 defer」：
  // - bindVisitors：仍 await 真实判重（isUnique 被调、isUnique=false → unique=false 如实回落）
  // - onDecision：仍 await 真实判重（同上）
  // - dryRun：判重整体禁用（无 isUnique 调用、decision.unique=null），B1 也不生效
  const deferExclusionCases: {
    name: string;
    withDecision: boolean;
    bindVisitors: boolean;
    dryRun: boolean;
    bisMode?: string;
  }[] = [
    // fix-loop：bindVisitors 用 "s"（旧浏览器绑定模式）驱动——它正是 CI 抓到回归的值：任何绑定模式
    // （s/sl/slo）都必须守住「不 defer」，DO 失败 fail-closed；而 "s" 判重时只带 ip+ua、不含绑键。
    { name: "bindVisitors-s", withDecision: false, bindVisitors: true, dryRun: false, bisMode: "s" },
    { name: "bindVisitors-sl", withDecision: false, bindVisitors: true, dryRun: false, bisMode: "sl" },
    { name: "onDecision", withDecision: true, bindVisitors: false, dryRun: false },
    { name: "dryRun", withDecision: true, bindVisitors: false, dryRun: true },
  ];
  it.each(deferExclusionCases)(
    "#753 B1 排除项 %s：不 defer 判重",
    async ({ name, withDecision, bindVisitors, dryRun, bisMode }) => {
      const f = setup({}, { version: 1 }, {}, { withDecision, dryRun });
      if (bindVisitors) {
        f.values.set(
          "campaign:1",
          JSON.stringify({
            campaignId: "1",
            state: "active",
            sendQueryParams: true,
            cookiesTtl: 3600,
            bindVisitors: bisMode ?? "sl",
          }),
        );
      }
      // 后台将判为老访客：若 B1 误 defer，主路径会乐观 unique=true；排除项必须如实回落 unique=false。
      f.isUnique.mockResolvedValue({ isUnique: false });
      const res = await f.run();
      expect(res.status).toBe(302);
      if (bindVisitors) {
        // bindVisitors（任何模式 s/sl/slo）：无 onDecision（observe 不会被调），但判重仍 await——
        // isUnique 被调、d1 如实回落 0。文"对应" ip+ua-only（"s"）与携绑键（"sl"）由 isUnique 实参各自体现。
        expect(f.isUnique).toHaveBeenCalledTimes(1);
        expect(f.writeDataPoint.mock.calls[0][0].doubles[0]).toBe(0);
      } else if (withDecision && !dryRun) {
        // onDecision：await 真实判重——isUnique 被调、isUnique=false → unique=false 如实回落。
        expect(f.isUnique).toHaveBeenCalledTimes(1);
        expect(f.observe.mock.calls[0][0].unique).toBe(false);
        expect(f.writeDataPoint.mock.calls[0][0].doubles[0]).toBe(0);
      } else {
        // dryRun：判重整体禁用（by design），isUnique 不被调、unique=null，B1 也不生效。
        expect(f.isUnique).not.toHaveBeenCalled();
        expect(f.observe.mock.calls[0][0].unique).toBeNull();
        expect(f.writeDataPoint).not.toHaveBeenCalled();
      }
      void name;
    },
  );

  it("skips GLOBAL_UNIQUE_DO when GLOBAL_UNIQUE_DO_MODE=off on bindVisitors clicks without onDecision", async () => {
    const f = setup({}, { version: 1 }, {}, { withDecision: false, dryRun: false });
    f.env.GLOBAL_UNIQUE_DO_MODE = "off";
    f.values.set(
      "campaign:1",
      JSON.stringify({
        campaignId: "1",
        state: "active",
        sendQueryParams: true,
        cookiesTtl: 3600,
        bindVisitors: "sl",
      }),
    );
    const globalIsUnique = vi.fn().mockResolvedValue({ isUnique: true });
    f.env.GLOBAL_UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique: globalIsUnique }),
    } as unknown as Env["GLOBAL_UNIQUE_DO"];
    const res = await f.run();
    expect(res.status).toBe(302);
    expect(globalIsUnique).not.toHaveBeenCalled();
    expect(f.writeDataPoint.mock.calls[0][0].doubles[5]).toBe(0);
  });

  it("still resolves GLOBAL_UNIQUE_DO when GLOBAL_UNIQUE_DO_MODE=off if onDecision is requested", async () => {
    const f = setup({}, { version: 1 }, {}, { withDecision: true, dryRun: false });
    f.env.GLOBAL_UNIQUE_DO_MODE = "off";
    const globalIsUnique = vi.fn().mockResolvedValue({ isUnique: true });
    f.env.GLOBAL_UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique: globalIsUnique }),
    } as unknown as Env["GLOBAL_UNIQUE_DO"];
    const res = await f.run();
    expect(res.status).toBe(302);
    expect(globalIsUnique).toHaveBeenCalledTimes(1);
    expect(f.observe.mock.calls[0][0].globalUnique).toBe(true);
  });
});
