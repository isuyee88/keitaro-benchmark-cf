// auth.ts —— 管理侧鉴权：Bearer JWT 校验中间件 + 常量时间凭据比较。
// 挂载点见 src/app.ts：/api/admin/* 全局守卫，仅 /api/admin/auth/login 放行。
import type { MiddlewareHandler } from "hono";
import type { Context } from "hono";

import type { Env } from "../types";
import { queryOne } from "../infra/db";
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

/** #1746 E-3：特权管理员判定一律 fail-closed，缺 role 时绝不默认提权为 administrator。 */
export function isAdministratorClaims(claims: AdminClaims | null | undefined): boolean {
  return claims?.role === "administrator";
}

/**
 * #1746 E-10：审计操作者身份单一提取入口（优先复用 requireAdmin 写入的 context claims，
 * 避免路由重复 WebCrypto verifyJwt；仅在无中间件的隔离单测中回退验签）。
 */
export async function auditActorOf(
  c: {
    req: { header(name: string): string | undefined };
    env: Pick<Env, "ADMIN_JWT_SECRET">;
    get?: (k: string) => unknown;
  },
  fallback = "unknown",
): Promise<string> {
  const fromCtx = typeof c.get === "function" ? adminClaimsOf(c as unknown as Context)?.sub?.trim() : "";
  if (fromCtx) return fromCtx;
  const token = bearerToken(c.req.header("authorization"));
  const secret = c.env.ADMIN_JWT_SECRET;
  if (!token || !secret) return fallback;
  const claims = await verifyJwt(token, secret);
  return claims?.sub?.trim() || fallback;
}

/** #665 P4：诊断端点按管理员身份（sub + 回退 IP）分 key 限流，避免单一全局 key 互相挤占。 */
export function adminRateLimitKey(c: Context, scope: string): string {
  const sub = adminClaimsOf(c)?.sub?.trim();
  const actor = sub || c.req.header("cf-connecting-ip")?.trim() || "anon";
  return `${scope}:${actor.slice(0, 64)}`;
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
export const OBJECT_BY_SEGMENT: Record<string, AuthObject | undefined> = {
  offers: "offers",
  campaigns: "campaigns",
  flows: "flows",
  landings: "landings",
  domains: "domains",
  sources: "sources",
  networks: "networks",
  groups: "groups",
  report: "reports",
  reports: "reports",
  dashboard: "reports",
  stats: "reports",
  attribution: "reports",
  runtime: "reports",
  bootstrap: "reports",
  notifications: "reports",
  exports: "reports",
  conversions: "reports",
  clicks: "reports",
  analytics: "reports",
  rollup: "reports",
  cost: "reports",
  proposals: "reports",
  rum: "reports",
  settings: "settings",
  users: "settings",
  branding: "settings",
  "alarm-rules": "settings",
  "tracking-links": "campaigns",
  simulate: "campaigns",
  placements: "campaigns",
  "flow-capabilities": "flows",
  integrations: "integrations",
  archive: "maintenance",
  maintenance: "maintenance",
  system: "maintenance",
  metrics: "maintenance",
  logs: "maintenance",
  slo: "maintenance",
  "ip-dbs": "maintenance",
};

export function adminSegment(path: string): string {
  if (path === "/api/report" || path.startsWith("/api/report/")) return "report";
  if (path === "/api/dashboard" || path.startsWith("/api/dashboard/")) return "dashboard";
  if (path === "/api/stats" || path.startsWith("/api/stats/")) return "stats";
  if (path === "/api/attribution" || path.startsWith("/api/attribution/")) return "attribution";
  if (path === "/api/runtime" || path.startsWith("/api/runtime/")) return "runtime";
  const rest = path.startsWith("/api/admin/") ? path.slice("/api/admin/".length) : path;
  return rest.split(/[/?]/)[0] ?? "";
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : null;
}

/**
 * 常量时间字符串比较：用于用户名/密码，避免逐字符短路泄露。
 * #719 P1 结论（已实测否决原计划）：`crypto.subtle.timingSafeEqual` 是 workers-types 声明的
 * Cloudflare Workers 运行时扩展，但本仓单测跑在 Node 环境（vitest.config.ts：
 * environment: "node"，直接 import src/app 用 app.request()，非 workerd），Node 的
 * WebCrypto 未实现该方法——实测会在本地测试中抛 `timingSafeEqual is not a function`
 * （4 个 auth.test.ts 用例 500）。保留手写实现，避免测试环境与生产运行时行为分裂。
 */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  const n = Math.max(ea.length, eb.length);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < n; i++) diff |= (ea[i % ea.length] ?? 0) ^ (eb[i % eb.length] ?? 0);
  return diff === 0;
}

