// auth.ts（route）—— POST /api/admin/auth/login：管理员凭据 → JWT。
// 安全：限流 → 结构校验 → 常量时间凭据比较 → HS256 签发（12h）。
// 凭据来自 secrets（本地 .dev.vars / 生产 wrangler secret）；缺失时 fail-closed 500。
import { Hono } from "hono";

import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { bearerToken, safeEqual } from "../lib/auth";
import { writeAuditLogs } from "../lib/admin-logs";
import { signJwt, verifyJwt } from "../lib/jwt";
import { countAdministrators, findUserByUsername, parsePermissions, verifyPassword } from "../lib/users";

export const auth = new Hono<{ Bindings: Env }>();

import type { Context } from "hono";

interface LoginBody {
  username?: unknown;
  password?: unknown;
}

type AuthContext = Context<{ Bindings: Env }>;

async function parseLoginCredentials(
  c: AuthContext,
): Promise<{ ok: true; username: string; password: string } | { ok: false; response: Response }> {
  let body: LoginBody;
  try {
    body = (await c.req.json()) as LoginBody;
  } catch {
    return { ok: false, response: c.json({ ok: false, status: 400, error: "JSON body required" }, 400) };
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    typeof body.username !== "string" ||
    typeof body.password !== "string" ||
    !body.username ||
    !body.password
  ) {
    return { ok: false, response: c.json({ ok: false, status: 400, error: "username/password required" }, 400) };
  }
  return { ok: true, username: body.username, password: body.password };
}

async function writeLoginAudit(
  c: AuthContext,
  opts: { entityId: string; ok: boolean; metadata: Record<string, unknown> },
): Promise<void> {
  await writeAuditLogs(c, [
    {
      category: "auth",
      entityType: "user",
      entityId: opts.entityId,
      action: opts.ok ? "auth.login.success" : "auth.login.failed",
      method: "POST",
      url: "/api/admin/auth/login",
      status: opts.ok ? 200 : 401,
      ...(opts.ok ? {} : { error: "invalid credentials" }),
      metadata: JSON.stringify(opts.metadata),
    },
  ]);
}

async function loginWithUsersTable(
  c: AuthContext,
  username: string,
  password: string,
  ip: string,
  secret: string,
): Promise<Response> {
  const user = await findUserByUsername(c.env.DB, username);
  const passwordOk = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user || !passwordOk) {
    await writeLoginAudit(c, {
      entityId: user ? String(user.id) : username,
      ok: false,
      metadata: { username, ip, source: "users_table", userFound: Boolean(user) },
    });
    return c.json({ ok: false, status: 401, error: "invalid credentials" }, 401);
  }
  const { token, expiresIn } = await signJwt(user.username, secret, Date.now(), {
    role: user.role,
    permissions: parsePermissions(user.permissions) as Record<string, string[]>,
    tokenVersion: user.token_version,
  });
  await writeLoginAudit(c, {
    entityId: String(user.id),
    ok: true,
    metadata: { username: user.username, role: user.role, ip, source: "users_table" },
  });
  return c.json({
    ok: true,
    token,
    token_type: "Bearer",
    expires_in: expiresIn,
    role: user.role,
    token_version: user.token_version,
  });
}

async function loginWithEnvAdmin(
  c: AuthContext,
  username: string,
  password: string,
  ip: string,
  secret: string,
): Promise<Response> {
  const userOk = safeEqual(username, c.env.ADMIN_USERNAME!);
  const passOk = safeEqual(password, c.env.ADMIN_PASSWORD!);
  if (!userOk || !passOk) {
    await writeLoginAudit(c, {
      entityId: username,
      ok: false,
      metadata: { username, ip, source: "env_admin" },
    });
    return c.json({ ok: false, status: 401, error: "invalid credentials" }, 401);
  }
  const adminUser = c.env.ADMIN_USERNAME!;
  const { token, expiresIn } = await signJwt(adminUser, secret, Date.now(), { role: "administrator" });
  await writeLoginAudit(c, {
    entityId: adminUser,
    ok: true,
    metadata: { username: adminUser, role: "administrator", ip, source: "env_admin" },
  });
  return c.json({ ok: true, token, token_type: "Bearer", expires_in: expiresIn, role: "administrator" });
}

