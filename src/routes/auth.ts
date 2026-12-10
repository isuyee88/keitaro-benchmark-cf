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

interface LoginBody {
  username?: unknown;
  password?: unknown;
}

auth.post("/login", async (c) => {
  const env = c.env;

  // 1) 登录限流（防爆破）：按客户端 IP 分桶，避免单点打满后把管理员一起锁死。
  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const rl = await env.ADMIN_RATE_LIMITER.limit({ key: `admin-login:${ip}` });
  if (!rl.success) {
    c.header("Retry-After", "60");
    return c.json({ ok: false, status: 429, error: "rate limited" }, 429);
  }

  // 2) JWT secret 必须存在；env 凭据仅在没有活跃 administrator（旧单管理员回退）时需要。
  if (!env.ADMIN_JWT_SECRET || env.ADMIN_JWT_SECRET.length < 32) {
    return c.json({ ok: false, status: 500, error: "admin auth not configured" }, 500);
  }
  const hasAdmins = env.DB ? (await countAdministrators(env.DB)) > 0 : false;
  // 没有活跃 administrator（旧单管理员回退）时，env 凭据必须配置，否则 fail-closed 500（在解析 body 前判定）。
  if (!hasAdmins && (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD)) {
    return c.json({ ok: false, status: 500, error: "admin auth not configured" }, 500);
  }

  let body: LoginBody;
  try {
    body = (await c.req.json()) as LoginBody;
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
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
    return c.json({ ok: false, status: 400, error: "username/password required" }, 400);
  }

  // 3) 账号来源：存在活跃 administrator 时 users 表优先；没有时回退 env 凭据（常量时间比较，不短路）。
  if (hasAdmins) {
    const user = await findUserByUsername(env.DB, body.username);
    const passwordOk = user ? await verifyPassword(body.password, user.password_hash) : false;
    if (!user || !passwordOk) {
      await writeAuditLogs(c, [
        {
          category: "auth",
          entityType: "user",
          entityId: user ? String(user.id) : body.username,
          action: "auth.login.failed",
          method: "POST",
          url: "/api/admin/auth/login",
          status: 401,
          error: "invalid credentials",
          metadata: JSON.stringify({
            username: body.username,
            ip,
            source: "users_table",
            userFound: Boolean(user),
          }),
        },
      ]);
      return c.json({ ok: false, status: 401, error: "invalid credentials" }, 401);
    }
    const { token, expiresIn } = await signJwt(user.username, env.ADMIN_JWT_SECRET, Date.now(), {
      role: user.role,
      permissions: parsePermissions(user.permissions) as Record<string, string[]>,
      // #666 A3：登录签发当前 token_version；后续吊销比对基于它。
      tokenVersion: user.token_version,
    });
    await writeAuditLogs(c, [
      {
        category: "auth",
        entityType: "user",
        entityId: String(user.id),
        action: "auth.login.success",
        method: "POST",
        url: "/api/admin/auth/login",
        status: 200,
        metadata: JSON.stringify({
          username: user.username,
          role: user.role,
          ip,
          source: "users_table",
        }),
      },
    ]);
    return c.json({
      ok: true,
      token,
      token_type: "Bearer",
      expires_in: expiresIn,
      role: user.role,
      // #680：前端续期判断依据。
      token_version: user.token_version,
    });
  }

  const userOk = safeEqual(body.username, env.ADMIN_USERNAME);
  const passOk = safeEqual(body.password, env.ADMIN_PASSWORD);
  if (!userOk || !passOk) {
    await writeAuditLogs(c, [
      {
        category: "auth",
        entityType: "user",
        entityId: body.username,
        action: "auth.login.failed",
        method: "POST",
        url: "/api/admin/auth/login",
        status: 401,
        error: "invalid credentials",
        metadata: JSON.stringify({
          username: body.username,
          ip,
          source: "env_admin",
        }),
      },
    ]);
    return c.json({ ok: false, status: 401, error: "invalid credentials" }, 401);
  }

  const { token, expiresIn } = await signJwt(env.ADMIN_USERNAME, env.ADMIN_JWT_SECRET, Date.now(), {
    role: "administrator",
  });
  await writeAuditLogs(c, [
    {
      category: "auth",
      entityType: "user",
      entityId: env.ADMIN_USERNAME,
      action: "auth.login.success",
      method: "POST",
      url: "/api/admin/auth/login",
      status: 200,
      metadata: JSON.stringify({
        username: env.ADMIN_USERNAME,
        role: "administrator",
        ip,
        source: "env_admin",
      }),
    },
  ]);
  return c.json({ ok: true, token, token_type: "Bearer", expires_in: expiresIn, role: "administrator" });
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
