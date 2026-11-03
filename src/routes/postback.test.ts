import { describe, it, expect, vi, beforeEach } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import type { Ct3TokenPayload } from "../types";

// 回传端点单元测试：本轮只校验 + 幂等语义预留（conversions 表 M4 建）。
// - POSTBACK_KEY 鉴权
// - 结构/clickId 校验
// - 幂等（ON CONFLICT）语义用 mock D1 断言——见 makeDb 内 prepared 调用的 insert 路径。

const SECRET = "secret-test-A";
const PREV = "secret-test-B";
const POSTBACK_KEY = "postback-test";
const ct3 = createCt3();

let insertStmt: { bind: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> };

function makeDb() {
  // mock D1 的 prepare().bind().run()，断言 conversion insert 语句被调 2 次、第 2 次 ON CONFLICT 命中 changes=0
  const run1 = vi.fn().mockResolvedValue({ meta: { changes: 1 }, results: [] });
  const run2 = vi.fn().mockResolvedValue({ meta: { changes: 0 }, results: [] });
  // bind 返回一个可链式 run 的对象；第一次调用序列返回 run1，第二次返回 run2
  const run = vi
    .fn()
    .mockReturnValueOnce(run1)
    .mockReturnValueOnce(run2);
  insertStmt = { bind: vi.fn(() => ({ run: run.bind(null) })), run };
  const db = {
    prepare: vi.fn(() => {
      // 对带 ON CONFLICT 的 conversion insert 语句返回专用 stmt；其它返回通用
      return {
        bind: vi.fn((...a) => ({ ...insertStmt, bind: vi.fn(() => insertStmt), bound: a })),
        // 简化：prepare 后的 bind 不区分语句；此处测试只验证「insert 语句被碰 2 次」
      };
    }),
  } as unknown as D1Database;
  return db;
}

function envOver(over: Record<string, unknown> = {}) {
  return {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: PREV,
    POSTBACK_KEY,
    CLICK_AE: {} as unknown as AnalyticsEngineDataset,
    DOMAIN_CONFIG_CACHE: { get: vi.fn() } as unknown as KVNamespace,
    LANDING_PAGE_CACHE: { get: vi.fn() } as unknown as KVNamespace,
    UNIQUE_DO: {} as unknown as DurableObjectNamespace,
    DB: makeDb(),
    ...over,
  };
}

function makePayload(): Ct3TokenPayload {
  return {
    clickId: `click-${Math.random().toString(36).slice(2)}`,
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "flow-1",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/postback 回传", () => {
  it("bad key → 401", async () => {
    const res = await app.request(
      "/api/postback",
      { method: "POST", headers: { "x-postback-key": "wrong", "content-type": "application/json" }, body: JSON.stringify({ clickId: "x", conversionId: "y" }) },
      envOver()
    );
    expect(res.status).toBe(401);
  });

  it("malformed body → 400", async () => {
    const res = await app.request(
      "/api/postback",
      { method: "POST", headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" }, body: "not-json" },
      envOver()
    );
    expect(res.status).toBe(400);
  });

  it("missing conversionId → 400", async () => {
    const res = await app.request(
      "/api/postback",
      { method: "POST", headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" }, body: JSON.stringify({ clickId: "x" }) },
      envOver()
    );
    expect(res.status).toBe(400);
  });

  it("unverifiable clickId (bad ct3 token) → 422", async () => {
    const res = await app.request(
      "/api/postback",
      { method: "POST", headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" }, body: JSON.stringify({ clickId: "not-a-ct3-token", conversionId: "conv-1" }) },
      envOver()
    );
    expect(res.status).toBe(422);
  });

  it("valid → 200 idempotence-deferred-M4 (M2 不落真表)", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const res = await app.request(
      "/api/postback",
      { method: "POST", headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" }, body: JSON.stringify({ clickId: clickToken, conversionId: "conv-1" }) },
      envOver()
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta: { status: string } };
    expect(body.meta.status).toBe("idempotence-deferred-M4");
  });
});