auth.post("/login", async (c) => {
  const env = c.env;
  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const rl = await env.ADMIN_RATE_LIMITER.limit({ key: `admin-login:${ip}` });
  if (!rl.success) {
    c.header("Retry-After", "60");
    return c.json({ ok: false, status: 429, error: "rate limited" }, 429);
  }
  if (!env.ADMIN_JWT_SECRET || env.ADMIN_JWT_SECRET.length < 32) {
    return c.json({ ok: false, status: 500, error: "admin auth not configured" }, 500);
  }
  const hasAdmins = env.DB ? (await countAdministrators(env.DB)) > 0 : false;
  if (!hasAdmins && (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD)) {
    return c.json({ ok: false, status: 500, error: "admin auth not configured" }, 500);
  }
  const parsed = await parseLoginCredentials(c);
  if (!parsed.ok) return parsed.response;
  return hasAdmins
    ? loginWithUsersTable(c, parsed.username, parsed.password, ip, env.ADMIN_JWT_SECRET)
    : loginWithEnvAdmin(c, parsed.username, parsed.password, ip, env.ADMIN_JWT_SECRET);
});

// 会话自检：前端设置页用它确认服务端仍认可当前 token（而不只是本地有字符串）。
// 守卫已先验一次；这里再验一次是为了拿到 claims 返回给前端（无网络往返，成本可忽略）。
auth.get("/me", async (c) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!token) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  const secret = c.env.ADMIN_JWT_SECRET;
  if (!secret || secret.length < 32) {
    return c.json({ ok: false, status: 500, error: "ADMIN_JWT_SECRET missing or too short" }, 500);
  }

  const claims = await verifyJwt(token, secret);
  if (!claims) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  return c.json({
    ok: true,
    sub: claims.sub,
    iat: claims.iat,
    exp: claims.exp,
    role: claims.role ?? "administrator",
    permissions: claims.permissions ?? {},
    // #680：前端据此在到期前静默续期；#666 A3：服务端吊销后 /me 也 401。
    token_version: claims.token_version,
  });
});

// #680：静默续期 —— 凭有效且未吊销的会话令牌换取新令牌（刷新窗口不拉长超时，只平滑动窗口）。
// 受 requireAdmin（login 之外 /api/admin/* 全守卫）保护；启用前与吊销语义正交：
// 吊销后（token_version 不等）requireAdmin 先 401，refresh 不会放行。
auth.post("/refresh", async (c) => {
  const env = c.env;
  const token = bearerToken(c.req.header("authorization"));
  if (!token) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);
  // 与 login 同限流缓冲（防续期端点被成对打爆）。
  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const rl = await env.ADMIN_RATE_LIMITER.limit({ key: `admin-refresh:${ip}` });
  if (!rl.success) return c.json({ ok: false, status: 429, error: "rate limited" }, 429);
  if (!env.ADMIN_JWT_SECRET || env.ADMIN_JWT_SECRET.length < 32)
    return c.json({ ok: false, status: 500, error: "admin auth not configured" }, 500);

  const claims = await verifyJwt(token, env.ADMIN_JWT_SECRET);
  // requireAdmin 已保证吊销比对通过；这里再验声明过期与结构。
  if (!claims) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  // 旧 token（无 token_version）不允许刷新：换发必须携带版本语义，否则会绕过吊销增强。
  if (claims.token_version === undefined)
    return c.json({ ok: false, status: 401, error: "token refresh not available for legacy session" }, 401);

  // 重新从头部取当前 token_version 并重签（sub/role/permissions 沿用 claims，刷新不重复凭据输入）。
  const version = await queryOne<{ token_version: number }>(
    env.DB,
    "SELECT token_version FROM users WHERE username = ? AND archived_at IS NULL",
    [claims.sub],
  );
  if (!version || version.token_version !== claims.token_version) {
    return c.json({ ok: false, status: 401, error: "session revoked" }, 401);
  }

  const { token: nextToken, expiresIn } = await signJwt(claims.sub, env.ADMIN_JWT_SECRET, Date.now(), {
    role: claims.role,
    permissions: claims.permissions,
    tokenVersion: version.token_version,
  });
  return c.json({
    ok: true,
    token: nextToken,
    token_type: "Bearer",
    expires_in: expiresIn,
    token_version: version.token_version,
  });
});