type AdminCheckError = { status: 401 | 403 | 500 | 503; error: string };

function adminSecretCheck(c: { env: Env }): AdminCheckError | null {
  const secret = c.env.ADMIN_JWT_SECRET;
  if (!secret || secret.length < 32) return { status: 500, error: "ADMIN_JWT_SECRET missing or too short" };
  return null;
}

/** #666 A3：token 带 token_version 时向 D1 读活跃用户当前版本比对；不等/缺失 → 401，DB 不可达 → 503。 */
async function revokedSessionCheck(
  c: Context<{ Bindings: Env }>,
  claims: { token_version?: number; sub: string },
): Promise<AdminCheckError | null> {
  if (claims.token_version === undefined) return null;
  try {
    const version = await queryOne<{ token_version: number }>(
      c.env.DB,
      "SELECT token_version FROM users WHERE username = ? AND archived_at IS NULL",
      [claims.sub],
    );
    return !version || version.token_version !== claims.token_version
      ? { status: 401, error: "session revoked" }
      : null;
  } catch {
    return { status: 503, error: "auth unavailable" };
  }
}

/** #70 对象级权限：非 administrator → 用户管理/隐私/API-keys 仅管理员；其余段按对象权限（未映射 fail-closed）。 */
function roleAccessError(
  c: Context<{ Bindings: Env }>,
  claims: { role?: "administrator" | "member"; permissions?: unknown },
): AdminCheckError | null {
  const role = claims.role ?? "administrator";
  if (role === "administrator") return null;
  const segment = adminSegment(c.req.path);
  if (segment === "auth") return null;
  if (segment === "users" || segment === "privacy" || segment === "api-keys")
    return { status: 403, error: "forbidden" };
  const object = OBJECT_BY_SEGMENT[segment];
  const action = ["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase()) ? "read" : "write";
  const permissions = parsePermissions(JSON.stringify(claims.permissions ?? {}));
  if (!object || !canAccess(role, permissions, object, action)) return { status: 403, error: "forbidden" };
  return null;
}

export const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  noStore(c);
  // 登录端点自身放行（它负责换取 token）；其余 /api/admin/* 一律要求有效 JWT。
  if (c.req.path === "/api/admin/auth/login") return next();

  const token = bearerToken(c.req.header("authorization"));
  if (!token) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  const secretError = adminSecretCheck(c);
  if (secretError) return c.json({ ok: false, ...secretError }, secretError.status);

  const claims = await verifyJwt(token, c.env.ADMIN_JWT_SECRET);
  if (!claims) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

  // #666 A3：吊销比对（旧 token 无 token_version 不读 DB，兼容 & 免热路径；管理流量低频，直接点查可接受）。
  const revoked = await revokedSessionCheck(c, claims as { token_version?: number; sub: string });
  if (revoked) return c.json({ ok: false, ...revoked }, revoked.status);

  // #70：对象级权限。旧 token 无 role 视为 administrator（向后兼容）。
  // #486：投影读取权复核复用同一份验签结果，不重复验签。
  (c as unknown as ClaimsContext).set(ADMIN_CLAIMS_KEY, claims);
  const accessError = roleAccessError(c, claims as { role?: "administrator" | "member"; permissions?: unknown });
  if (accessError) return c.json({ ok: false, ...accessError }, accessError.status);

  // #1607：/api/admin/* 写面限流（非安全方法 POST/PUT/PATCH/DELETE，读方法不消耗写桶）。
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase())) {
    try {
      const rl = await c.env.ADMIN_WRITE_RATE_LIMITER?.limit({ key: adminRateLimitKey(c, "admin-write") });
      if (rl && rl.success !== true) {
        c.header("Retry-After", "60");
        return c.json({ ok: false, status: 429, error: "rate limited" }, 429);
      }
    } catch {
      // 限流器异常或未绑定时 fail-open，避免阻断管理端写操作
    }
  }

  await next();
};
