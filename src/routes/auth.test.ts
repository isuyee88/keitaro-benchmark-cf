// auth.test.ts —— 登录端点 + /api/admin/* 守卫（401/429/500 分支）。
import { describe, it, expect, vi } from "vitest";

import { app } from "../app";
import { signJwt, verifyJwt } from "../lib/jwt";

const SECRET = "test-admin-secret-0123456789abcdef";
const USER = "admin";
const PASS = "correct-horse";

function env(over: Record<string, unknown> = {}) {
  return {
    ADMIN_USERNAME: USER,
    ADMIN_PASSWORD: PASS,
    ADMIN_JWT_SECRET: SECRET,
    ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    ...over,
  } as any;
}

function login(body: unknown, e = env()) {
  return app.request(
    "/api/admin/auth/login",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    e,
  );
}

describe("POST /api/admin/auth/login", () => {
  it.each([{ body: null }, { body: [] }, { body: "credentials" }, { body: 42 }])(
    "non-object JSON body $body returns 400",
    async ({ body }) => {
      expect((await login(body)).status).toBe(400);
    },
  );

  it("正确凭据 → 200 + 可验证 token", async () => {
    const r = await login({ username: USER, password: PASS });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { ok: boolean; token: string; expires_in: number; token_type: string };
    expect(body.ok).toBe(true);
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBeGreaterThan(0);
    const claims = await verifyJwt(body.token, SECRET);
    expect(claims?.sub).toBe(USER);
  });

  it("错误口令/用户名 → 401（同形响应）", async () => {
    expect((await login({ username: USER, password: "nope" })).status).toBe(401);
    expect((await login({ username: "root", password: PASS })).status).toBe(401);
  });

  it("坏 JSON / 缺字段 → 400", async () => {
    const bad = await app.request(
      "/api/admin/auth/login",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{" },
      env(),
    );
    expect(bad.status).toBe(400);
    expect((await login({ username: USER })).status).toBe(400);
  });

  it("限流命中 → 429 + Retry-After", async () => {
    const e = env({ ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } });
    const r = await login({ username: USER, password: PASS }, e);
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
  });

  it("配置缺失 → 500（fail-closed，不退化为空口令）", async () => {
    const e = env({ ADMIN_PASSWORD: "" });
    expect((await login({ username: USER, password: "" }, e)).status).toBe(500);
  });

  it("JWT secret 过短（<32）→ 500", async () => {
    const e = env({ ADMIN_JWT_SECRET: "short" });
    expect((await login({ username: USER, password: PASS }, e)).status).toBe(500);
  });
});

describe("/api/admin/* guard", () => {
  it.each(["bnVsbA.e30.AA", "eyJhbGciOiJIUzI1NiJ9.e30.%"])("malformed token %s returns 401", async (token) => {
    const response = await app.request("/api/admin/auth/me", { headers: { authorization: `Bearer ${token}` } }, env());
    expect(response.status).toBe(401);
  });

  it("无 token → 401；坏 token → 401；有效 token → 放行到路由", async () => {
    const e = env({ ANALYTICS_SQL: { query: vi.fn().mockResolvedValue({ data: [] }) } });
    expect((await app.request("/api/admin/clicks", {}, e)).status).toBe(401);
    expect((await app.request("/api/admin/clicks", { headers: { authorization: "Bearer nope" } }, e)).status).toBe(401);

    const { token } = await signJwt(USER, SECRET);
    const ok = await app.request("/api/admin/clicks", { headers: { authorization: `Bearer ${token}` } }, e);
    expect(ok.status).toBe(200);
  });

  it("登录端点不受守卫影响（无 token 也能访问）", async () => {
    // 已由上面 login 用例覆盖：无 Authorization 仍返回 200/401 而非守卫 401。
    const r = await login({ username: USER, password: PASS });
    expect(r.status).toBe(200);
  });

  it("auth 下其他路径不在放行名单 → 401（防止未来加 /me 时裸奔）", async () => {
    const e = env({ ANALYTICS_SQL: { query: vi.fn() } });
    expect((await app.request("/api/admin/auth/me", {}, e)).status).toBe(401);
  });

  it("/api/admin/auth/me 有效 token → 返回 sub/iat/exp（服务端验签，不只本地 exp）", async () => {
    const { token } = await signJwt(USER, SECRET);
    const r = await app.request("/api/admin/auth/me", { headers: { authorization: `Bearer ${token}` } }, env());
    expect(r.status).toBe(200);
    const body = (await r.json()) as { ok: boolean; sub: string; iat: number; exp: number };
    expect(body.ok).toBe(true);
    expect(body.sub).toBe(USER);
    expect(body.exp).toBeGreaterThan(body.iat);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});
