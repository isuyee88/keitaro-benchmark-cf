// auth.test.ts —— 登录端点 + /api/admin/* 守卫（401/429/500 分支）。
import { describe, it, expect, vi } from "vitest";

import { app } from "../app";
import { signJwt, verifyJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { hashPassword } from "../lib/users";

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

function dbWith({
  users,
  admins,
  user = null,
}: {
  users: number;
  admins: number;
  user?: Record<string, unknown> | null;
}) {
  return {
    prepare(sql: string) {
      const statement = {
        bind: () => statement,
        first: async () => {
          if (sql.includes("COUNT(*)")) return { n: sql.includes("administrator") ? admins : users };
          return user;
        },
      };
      return statement;
    },
  } as any;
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

  it("仅有 member 用户时仍回退 env 管理员凭据", async () => {
    const e = env({ DB: dbWith({ users: 1, admins: 0 }) });
    const r = await login({ username: USER, password: PASS }, e);
    expect(r.status).toBe(200);
  });

  it("存在活跃 administrator 时不再接受 env 凭据", async () => {
    const e = env({ DB: dbWith({ users: 1, admins: 1 }) });
    expect((await login({ username: USER, password: PASS }, e)).status).toBe(401);
  });

  it("users 表中的 administrator 可登录", async () => {
    const password_hash = await hashPassword(PASS);
    const e = env({
      DB: dbWith({
        users: 1,
        admins: 1,
        user: { id: 7, username: "dbadmin", password_hash, role: "administrator", permissions: "{}" },
      }),
    });
    const r = await login({ username: "dbadmin", password: PASS }, e);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { token: string };
    const claims = await verifyJwt(body.token, SECRET);
    expect(claims?.sub).toBe("dbadmin");
    expect(claims?.role).toBe("administrator");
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

// #666 A3：JWT 吊销（token_version）+ #680：refresh 续期。
describe("A3 revocation (token_version) + #680 refresh", () => {
  /** db stub 返回指定活跃用户当前 token_version（无 DB → null）。 */
  function versionDb(currentVersion: number | null, throwDb = false) {
    return {
      prepare(_sql: string) {
        const stmt = {
          bind: () => stmt,
          first: async () => {
            if (throwDb) throw new Error("db down");
            if (currentVersion === null) return null;
            return { token_version: currentVersion };
          },
        };
        return stmt;
      },
    } as any;
  }

  it("登录：签名携带 token_version，响应回传 token_version", async () => {
    const password_hash = await hashPassword(PASS);
    const e = env({
      DB: dbWith({
        users: 1,
        admins: 1,
        user: { id: 1, username: "dbadmin", password_hash, role: "administrator", permissions: "{}", token_version: 3 },
      }),
    });
    const r = await login({ username: "dbadmin", password: PASS }, e);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { token: string; token_version: number };
    expect(body.token_version).toBe(3);
    const claims = await verifyJwt(body.token, SECRET);
    expect(claims?.token_version).toBe(3);
  });

  it("requireAdmin：token_version 与 DB 一致 → 放行；不一致 → 401", async () => {
    const ok = await app.request(
      "/api/admin/auth/me",
      {
        headers: {
          authorization: `Bearer ${(await signJwt(USER, SECRET, Date.now(), { role: "administrator", tokenVersion: 2 })).token}`,
        },
      },
      env({ DB: versionDb(2) }),
    );
    expect(ok.status).toBe(200);

    const stale = await app.request(
      "/api/admin/auth/me",
      {
        headers: {
          authorization: `Bearer ${(await signJwt(USER, SECRET, Date.now(), { role: "administrator", tokenVersion: 2 })).token}`,
        },
      },
      env({ DB: versionDb(3) }), // 吊销后版本被递增
    );
    expect(stale.status).toBe(401);
    expect(((await stale.json()) as { error: string }).error).toBe("session revoked");
  });

  it("requireAdmin：带 token_version 但 DB 不可达 → 503（fail-closed，不误放行）", async () => {
    const r = await app.request(
      "/api/admin/auth/me",
      {
        headers: {
          authorization: `Bearer ${(await signJwt(USER, SECRET, Date.now(), { role: "administrator", tokenVersion: 1 })).token}`,
        },
      },
      env({ DB: versionDb(1, true) }),
    );
    expect(r.status).toBe(503);
  });

  it("refresh：带有效版本 → 200 新 token；吊销后 → 401", async () => {
    const tv2 = (await signJwt(USER, SECRET, Date.now(), { role: "administrator", tokenVersion: 2 })).token;
    const ok = await app.request(
      "/api/admin/auth/refresh",
      { method: "POST", headers: { authorization: `Bearer ${tv2}` } },
      env({ DB: versionDb(2) }),
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { token: string; token_version: number };
    expect(body.token_version).toBe(2);
    expect((await verifyJwt(body.token, SECRET))?.token_version).toBe(2);

    const stale = await app.request(
      "/api/admin/auth/refresh",
      { method: "POST", headers: { authorization: `Bearer ${tv2}` } },
      env({ DB: versionDb(4) }),
    );
    expect(stale.status).toBe(401);
  });

  it("refresh：旧 token（无 token_version）→ 401（不换发绕过吊销）", async () => {
    const legacy = (await signJwt(USER, SECRET)).token;
    const r = await app.request(
      "/api/admin/auth/refresh",
      { method: "POST", headers: { authorization: `Bearer ${legacy}` } },
      env({ DB: versionDb(1) }),
    );
    expect(r.status).toBe(401);
  });

  it("refresh：限流 → 429", async () => {
    const tv = (await signJwt(USER, SECRET, Date.now(), { role: "administrator", tokenVersion: 1 })).token;
    const e = env({ DB: versionDb(1), ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } });
    const r = await app.request(
      "/api/admin/auth/refresh",
      { method: "POST", headers: { authorization: `Bearer ${tv}` } },
      e,
    );
    expect(r.status).toBe(429);
  });
});

describe("F5 auth audit logs (admin_logs)", () => {
  it("writes auth.login.success and auth.login.failed to admin_logs without plaintext password or token", async () => {
    const DB = await createTestD1();
    try {
      const password = "super-secret-password-999";
      const password_hash = await hashPassword(password);
      await DB.prepare(
        "INSERT INTO users (username, password_hash, role, permissions) VALUES (?, ?, 'administrator', '{}')",
      )
        .bind("audit-admin", password_hash)
        .run();

      const e = env({ DB });
      const okRes = await login({ username: "audit-admin", password }, e);
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { token: string };

      const badPass = "wrong-secret-password-111";
      const failRes = await login({ username: "audit-admin", password: badPass }, e);
      expect(failRes.status).toBe(401);

      const rows = (
        await DB.prepare(
          "SELECT category, entity_type, entity_id, action, status, error, metadata FROM admin_logs WHERE category = 'auth' ORDER BY id ASC",
        ).all()
      ).results as Array<Record<string, unknown>>;

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        category: "auth",
        entity_type: "user",
        action: "auth.login.success",
        status: 200,
      });
      expect(rows[1]).toMatchObject({
        category: "auth",
        entity_type: "user",
        action: "auth.login.failed",
        status: 401,
      });
      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain(password);
      expect(serialized).not.toContain(badPass);
      expect(serialized).not.toContain(okBody.token);
      expect(serialized).not.toContain(SECRET);
    } finally {
      DB.close();
    }
  });
});
