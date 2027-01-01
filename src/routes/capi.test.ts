// capi.test.ts（routes）—— #542 /api/admin/integrations/capi 路由层：鉴权、配置保存、
// 密钥拒绝、测试事件、调度汇总、日志。
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app";
import type { Env } from "../types";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function env(overrides: Record<string, unknown> = {}): Env & Record<string, unknown> {
  return {
    DB,
    ADMIN_JWT_SECRET: SECRET,
    POSTBACK_KEY: "test-postback-key",
    FB_CAPI_ACCESS_TOKEN: "EAAF-route-test-token",
    TIKTOK_EVENTS_ACCESS_TOKEN: "tk-route-test",
    ...overrides,
  } as unknown as Env & Record<string, unknown>;
}

function jsonHeaders() {
  return { "content-type": "application/json", ...AUTH.headers };
}

async function put(path: string, body: unknown, e = env()) {
  return app.request(path, { method: "PUT", headers: jsonHeaders(), body: JSON.stringify(body) }, e);
}

async function post(path: string, body: unknown, e = env()) {
  return app.request(path, { method: "POST", headers: jsonHeaders(), body: JSON.stringify(body) }, e);
}

async function get(path: string, e = env()) {
  return app.request(path, { method: "GET", headers: AUTH.headers }, e);
}

describe("鉴权", () => {
  it("未登录访问 401", async () => {
    const res = await app.request("/api/admin/integrations/capi", {}, env());
    expect(res.status).toBe(401);
  });
});

describe("GET /api/admin/integrations/capi", () => {
  it("返回默认禁用配置与令牌布尔，不泄露任何令牌值", async () => {
    const res = await get("/api/admin/integrations/capi");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.config.facebook.enabled).toBe(false);
    expect(body.tokens).toEqual({ facebook: true, tiktok: true, google: false, reddit: false });
    expect(JSON.stringify(body)).not.toContain("EAAF-");
    expect(JSON.stringify(body)).not.toContain("tk-route-test");
  });
});

