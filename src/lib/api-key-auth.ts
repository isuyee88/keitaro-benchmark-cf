// src/lib/api-key-auth.ts —— 最小权限多作用域 Service API Key 鉴权（兼容存量 external_api_keys）。
//
// 安全纪律：
//   - 密钥**只存 SHA-256 哈希**（key_hash），绝不存明文；生成后明文仅此一次返回给创建者。
//   - Fail-closed 作用域白名单：仅接受 SERVICE_API_SCOPES 中声明的作用域，未知 scope 一律拒绝。
//   - 不暴露任何 admin / 敏感字段；缺 key / 无效 / 已撤销 / 已过期一律 401 且附 Cache-Control: no-store。
//   - 鉴权按 "SHA-256(bearer token) == key_hash" 反查，先查 service_api_keys，未命中回退 external_api_keys。
import type { Context, MiddlewareHandler } from "hono";

import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { bearerToken } from "./auth";
import { noStore } from "./cache";

export const API_KEY_PREFIX = "trk_live_";
/** 存量最小只读 scope；保留常量导出以兼容 /api/v1/overview 等调用方。 */
export const API_KEY_SCOPE_READ_OVERVIEW = "read:overview";

export const SERVICE_API_SCOPES = [
  "read:overview",
  "agent:read",
  "agent:operate",
  "agent:delete",
  "emdash:bridge",
] as const;

export type ServiceApiScope = (typeof SERVICE_API_SCOPES)[number];

const SERVICE_API_SCOPE_SET: ReadonlySet<string> = new Set(SERVICE_API_SCOPES);

export function isServiceApiScope(value: unknown): value is ServiceApiScope {
  return typeof value === "string" && SERVICE_API_SCOPE_SET.has(value);
}

export interface ApiKeyPrincipal {
  id: string;
  name: string;
  scope: ServiceApiScope;
  source: "service" | "legacy";
}

const API_KEY_PRINCIPAL_KEY = "apiKeyPrincipal";

type PrincipalContext = { get(key: string): unknown; set(key: string, value: unknown): void };

export function apiKeyPrincipalOf(c: Context): ApiKeyPrincipal | null {
  const value = (c as unknown as PrincipalContext).get(API_KEY_PRINCIPAL_KEY);
  return (value as ApiKeyPrincipal | undefined) ?? null;
}

export interface GeneratedApiKey {
  /** 返回给创建者的完整明文密钥（仅此一次，之后只能哈希比对）。 */
  token: string;
  /** 仅展示用前缀（trk_live_…），不可用于鉴权。 */
  keyPrefix: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  scope: string;
  key_prefix: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** SHA-256(token) 的 64 位小写十六进制哈希；持久化用，绝不存明文。 */
export async function hashApiKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

/** 生成 256 位随机密钥；明文仅在本函数产生一次，调用方负责只落库哈希。 */
export function generateApiKey(): GeneratedApiKey {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = `${API_KEY_PREFIX}${toHex(bytes)}`;
  return { token, keyPrefix: token.slice(0, API_KEY_PREFIX.length + 10) };
}

/**
 * 外部 / 服务间端点鉴权中间件：校验 `Authorization: Bearer <api-key>`，
 * 优先查 service_api_keys，未命中回退 external_api_keys（兼容存量 read:overview 密钥）。
 * 缺 key / 无效 / 撤销 / 过期 → 401；scope 非法或不符 → 403；DB 故障 → 503。
 */
export function requireApiKey(
  requiredScope: ServiceApiScope | readonly ServiceApiScope[],
): MiddlewareHandler<{ Bindings: Env }> {
  const allowedScopes: readonly ServiceApiScope[] = Array.isArray(requiredScope) ? requiredScope : [requiredScope];
  if (allowedScopes.length === 0) {
    throw new Error("requireApiKey requires at least one ServiceApiScope");
  }
  for (const s of allowedScopes) {
    if (!isServiceApiScope(s)) {
      throw new Error(`requireApiKey received invalid ServiceApiScope: ${String(s)}`);
    }
  }

  return async (c, next) => {
    noStore(c);
    const token = bearerToken(c.req.header("authorization"));
    if (!token) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

    const keyHash = await hashApiKey(token);
    let row: ApiKeyRow | null;
    let source: "service" | "legacy" = "service";

    try {
      row = await queryOne<ApiKeyRow>(
        c.env.DB,
        `SELECT id, name, scope, key_prefix, created_by, created_at, last_used_at, expires_at, revoked_at
         FROM service_api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
        [keyHash],
      );
      if (!row) {
        row = await queryOne<ApiKeyRow>(
          c.env.DB,
          `SELECT id, name, scope, key_prefix, created_by, created_at, last_used_at, expires_at, revoked_at
           FROM external_api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
          [keyHash],
        );
        source = "legacy";
      }
    } catch {
      return c.json({ ok: false, status: 503, error: "auth unavailable" }, 503);
    }

    // 未命中 / 已撤销 → 一律 401（不区分，避免枚举探测）。
    if (!row) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);
    if (row.expires_at && row.expires_at <= new Date().toISOString())
      return c.json({ ok: false, status: 401, error: "key expired" }, 401);
    if (!isServiceApiScope(row.scope) || !allowedScopes.includes(row.scope))
      return c.json({ ok: false, status: 403, error: "forbidden" }, 403);

    const principal: ApiKeyPrincipal = {
      id: row.id,
      name: row.name,
      scope: row.scope,
      source,
    };
    (c as unknown as PrincipalContext).set(API_KEY_PRINCIPAL_KEY, principal);

    await next();
  };
}
