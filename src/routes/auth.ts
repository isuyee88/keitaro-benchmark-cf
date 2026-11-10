// auth.ts（route）—— POST /api/admin/auth/login：管理员凭据 → JWT。
// 安全：限流 → 结构校验 → 常量时间凭据比较 → HS256 签发（12h）。
// 凭据来自 secrets（本地 .dev.vars / 生产 wrangler secret）；缺失时 fail-closed 500。
import { Hono } from "hono";

import type { Env } from "../types";
import { bearerToken, safeEqual } from "../lib/auth";
import { signJwt, verifyJwt } from "../lib/jwt";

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

  // 2) 配置完整性：缺 secret / 过短时不要退化成弱口令登录。
  if (!env.ADMIN_JWT_SECRET || env.ADMIN_JWT_SECRET.length < 32 || !env.ADMIN_USERNAME || !env.ADMIN_PASSWORD) {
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

  // 3) 常量时间比较（用户名与口令都过一遍，不短路）。
  const userOk = safeEqual(body.username, env.ADMIN_USERNAME);
  const passOk = safeEqual(body.password, env.ADMIN_PASSWORD);
  if (!userOk || !passOk) {
    return c.json({ ok: false, status: 401, error: "invalid credentials" }, 401);
  }

  const { token, expiresIn } = await signJwt(env.ADMIN_USERNAME, env.ADMIN_JWT_SECRET);
  return c.json({ ok: true, token, token_type: "Bearer", expires_in: expiresIn });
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

  return c.json({ ok: true, sub: claims.sub, iat: claims.iat, exp: claims.exp });
});
