// auth.ts —— 管理侧鉴权：Bearer JWT 校验中间件 + 常量时间凭据比较。
// 挂载点见 src/app.ts：/api/admin/* 全局守卫，仅 /api/admin/auth/login 放行。
import type { MiddlewareHandler } from "hono";
import type { Context } from "hono";

import type { Env } from "../types";
import { verifyJwt, type AdminClaims } from "./jwt";
import { noStore } from "./cache";
import { canAccess, parsePermissions, type AuthObject, type Permissions, type Role } from "./users";

/** 中间件把验签后的 claims 放入 context，供处理器复用（不再二次验签）。 */
const ADMIN_CLAIMS_KEY = "adminClaims";

type ClaimsContext = { get(key: string): unknown; set(key: string, value: unknown): void };

export function adminClaimsOf(c: Context): AdminClaims | null {
  const value = (c as unknown as ClaimsContext).get(ADMIN_CLAIMS_KEY);
  return (value as AdminClaims | undefined) ?? null;
}

/**
 * #486：Campaigns 列表随行返回 Flows 计数前，复用既有权限原语复核「Flows 读取」授权。
 * 未授权必须**不触发**计数 DB 读取、不得得到数值；administrator 与旧 token（无 role）全放行。
 * 仅用于读取类投影；分组 PATCH 等写操作仍服从各自路由的既有授权。
 */
export function mayReadAdminObject(c: Context, object: AuthObject): boolean {
  const claims = adminClaimsOf(c);
  if (!claims) return false;
  const role: Role = claims.role ?? "administrator";
  const permissions: Permissions = parsePermissions(JSON.stringify(claims.permissions ?? {}));
  return canAccess(role, permissions, object, "read");
}

/** #70：/api/admin/<segment>/... → 权限对象。未映射的段对 member 一律 403（fail-closed）。 */
const OBJECT_BY_SEGMENT: Record<string, AuthObject | undefined> = {
  offers: "offers",
  campaigns: "campaigns",
  flows: "flows",
  landings: "landings",
  domains: "domains",
  sources: "sources",
  networks: "networks",
  groups: "groups",
  reports: "reports",
  exports: "reports",
  conversions: "reports",
  clicks: "reports",
  analytics: "reports",
  rollup: "reports",
  cost: "reports",
  settings: "settings",
  users: "settings",
  archive: "maintenance",
  maintenance: "maintenance",
};

function adminSegment(path: string): string {
  const rest = path.startsWith("/api/admin/") ? path.slice("/api/admin/".length) : path;
  return rest.split(/[/?]/)[0] ?? "";
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : null;
}

/** 常量时间字符串比较：用于用户名/密码，避免逐字符短路泄露。 */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  const n = Math.max(ea.length, eb.length);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < n; i++) diff |= (ea[i % ea.length] ?? 0) ^ (eb[i % eb.length] ?? 0);
  return diff === 0;
}

export const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  noStore(c);
  // 登录端点自身放行（它负责换取 token）；其余 /api/admin/* 一律要求有效 JWT。
  if (c.req.path === "/api/admin/auth/login") return next();

  const token = bearerToken(c.req.header("authorization"));
  if (!token) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  const secret = c.env.ADMIN_JWT_SECRET;
  if (!secret || secret.length < 32) {
    return c.json({ ok: false, status: 500, error: "ADMIN_JWT_SECRET missing or too short" }, 500);
  }

  const claims = await verifyJwt(token, secret);
  if (!claims) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  // #70：对象级权限。旧 token 无 role 视为 administrator（向后兼容）。
  const role = claims.role ?? "administrator";
  // #486：投影读取权复核复用同一份验签结果，不重复验签。
  (c as unknown as ClaimsContext).set(ADMIN_CLAIMS_KEY, claims);
  if (role !== "administrator") {
    const segment = adminSegment(c.req.path);
    if (segment !== "auth") {
      // #70：用户管理仅管理员；其余段按对象权限（未映射段 fail-closed）。
      if (segment === "users") return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
      const object = OBJECT_BY_SEGMENT[segment];
      const action = ["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase()) ? "read" : "write";
      const permissions = parsePermissions(JSON.stringify(claims.permissions ?? {}));
      if (!object || !canAccess(role, permissions, object, action)) {
        return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
      }
    }
  }

  await next();
};
