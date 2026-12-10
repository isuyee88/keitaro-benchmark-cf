// src/lib/api-key-auth.ts —— 对外只读 REST API 鉴权（D6 F4，#1192）。
//
// 安全纪律：
//   - 密钥**只存 SHA-256 哈希**（key_hash），绝不存明文；生成后明文仅此一次返回给创建者。
//   - 只开放最小只读 scope：`read:overview`（见 migration user_api_keys.scope CHECK，fail-closed）。
//   - 不暴露任何 admin / 敏感字段；被撤销或已过期的 key 一律 401。
//   - 鉴权按 "SHA-256(bearer token) == key_hash" 反查，天然常量时间可比（单向哈希）。
import type { MiddlewareHandler } from "hono";

import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { bearerToken } from "./auth";
import { noStore } from "./cache";

export const API_KEY_PREFIX = "trk_live_";
/** 当前唯一开放的最小只读 scope；只接受这一个值（fail-closed）。 */
export const API_KEY_SCOPE_READ_OVERVIEW = "read:overview";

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
 * 外部只读端点鉴权中间件：校验 `Authorization: Bearer <api-key>`，
 * 且该 key 未撤销、未过期、具备所需 scope。缺 key / 无效 / 撤销 / 过期 → 401；scope 不符 → 403。
 */
export function requireApiKey(requiredScope: string): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    noStore(c);
    const token = bearerToken(c.req.header("authorization"));
    if (!token) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);

    const keyHash = await hashApiKey(token);
    try {
      const row = await queryOne<ApiKeyRow>(
        c.env.DB,
        `SELECT id, name, scope, key_prefix, created_by, created_at, last_used_at, expires_at, revoked_at
         FROM external_api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
        [keyHash],
      );
      // 未命中 / 已撤销 → 一律 401（不区分，避免枚举探测）。
      if (!row) return c.json({ ok: false, status: 401, error: "unauthorized" }, 401);
      if (row.expires_at && row.expires_at <= new Date().toISOString())
        return c.json({ ok: false, status: 401, error: "key expired" }, 401);
      if (row.scope !== requiredScope) return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
    } catch {
      return c.json({ ok: false, status: 503, error: "auth unavailable" }, 503);
    }

    await next();
  };
}
