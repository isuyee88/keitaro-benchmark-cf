// capi.test.ts —— #542 广告平台转化回传基础（配置/映射/出站/调度/幂等）。
import { describe, expect, it } from "vitest";
import { vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";

import { createTestD1 } from "./testing/sqlite-d1";
import type { Env } from "../types";
import {
  buildPlatformPayload,
  capiConfigSchema,
  capiTokenConfigured,
  createD1CapiStore,
  facebookEventPayload,
  loadConversionsForDispatch,
  parsePlatformInput,
  parseProviderError,
  providerEndpoint,
  readCapiConfig,
  redditEventPayload,
  runCapiAutoDispatch,
  runCapiDispatch,
  sanitizeSubIds,
  saveCapiConfig,
  sendCapiBatch,
  sendTestEvent,
  tiktokEventPayload,
  DEFAULT_CAPI_CONFIG,
  isPermanentPayloadError,
  isRetryableCapiStatus,
  readCapiPlatformCursor,
  resolveCapiMoney,
  saveCapiPlatformCursor,
  type CapiConfig,
  type CapiConversionEventInput,
  type CapiStore,
} from "./capi";

const TOKEN_ENV = { FB_CAPI_ACCESS_TOKEN: "EAAF-test-token", TIKTOK_EVENTS_ACCESS_TOKEN: "tk-0123456789" };

function enabledConfig(platform: "facebook" | "tiktok" = "facebook", sourceId = "1234567890"): CapiConfig {
  return capiConfigSchema.parse({
    schemaVersion: 1,
    facebook: {
      enabled: platform === "facebook",
      sourceId: platform === "facebook" ? sourceId : "",
      eventName: "Purchase",
    },
    tiktok: { enabled: platform === "tiktok", sourceId: platform === "tiktok" ? sourceId : "", eventName: "Purchase" },
  });
}

function conversion(overrides: Partial<CapiConversionEventInput> = {}): CapiConversionEventInput {
  return {
    conversionId: "conv-1",
    clickId: "click-1",
    campaignId: "10",
    offerId: "20",
    sourceId: "30",
    status: "approved",
    revenue: 12.5,
    createdAt: "2026-11-30T01:02:03.000Z",
    subIds: { sub_id_1: "abc", utm_campaign: "launch" },
    ...overrides,
  };
}

describe("配置与密钥边界", () => {
  it("默认配置全禁用且不含密钥字段", () => {
    expect(DEFAULT_CAPI_CONFIG.facebook.enabled).toBe(false);
    expect(DEFAULT_CAPI_CONFIG.tiktok.enabled).toBe(false);
    expect(JSON.stringify(DEFAULT_CAPI_CONFIG)).not.toMatch(/token|secret/i);
  });

  it("strict 白名单拒绝未知键（如 access_token/secret）", () => {
    expect(() =>
      parsePlatformInput({ enabled: true, sourceId: "1", eventName: "Purchase", accessToken: "x" }),
    ).toThrow();
    expect(() => parsePlatformInput({ enabled: true, sourceId: "1", eventName: "Purchase", secret: "x" })).toThrow();
  });

  it("sourceId/事件名格式校验", () => {
    expect(() => parsePlatformInput({ enabled: true, sourceId: "bad id!", eventName: "Purchase" })).toThrow();
    expect(() => parsePlatformInput({ enabled: true, sourceId: "1", eventName: "1bad" })).toThrow();
  });

  it("令牌只读自 env，不入配置", () => {
    expect(capiTokenConfigured(TOKEN_ENV, "facebook")).toBe(true);
    expect(capiTokenConfigured({}, "facebook")).toBe(false);
    expect(capiTokenConfigured(TOKEN_ENV, "tiktok")).toBe(true);
  });
});

describe("事件映射", () => {
  it("Facebook：event_id=conversion_id、value/currency、click 参数、填充 user_data 与 event_source_url", async () => {
    const payload = await facebookEventPayload(
      [
        conversion({
          clientIp: "203.0.113.10",
          clientUserAgent: "Mozilla/5.0 TestAgent",
          eventSourceUrl: "https://track.example/c/123?fbclid=IwAR0abc",
          fbclid: "IwAR0abc",
          fbc: "fb.1.1700000000000.IwAR0abc",
          fbp: "fb.1.1700000000000.123456",
          externalId: "ext-user-1",
        }),
      ],
      "Purchase",
      "USD",
    );
    const data = (payload.raw as { data: Array<Record<string, unknown>> }).data[0];
    expect(data.event_id).toBe("conv-1");
    expect(data.event_name).toBe("Purchase");
    expect(data.action_source).toBe("website");
    expect(data.event_source_url).toBe("https://track.example/c/123?fbclid=IwAR0abc");
    const ud = data.user_data as Record<string, unknown>;
    expect(ud.client_ip_address).toBe("203.0.113.10");
    expect(ud.client_user_agent).toBe("Mozilla/5.0 TestAgent");
    expect(ud.fbc).toBe("fb.1.1700000000000.IwAR0abc");
    expect(ud.fbp).toBe("fb.1.1700000000000.123456");
    expect(typeof ud.external_id).toBe("string");
    expect((ud.external_id as string).length).toBe(64);
    expect(ud.external_id).not.toBe("ext-user-1");
    expect((data.custom_data as Record<string, unknown>).value).toBe(12.5);
    expect((data.custom_data as Record<string, unknown>).currency).toBe("USD");
    expect((data.custom_data as Record<string, unknown>).content_ids).toEqual(["20"]);
    expect((data.custom_data as Record<string, unknown>).click_id).toBe("click-1");
    expect((data.custom_data as Record<string, unknown>).sub_ids).toMatchObject({ sub_id_1: "abc" });
    expect(JSON.stringify(payload.raw)).not.toMatch(/Email|phone|token/i);
  });

  it("Facebook：无任何身份字段时不传空 user_data: {}", async () => {
    const payload = await facebookEventPayload([conversion()], "Purchase", "USD");
    const data = (payload.raw as { data: Array<Record<string, unknown>> }).data[0];
    expect(data.user_data).toBeUndefined();
    expect(data.event_source_url).toBeUndefined();
  });

  it("TikTok：properties 含 value/currency/order_id/click_id，且按平台要求填充 user/page", async () => {
    const payload = await tiktokEventPayload(
      [
        conversion({
          clientIp: "203.0.113.11",
          clientUserAgent: "TikTokUA/1.0",
          eventSourceUrl: "https://track.example/c/456?ttclid=tt-123",
          ttclid: "tt-123",
          externalId: "ext-tt-1",
        }),
      ],
      "Purchase",
      "EUR",
    );
    const data = (payload.raw as { data: Array<Record<string, unknown>> }).data[0];
    expect(data.event_id).toBe("conv-1");
    expect(data.event).toBe("Purchase");
    const user = data.user as Record<string, unknown>;
    expect(user.ip).toBe("203.0.113.11");
    expect(user.user_agent).toBe("TikTokUA/1.0");
    expect(user.ttclid).toBe("tt-123");
    expect(typeof user.external_id).toBe("string");
    expect((user.external_id as string).length).toBe(64);
    expect((data.page as Record<string, unknown>).url).toBe("https://track.example/c/456?ttclid=tt-123");
    expect((data.properties as Record<string, unknown>).order_id).toBe("conv-1");
    expect((data.properties as Record<string, unknown>).click_id).toBe("click-1");
    expect((data.properties as Record<string, unknown>).currency).toBe("EUR");
    expect(payload.eventIds).toEqual(["conv-1"]);
  });

  it("TikTok：无任何身份字段时不传空 user: {}", async () => {
    const payload = await tiktokEventPayload([conversion()], "Purchase", "EUR");
    const data = (payload.raw as { data: Array<Record<string, unknown>> }).data[0];
    expect(data.user).toBeUndefined();
    expect(data.page).toBeUndefined();
  });

  it("buildPlatformPayload 按平台分发，test_event_code 仅 Facebook", async () => {
    const fb = await buildPlatformPayload("facebook", [conversion()], "Purchase", "USD", "TESTCODE");
    expect((fb.raw as { test_event_code?: string }).test_event_code).toBe("TESTCODE");
    const tk = await buildPlatformPayload("tiktok", [conversion()], "Purchase", "USD", "TESTCODE");
    expect((tk.raw as { test_event_code?: string }).test_event_code).toBeUndefined();
  });

  it("sanitizeSubIds 只保留受控键/值", () => {
    expect(sanitizeSubIds({ "ok key": "x", good: "y", n: 3, bad: { a: 1 }, long: "x".repeat(300) })).toEqual({
      good: "y",
      n: 3,
    });
  });

  it("parseProviderError 提取简短错误", () => {
    expect(parseProviderError('{"error":{"message":"Invalid token"}}')).toBe("Invalid token");
    expect(parseProviderError("plain text body".repeat(40)).length).toBe(200);
  });
});

describe("出站发送", () => {
  it("Facebook 端点固定、Bearer 令牌只在请求头；2xx 判定 ok", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const url = "https://graph.facebook.com/v23.0/1234567890/events";
    const attempt = await sendCapiBatch(
      "facebook",
      url,
      "tok",
      { data: [] },
      ["e1"],
      fetchMock as unknown as typeof fetch,
    );
    expect(attempt.ok).toBe(true);
    const [inputUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(inputUrl).toBe(url);
    expect(init.headers.authorization).toBe("Bearer tok");
    expect(init.headers["Access-Token"]).toBeUndefined();
  });

  it("5xx 重试一次后成功（attempts=2）", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const attempt = await sendCapiBatch(
      "facebook",
      "https://graph.facebook.com/v23.0/1/events",
      "t",
      { data: [] },
      ["e1"],
      fetchMock as unknown as typeof fetch,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(attempt.attempts).toBe(2);
    expect(attempt.ok).toBe(true);
    expect(attempt.status).toBe(200);
  });

  it("连续失败 → ok=false，保留错误与最后一次状态", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response("boom", { status: 500 }));
    const attempt = await sendCapiBatch(
      "tiktok",
      "https://business-api.tiktok.com/open_api/v1.3/event/track/",
      "t",
      { data: [] },
      [],
      fetchMock as unknown as typeof fetch,
    );
    expect(attempt.ok).toBe(false);
    expect(attempt.error).toBe("boom");
    expect(attempt.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("调度（fake store）", () => {
  function fakeStore(events: CapiConversionEventInput[]): { store: CapiStore; advance: string[]; logs: unknown[] } {
    const advance: string[] = [];
    const logs: unknown[] = [];
    return {
      store: {
        loadConversions: vi.fn().mockResolvedValue(events),
        log: vi.fn().mockImplementation(async (entry: unknown) => logs.push(entry)),
        advanceCursor: vi.fn().mockImplementation(async (_platform: string, cursor: string) => advance.push(cursor)),
      },
      advance,
      logs,
    };
  }

  it("未配置/无令牌 → not-configured，不发请求", async () => {
    const { store } = fakeStore([]);
    const summary = await runCapiDispatch({}, "facebook", DEFAULT_CAPI_CONFIG, "USD", {}, store);
    expect(summary.error).toBe("not-configured");
    expect(summary.attempted).toBe(false);
  });

  it("成功批次：推进游标到最大 created_at，记录日志，请求含全部 event_id", async () => {
    const { store, advance, logs } = fakeStore([
      conversion({ conversionId: "a", createdAt: "2026-11-30T01:00:00.000Z" }),
      conversion({ conversionId: "b", createdAt: "2026-11-30T02:00:00.000Z" }),
    ]);
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const summary = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      enabledConfig(),
      "USD",
      { fetchImpl: fetchMock as unknown as typeof fetch },
      store,
    );
    expect(summary.delivered).toBe(true);
    expect(summary.conversions).toBe(2);
    expect(advance).toEqual(["2026-11-30T02:00:00.000Z"]);
    expect(logs).toHaveLength(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body) as {
      data: Array<{ event_id: string }>;
    };
    expect(body.data.map((e) => e.event_id)).toEqual(["a", "b"]);
  });

  it("失败批次：游标不动（下次重试），日志记录错误", async () => {
    const { store, advance, logs } = fakeStore([conversion()]);
    const fetchMock = vi.fn().mockResolvedValue(new Response("provider err", { status: 400 }));
    const summary = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      enabledConfig(),
      "USD",
      { fetchImpl: fetchMock as unknown as typeof fetch },
      store,
    );
    expect(summary.delivered).toBe(false);
    expect(summary.status).toBe(400);
    expect(advance).toEqual([]);
    expect((logs[0] as { error?: string }).error).toContain("provider err");
  });

  it("窗口内无转化 → attempted=false，不发请求", async () => {
    const { store } = fakeStore([]);
    const fetchMock = vi.fn();
    const summary = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      enabledConfig(),
      "USD",
      { fetchImpl: fetchMock as unknown as typeof fetch },
      store,
    );
    expect(summary.attempted).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("测试事件：event_id=test-*，不推进游标；未配置直接 not-configured", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const attempt = await sendTestEvent(
      TOKEN_ENV,
      "facebook",
      enabledConfig(),
      "USD",
      () => 1_700_000_000_000,
      fetchMock as unknown as typeof fetch,
    );
    expect(attempt.ok).toBe(true);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body) as {
      data: Array<{ event_id: string }>;
    };
    expect(body.data[0].event_id).toBe("test-1700000000000");
    const disabled = await sendTestEvent(
      TOKEN_ENV,
      "facebook",
      DEFAULT_CAPI_CONFIG,
      "USD",
      () => 1,
      fetchMock as unknown as typeof fetch,
    );
    expect(disabled.error).toBe("not-configured");
  });
});

describe("D1 store 集成（真实 SQLite D1）", async () => {
  it("配置读写、游标推进与转化扫描、admin_logs 落痕", async () => {
    const db = await createTestD1();
    const config = enabledConfig("facebook", "pixel-1");
    await saveCapiConfig(db, config);
    expect((await readCapiConfig(db)).facebook.sourceId).toBe("pixel-1");

    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
      )
      .bind("conv-d1", "click-d1", "11", "21", 9.99, "2026-11-30T01:00:00.000Z")
      .run();

    const store = createD1CapiStore(db);
    const events = await store.loadConversions("2026-01-01T00:00:00.000Z", 25);
    expect(events).toHaveLength(1);
    expect(events[0].conversionId).toBe("conv-d1");
    expect(events[0].revenue).toBe(9.99);

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const summary = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      config,
      "USD",
      { since: "2026-01-01T00:00:00.000Z", fetchImpl: fetchMock as unknown as typeof fetch },
      store,
    );
    expect(summary.delivered).toBe(true);

    const after = await readCapiConfig(db);
    expect(after.facebook.cursor).toBe("2026-11-30T01:00:00.000Z");
    expect(after.facebook.cursorId).toBe("conv-d1");

    // 游标已推进：再次调度不带 since → 无新转化
    const again = await runCapiDispatch(TOKEN_ENV, "facebook", after, "USD", {}, store);
    expect(again.attempted).toBe(false);
    expect(again.conversions).toBe(0);

    // admin_logs 有 capi 出站记录
    const rows = await db.prepare("SELECT category, action, status FROM admin_logs WHERE category = 'capi'").all();
    expect(rows.results).toHaveLength(1);
    expect((rows.results?.[0] as { action: string }).action).toBe("outbound_event");
  });

  it("复合游标 (created_at, conversion_id)：同时间戳分批拉取不漏发且推进 cursorId", async () => {
    const db = await createTestD1();
    const config = enabledConfig("facebook", "pixel-1");
    await saveCapiConfig(db, config);

    const ts = "2026-11-30T05:00:00.000Z";
    for (const cid of ["conv-1", "conv-2", "conv-3"]) {
      await db
        .prepare(
          `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
           VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
        )
        .bind(cid, `click-${cid}`, "11", "21", 10, ts)
        .run();
    }

    const store = createD1CapiStore(db);
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));

    // 第一批 limit=2：拿到 conv-1, conv-2
    const s1 = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      config,
      "USD",
      { since: "2026-01-01T00:00:00.000Z", limit: 2, fetchImpl: fetchMock as unknown as typeof fetch },
      store,
    );
    expect(s1.delivered).toBe(true);
    expect(s1.conversions).toBe(2);

    const cfg1 = await readCapiConfig(db);
    expect(cfg1.facebook.cursor).toBe(ts);
    expect(cfg1.facebook.cursorId).toBe("conv-2");

    // 第二批不传 since：使用复合游标 (ts, 'conv-2')，应拿到同时间戳的 conv-3！
    const s2 = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      cfg1,
      "USD",
      { limit: 2, fetchImpl: fetchMock as unknown as typeof fetch },
      store,
    );
    expect(s2.delivered).toBe(true);
    expect(s2.conversions).toBe(1);

    const cfg2 = await readCapiConfig(db);
    expect(cfg2.facebook.cursor).toBe(ts);
    expect(cfg2.facebook.cursorId).toBe("conv-3");

    const sentIds = fetchMock.mock.calls.flatMap((call) => {
      const body = JSON.parse((call[1] as { body: string }).body) as { data: Array<{ event_id: string }> };
      return body.data.map((d) => d.event_id);
    });
    expect(sentIds).toEqual(["conv-1", "conv-2", "conv-3"]);
  });

  it("D1 loadConversionsForDispatch 从 conversion_click_context 读取 ip/ua/event_source_url/fbc/fbp/ttclid", async () => {
    const db = await createTestD1();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
      )
      .bind("conv-ctx-1", "click-ctx-1", "11", "21", 25, "2026-11-30T06:00:00.000Z")
      .run();
    await db
      .prepare(
        `INSERT INTO conversion_click_context
         (campaign_id, click_id, schema_version, captured_at, expires_at, payload_hash, network_json, client_json, dimensions_json, sub_ids_json, raw_cf_status)
         VALUES (?, ?, 1, ?, 9999999999, 'h', ?, ?, ?, ?, 'absent')`,
      )
      .bind(
        "11",
        "click-ctx-1",
        "2026-11-30T05:59:00.000Z",
        JSON.stringify({ ip: "198.51.100.7" }),
        JSON.stringify({
          userAgent: "CtxBrowser/2.0",
          externalId: "ext-ctx-1",
          eventSourceUrl: "https://lp.example/offer?fbclid=IwAR999",
          fbclid: "IwAR999",
          fbp: "fb.1.1700000000000.9876",
          ttclid: "tt-ctx-999",
        }),
        JSON.stringify({ referrer: "https://ref.example/page" }),
        JSON.stringify(["s1"]),
      )
      .run();

    const events = await loadConversionsForDispatch(db, "2026-01-01T00:00:00.000Z", 25);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      conversionId: "conv-ctx-1",
      clientIp: "198.51.100.7",
      clientUserAgent: "CtxBrowser/2.0",
      eventSourceUrl: "https://lp.example/offer?fbclid=IwAR999",
      fbclid: "IwAR999",
      fbp: "fb.1.1700000000000.9876",
      ttclid: "tt-ctx-999",
      externalId: "ext-ctx-1",
    });
    expect(events[0].fbc).toMatch(/^fb\.1\.\d+\.IwAR999$/);
  });

  it("rejected 转化不进入调度窗口", async () => {
    const db = await createTestD1();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'rejected', ?, ?)`,
      )
      .bind("conv-rej", "click-rej", "11", "21", 1, "2026-11-30T01:00:00.000Z")
      .run();
    const events = await loadConversionsForDispatch(db, "2026-01-01T00:00:00.000Z", 25);
    expect(events).toHaveLength(0);
  });

  it("落库为转换类型 id（status='sale' / conversion_type='lead'）的已转化仍被调度（回归）", async () => {
    const db = await createTestD1();
    // 真实写路径（normalizePostbackStatus）把 approved 回传落库为该转换类型 id，例如 'sale'。
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'sale', ?, ?)`,
      )
      .bind("conv-sale", "click-sale", "11", "21", 12.34, "2026-11-30T02:00:00.000Z")
      .run();
    // 部分路径在 status 保留计量桶 'approved'、把类型写入 conversion_type（如 'lead'）。
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, created_at)
         VALUES (?, ?, ?, ?, 'approved', 'lead', ?, ?)`,
      )
      .bind("conv-lead", "click-lead", "11", "21", 5, "2026-11-30T03:00:00.000Z")
      .run();
    const events = await loadConversionsForDispatch(db, "2026-01-01T00:00:00.000Z", 25);
    expect(events.map((event) => event.conversionId).sort()).toEqual(["conv-lead", "conv-sale"]);
  });

  it("#937 Google Enhanced Conversions / GA4 MP：event_id=transaction_id 去重与 api_secret 发送", async () => {
    const cfg = capiConfigSchema.parse({
      schemaVersion: 1,
      facebook: { enabled: false, sourceId: "", eventName: "Purchase" },
      tiktok: { enabled: false, sourceId: "", eventName: "Purchase" },
      google: { enabled: true, sourceId: "G-TEST12345", eventName: "purchase" },
    });
    const payload = await buildPlatformPayload("google", [conversion()], "purchase", "USD");
    const raw = payload.raw as { client_id: string; events: Array<{ name: string; params: Record<string, unknown> }> };
    expect(raw.client_id).toBe("click-1");
    expect(raw.events[0].name).toBe("purchase");
    expect(raw.events[0].params.transaction_id).toBe("conv-1");
    expect(raw.events[0].params.event_id).toBe("conv-1");
    expect(raw.events[0].params.value).toBe(12.5);

    let calledUrl = "";
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      calledUrl = String(url);
      return new Response(null, { status: 204 });
    });
    const res = await sendTestEvent(
      { GOOGLE_CAPI_API_SECRET: "g-secret-xyz" },
      "google",
      cfg,
      "USD",
      () => 1_700_000_000_000,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.ok).toBe(true);
    expect(calledUrl).toContain("measurement_id=G-TEST12345");
    expect(calledUrl).toContain("api_secret=g-secret-xyz");
  });
});

