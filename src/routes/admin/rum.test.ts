// routes/admin/rum.test.ts —— #1195 D9 F3 GET /api/admin/rum/summary：requireAdmin 冒烟 + 聚合形状。
import { beforeAll, describe, expect, it, vi } from "vitest";

import { app } from "../../app";
import { signJwt } from "../../lib/jwt";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

function ripplingQuery() {
  return vi.fn(async () => ({
    data: [
      { metric: "LCP", value: 1000, path: "/" },
      { metric: "LCP", value: 2600, path: "/" },
      { metric: "INP", value: 90, path: "/login" },
      { metric: "CLS", value: 0.05, path: "/" },
    ],
  }));
}

describe("GET /api/admin/rum/summary", () => {
  it("匿名 → 401（requireAdmin 守卫）", async () => {
    const r = await app.request("/api/admin/rum/summary", {}, {
      ADMIN_JWT_SECRET: SECRET,
      ANALYTICS_SQL: { query: vi.fn() },
    } as any);
    expect(r.status).toBe(401);
  });

  it("授权 → 200 {ok,metrics:{n,mean,p75,p90,p95,good,goodRatio},topPaths}", async () => {
    const query = ripplingQuery();
    const env = { ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "production", ANALYTICS_SQL: { query } } as any;
    const r = await app.request("/api/admin/rum/summary", AUTH, env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.windowMs).toBe(24 * 3600_000);
    expect(body.metrics).toBeInstanceOf(Array);
    const byId = new Map((body.metrics as any[]).map((m) => [m.metric, m]));
    expect(byId.get("LCP").n).toBe(2);
    expect(byId.get("LCP").goodRatio).toBe(0.5);
    expect(byId.get("INP").goodRatio).toBe(1);
    expect(byId.get("CLS").goodRatio).toBe(1);
    // FCP/TTFB 无样本 → 不出现
    expect(byId.has("FCP")).toBe(false);
    expect(body.topPaths).toBeInstanceOf(Array);
  });

  it("?hours=168 覆盖默认窗口", async () => {
    const query = ripplingQuery();
    const env = { ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "production", ANALYTICS_SQL: { query } } as any;
    const r = await app.request("/api/admin/rum/summary?hours=168", AUTH, env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.windowMs).toBe(168 * 3600_000);
  });

  it("env RUM_SUMMARY_WINDOW_HOURS 可调默认窗口", async () => {
    const query = ripplingQuery();
    const env = {
      ADMIN_JWT_SECRET: SECRET,
      ENVIRONMENT: "production",
      RUM_SUMMARY_WINDOW_HOURS: "72",
      ANALYTICS_SQL: { query },
    } as any;
    const r = await app.request("/api/admin/rum/summary", AUTH, env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.windowMs).toBe(72 * 3600_000);
  });

  it("AE 查询失败 → 503 {ok:false}（不伪造空数据）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("ae down"));
    const env = { ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "production", ANALYTICS_SQL: { query } } as any;
    const r = await app.request("/api/admin/rum/summary", AUTH, env);
    expect(r.status).toBe(503);
    const body = (await r.json()) as any;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("rum_aggregate_unavailable");
  });
});