describe("PUT /api/admin/integrations/capi", () => {
  it("保存 facebook 配置（合并保留游标）", async () => {
    const res = await put("/api/admin/integrations/capi", {
      platform: "facebook",
      enabled: true,
      sourceId: "pixel-1",
      eventName: "Purchase",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.config.facebook.sourceId).toBe("pixel-1");
    expect(body.config.facebook.enabled).toBe(true);
    expect(body.config.tiktok.enabled).toBe(false);
  });

  it("secret 键与 secret 值一律拒绝（400）", async () => {
    const keyRes = await put("/api/admin/integrations/capi", {
      platform: "facebook",
      enabled: true,
      sourceId: "1",
      eventName: "Purchase",
      accessToken: "leak-me",
    });
    expect(keyRes.status).toBe(400);
    const valueRes = await put("/api/admin/integrations/capi", {
      platform: "facebook",
      enabled: true,
      sourceId: "1",
      eventName: "Purchase",
      note: "secret=leak",
    });
    expect(valueRes.status).toBe(400);
  });

  it("非法 platform / 未知键 → 400", async () => {
    expect((await put("/api/admin/integrations/capi", { platform: "google", enabled: true })).status).toBe(400);
    expect(
      (
        await put("/api/admin/integrations/capi", {
          platform: "facebook",
          enabled: true,
          sourceId: "1",
          eventName: "P",
          surprise: true,
        })
      ).status,
    ).toBe(400);
  });
});

describe("POST /api/admin/integrations/capi/test", () => {
  it("未配置（未启用）→ 409", async () => {
    await put("/api/admin/integrations/capi", {
      platform: "facebook",
      enabled: false,
      sourceId: "1",
      eventName: "Purchase",
    });
    const res = await post("/api/admin/integrations/capi/test", { platform: "facebook" });
    expect(res.status).toBe(409);
  });

  it("配置+令牌 → 发送测试事件并返回 200", async () => {
    await put("/api/admin/integrations/capi", {
      platform: "facebook",
      enabled: true,
      sourceId: "pixel-t",
      eventName: "Purchase",
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await post("/api/admin/integrations/capi/test", { platform: "facebook" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.eventId).toMatch(/^test-\d+$/);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toContain("graph.facebook.com/v23.0/pixel-t/events");
    expect(init.headers.authorization).toBe("Bearer EAAF-route-test-token");
  });

  it("平台 400 → 502 且不泄露正文中的令牌", async () => {
    await put("/api/admin/integrations/capi", {
      platform: "tiktok",
      enabled: true,
      sourceId: "tk-1",
      eventName: "Purchase",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response('{"error":{"message":"bad request"}}', { status: 400 })),
    );
    const res = await post("/api/admin/integrations/capi/test", { platform: "tiktok" });
    expect(res.status).toBe(502);
    const body = (await res.json()) as any;
    expect(body.error).not.toContain("tk-route-test");
  });
});

describe("POST /api/admin/integrations/capi/dispatch", () => {
  it("同步 approved 转化到 facebook，写入日志并推进游标", async () => {
    await put("/api/admin/integrations/capi", {
      platform: "facebook",
      enabled: true,
      sourceId: "pixel-d",
      eventName: "Purchase",
    });
    await DB.prepare(
      `INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at)
       VALUES (?, ?, ?, ?, 'approved', ?, ?)`,
    )
      .bind("conv-route", "click-route", "1", "2", 7.5, "2026-11-30T01:00:00.000Z")
      .run();
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await post("/api/admin/integrations/capi/dispatch", {
      platform: "facebook",
      since: "2026-01-01T00:00:00.000Z",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.summaries[0]).toMatchObject({ platform: "facebook", conversions: 1, delivered: true });
    const stored = await DB.prepare("SELECT value FROM app_settings WHERE key = 'capi:cursor:facebook'").first();
    expect(JSON.parse(stored.value).cursor).toBe("2026-11-30T01:00:00.000Z");
  });

  it("全部平台未配置 → 409", async () => {
    const res = await post("/api/admin/integrations/capi/dispatch", {});
    expect(res.status).toBe(409);
  });

  it("since 在未来 → 400", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const res = await post("/api/admin/integrations/capi/dispatch", { since: future });
    expect(res.status).toBe(400);
  });
});

describe("GET /api/admin/integrations/capi/logs", () => {
  it("返回 capi 出站日志（含尝试次数与 event ids）", async () => {
    await put("/api/admin/integrations/capi", {
      platform: "tiktok",
      enabled: true,
      sourceId: "tk-l",
      eventName: "Purchase",
    });
    await DB.prepare(
      "INSERT INTO admin_logs (category, action, method, url, status, metadata) VALUES ('capi','outbound_event','POST','https://business-api.tiktok.com/open_api/v1.3/event/track/','200',?)",
    )
      .bind(JSON.stringify({ attempts: 1, eventIds: ["e1"] }))
      .run();
    const res = await get("/api/admin/integrations/capi/logs");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.logs).toHaveLength(1);
    expect(JSON.parse(body.logs[0].metadata).eventIds).toEqual(["e1"]);
  });

  it("支持保存与测试 reddit CAPI 配置", async () => {
    const saveRes = await put(
      "/api/admin/integrations/capi",
      {
        platform: "reddit",
        enabled: true,
        sourceId: "t2_qw3di",
        eventName: "Purchase",
      },
      env({ REDDIT_CAPI_ACCESS_TOKEN: "rdt-route-token" }),
    );
    expect(saveRes.status).toBe(200);
    const saveBody = (await saveRes.json()) as any;
    expect(saveBody.config.reddit.sourceId).toBe("t2_qw3di");
    expect(saveBody.tokens.reddit).toBe(true);

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const testRes = await post(
      "/api/admin/integrations/capi/test",
      { platform: "reddit" },
      env({ REDDIT_CAPI_ACCESS_TOKEN: "rdt-route-token" }),
    );
    expect(testRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://ads-api.reddit.com/api/v3/pixels/t2_qw3di/conversion_events");
  });
});