describe("runCapiAutoDispatch（cron 自动投递接线，#1188 F8-P1）", async () => {
  /** 构造「D1 + 令牌 env」的最小 Env，供 cron 自动投递入口使用。 */
  function autoEnv(db: D1Database): Env {
    return { ...TOKEN_ENV, DB: db } as unknown as Env;
  }

  it("有待投递转化 → dispatch 被调并对成功者推进游标（标记已投递）", async () => {
    const db = await createTestD1();
    const config = enabledConfig("facebook", "pixel-1");
    await saveCapiConfig(db, config);

    const createdAt = new Date(Date.now() - 60_000).toISOString();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
      )
      .bind("conv-auto-1", "click-auto-1", "11", "21", 9.99, createdAt)
      .run();

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const summaries = await runCapiAutoDispatch(autoEnv(db), {
      now: Date.now,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(summaries).toHaveLength(1);
    expect(summaries[0].platform).toBe("facebook");
    expect(summaries[0].delivered).toBe(true);
    expect(summaries[0].conversions).toBe(1);

    const after = await readCapiConfig(db);
    expect(after.facebook.cursor).toBe(createdAt);
    expect(after.facebook.cursorId).toBe("conv-auto-1");

    const logs = await db.prepare("SELECT category, action FROM admin_logs WHERE category = 'capi'").all();
    expect(logs.results).toHaveLength(1);
    expect((logs.results?.[0] as { action: string }).action).toBe("outbound_event");
  });

  it("投递失败 → 游标不动（保留重试），不标记已投递", async () => {
    const db = await createTestD1();
    const config = enabledConfig("facebook", "pixel-1");
    await saveCapiConfig(db, config);

    const createdAt = new Date(Date.now() - 60_000).toISOString();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
      )
      .bind("conv-auto-fail", "click-auto-fail", "11", "21", 5, createdAt)
      .run();

    const fetchMock = vi.fn().mockResolvedValue(new Response("provider err", { status: 500 }));
    const summaries = await runCapiAutoDispatch(autoEnv(db), {
      now: Date.now,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(summaries[0].delivered).toBe(false);
    const after = await readCapiConfig(db);
    // 游标未推进 → 下次 cron 会重试这一条（有界：单次内 CAPI_MAX_ATTEMPTS=2）。
    expect(after.facebook.cursor).toBeUndefined();
  });

  it("窗口内无待投递转化 → 空转，不发任何出站请求", async () => {
    const db = await createTestD1();
    const config = enabledConfig("facebook", "pixel-1");
    await saveCapiConfig(db, config);

    const fetchMock = vi.fn();
    const summaries = await runCapiAutoDispatch(autoEnv(db), {
      now: Date.now,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(summaries).toHaveLength(1);
    expect(summaries[0].attempted).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("无启用平台 → 返回 [] 空转，不发任何出站请求", async () => {
    const db = await createTestD1();
    // 不写入任何 CAPI 配置（默认全禁用）。
    const fetchMock = vi.fn();
    const summaries = await runCapiAutoDispatch(autoEnv(db), {
      now: Date.now,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(summaries).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("仅启用平台被投递；未启用/未配置平台不在结果中", async () => {
    const db = await createTestD1();
    await saveCapiConfig(
      db,
      capiConfigSchema.parse({
        schemaVersion: 1,
        facebook: { enabled: true, sourceId: "pixel-only", eventName: "Purchase" },
        tiktok: { enabled: false, sourceId: "", eventName: "Purchase" },
      }),
    );
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
      )
      .bind("conv-only-1", "click-only-1", "11", "21", 3, createdAt)
      .run();

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const summaries = await runCapiAutoDispatch(autoEnv(db), {
      now: Date.now,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // 只有 facebook 被投递；tiktok 未启用 → 不在结果。
    expect(summaries.map((s) => s.platform)).toEqual(["facebook"]);
    expect(summaries[0].delivered).toBe(true);
  });

  it("Reddit CAPI v3：payload 映射 click_id、event_at(ms)、UPPER_SNAKE_CASE tracking_type、metadata.conversion_id/value/currency 与 Bearer 认证", async () => {
    const payload = await redditEventPayload(
      [
        conversion({
          clientIp: "203.0.113.55",
          clientUserAgent: "RedditUA/1.0",
          eventSourceUrl: "https://reviews.chuanfly.com/c/rdt-vac-us?rdt_cid=99887766",
          rdtCid: "99887766",
          externalId: "99887766",
        }),
      ],
      "Purchase",
      "USD",
      "t2_test_123",
    );
    const raw = payload.raw as { data: { test_id?: string; events: Array<Record<string, unknown>> } };
    expect(raw.data.test_id).toBe("t2_test_123");
    const ev = raw.data.events[0];
    expect(ev.click_id).toBe("99887766");
    expect(ev.event_at).toBe(Date.parse("2026-11-30T01:02:03.000Z"));
    expect(ev.action_source).toBe("WEBSITE");
    expect(ev.type).toEqual({ tracking_type: "PURCHASE" });
    expect(ev.metadata).toEqual({ conversion_id: "conv-1", currency: "USD", value: 12.5 });
    const user = ev.user as Record<string, unknown>;
    expect(user.ip_address).toBe("203.0.113.55");
    expect(user.user_agent).toBe("RedditUA/1.0");
    expect(typeof user.external_id).toBe("string");
    expect((user.external_id as string).length).toBe(64);

    const custom = await redditEventPayload([conversion()], "AffiliateOutClick", "USD");
    const customEv = (custom.raw as { data: { events: Array<Record<string, unknown>> } }).data.events[0];
    expect(customEv.type).toEqual({ tracking_type: "CUSTOM", custom_event_name: "AffiliateOutClick" });

    const cfg = capiConfigSchema.parse({
      schemaVersion: 1,
      facebook: { enabled: false, sourceId: "", eventName: "Purchase" },
      tiktok: { enabled: false, sourceId: "", eventName: "Purchase" },
      reddit: { enabled: true, sourceId: "t2_qw3di", eventName: "Lead" },
    });
    expect(providerEndpoint("reddit", cfg, {})).toBe(
      "https://ads-api.reddit.com/api/v3/pixels/t2_qw3di/conversion_events",
    );
    expect(capiTokenConfigured({ REDDIT_CAPI_ACCESS_TOKEN: "rdt-token-1" }, "reddit")).toBe(true);

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const attempt = await sendTestEvent(
      { REDDIT_CAPI_ACCESS_TOKEN: "rdt-token-1" },
      "reddit",
      cfg,
      "USD",
      () => 1_764_464_523_000,
      fetchMock as unknown as typeof fetch,
    );
    expect(attempt.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe("https://ads-api.reddit.com/api/v3/pixels/t2_qw3di/conversion_events");
    expect((calledInit as RequestInit).headers).toMatchObject({ authorization: "Bearer rdt-token-1" });
  });
});

describe("#1746 PR 1.2: CAPI 行级币种、重试分类、队头隔离与独立游标", () => {
  it("resolveCapiMoney 与 payload  builder 优先使用行级币种配对", async () => {
    expect(
      resolveCapiMoney({ revenue: 100, currency: "EUR", revenue_account: 108.5, account_currency: "USD" }, "GBP"),
    ).toEqual({ value: 108.5, currency: "USD" });
    expect(
      resolveCapiMoney({ revenue: 100, currency: "EUR", revenue_account: null, account_currency: null }, "USD"),
    ).toEqual({ value: 100, currency: "EUR" });
    expect(
      resolveCapiMoney({ revenue: 50, currency: null, revenue_account: null, account_currency: null }, "GBP"),
    ).toEqual({ value: 50, currency: "GBP" });

    const fb = await facebookEventPayload([conversion({ revenue: 88, currency: "EUR" })], "Purchase", "USD");
    const fbCustom = (fb.raw as { data: Array<{ custom_data: { value: number; currency: string } }> }).data[0]
      .custom_data;
    expect(fbCustom.value).toBe(88);
    expect(fbCustom.currency).toBe("EUR");
  });

  it("loadConversionsForDispatch 保留 account_currency/currency 避免跨币种错配", async () => {
    const db = await createTestD1();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, currency, revenue_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)`,
      )
      .bind("conv-fx-1", "click-fx-1", "11", "21", 100, "EUR", 110, "GBP", "2026-11-30T01:00:00.000Z")
      .run();

    const events = await loadConversionsForDispatch(db, "2026-01-01T00:00:00.000Z", 10);
    expect(events).toHaveLength(1);
    expect(events[0].revenue).toBe(110);
    expect(events[0].currency).toBe("GBP");
  });

  it("isRetryableCapiStatus 覆盖 408/425/429/5xx；sendCapiBatch 对 429 重试且对 400 不重试", async () => {
    expect(isRetryableCapiStatus(null)).toBe(true);
    expect(isRetryableCapiStatus(408)).toBe(true);
    expect(isRetryableCapiStatus(425)).toBe(true);
    expect(isRetryableCapiStatus(429)).toBe(true);
    expect(isRetryableCapiStatus(503)).toBe(true);
    expect(isRetryableCapiStatus(400)).toBe(false);
    expect(isRetryableCapiStatus(401)).toBe(false);
    expect(isPermanentPayloadError(400)).toBe(true);
    expect(isPermanentPayloadError(404)).toBe(true);
    expect(isPermanentPayloadError(422)).toBe(true);
    expect(isPermanentPayloadError(401)).toBe(false);
    expect(isPermanentPayloadError(403)).toBe(false);

    const fetch429 = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const attempt429 = await sendCapiBatch(
      "facebook",
      "https://graph.facebook.com/v23.0/1/events",
      "t",
      { data: [] },
      ["e1"],
      fetch429 as unknown as typeof fetch,
    );
    expect(attempt429.ok).toBe(true);
    expect(attempt429.attempts).toBe(2);

    const fetch400 = vi.fn().mockResolvedValue(new Response("bad payload", { status: 400 }));
    const attempt400 = await sendCapiBatch(
      "facebook",
      "https://graph.facebook.com/v23.0/1/events",
      "t",
      { data: [] },
      ["e1"],
      fetch400 as unknown as typeof fetch,
    );
    expect(attempt400.ok).toBe(false);
    expect(attempt400.attempts).toBe(1);
  });

  it("isolatePermanent4xx 隔离永久 400/422 毒丸行但冻结 401/403 鉴权失败", async () => {
    const advance: string[] = [];
    const logs: Array<{ error?: string }> = [];
    const store: CapiStore = {
      loadConversions: vi.fn().mockResolvedValue([conversion({ conversionId: "poison-1" })]),
      log: vi.fn().mockImplementation(async (entry: { error?: string }) => logs.push(entry)),
      advanceCursor: vi.fn().mockImplementation(async (_p: string, cursor: string) => advance.push(cursor)),
    };

    const s422 = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      enabledConfig(),
      "USD",
      {
        isolatePermanent4xx: true,
        fetchImpl: vi.fn().mockResolvedValue(new Response("bad", { status: 422 })) as unknown as typeof fetch,
      },
      store,
    );
    expect(s422.delivered).toBe(false);
    expect(s422.deadLetter).toBe(true);
    expect(advance).toHaveLength(1);
    expect(logs[0].error).toContain("[dead-letter]");

    const s401 = await runCapiDispatch(
      TOKEN_ENV,
      "facebook",
      enabledConfig(),
      "USD",
      {
        isolatePermanent4xx: true,
        fetchImpl: vi.fn().mockResolvedValue(new Response("unauth", { status: 401 })) as unknown as typeof fetch,
      },
      store,
    );
    expect(s401.delivered).toBe(false);
    expect(s401.deadLetter).toBeUndefined();
    expect(advance).toHaveLength(1);
  });

  it("独立 capi:cursor:<platform> 并发更新互不覆盖且只进不退", async () => {
    const db = await createTestD1();
    await saveCapiConfig(db, enabledConfig("facebook", "pixel-fb"));

    await Promise.all([
      saveCapiPlatformCursor(db, "facebook", "2026-11-30T03:00:00.000Z", "fb-2"),
      saveCapiPlatformCursor(db, "tiktok", "2026-11-30T04:00:00.000Z", "tt-1"),
    ]);
    // 尝试回退 facebook 游标 → 必须被 SQL WHERE 守卫拒绝
    await saveCapiPlatformCursor(db, "facebook", "2026-11-30T01:00:00.000Z", "fb-1");

    expect(await readCapiPlatformCursor(db, "facebook")).toEqual({
      cursor: "2026-11-30T03:00:00.000Z",
      cursorId: "fb-2",
    });
    expect(await readCapiPlatformCursor(db, "tiktok")).toEqual({
      cursor: "2026-11-30T04:00:00.000Z",
      cursorId: "tt-1",
    });

    const merged = await readCapiConfig(db);
    expect(merged.facebook.cursor).toBe("2026-11-30T03:00:00.000Z");
    expect(merged.facebook.cursorId).toBe("fb-2");
    expect(merged.tiktok.cursor).toBe("2026-11-30T04:00:00.000Z");
    expect(merged.tiktok.cursorId).toBe("tt-1");
  });
});
