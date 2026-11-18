// auth.ts —— 管理侧鉴权：Bearer JWT 校验中间件 + 常量时间凭据比较。
// 挂载点见 src/app.ts：/api/admin/* 全局守卫，仅 /api/admin/auth/login 放行。
import type { MiddlewareHandler } from "hono";

import type { Env } from "../types";
import { verifyJwt } from "./jwt";
import { noStore } from "./cache";
import { canAccess, parsePermissions, type AuthObject } from "./users";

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
