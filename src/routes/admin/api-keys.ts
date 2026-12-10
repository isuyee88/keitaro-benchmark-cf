// src/routes/admin/api-keys.ts —— 管理侧 API 密钥签发 / 列表 / 撤销（受 /api/admin/* requireAdmin 保护）。
// POST   /api/admin/api-keys      → 签发（生成 key+secret 形式 token，DB 只存 SHA-256 哈希，明文仅此一次）
// GET    /api/admin/api-keys      → 列表（不含 token / 哈希）
// DELETE /api/admin/api-keys/:id  → 软撤销（set revoked_at，不物理删除）
import { Hono } from "hono";

import type { Env } from "../../types";
import { executeSql, queryAll } from "../../infra/db";
import { adminClaimsOf } from "../../lib/auth";
import { API_KEY_SCOPE_READ_OVERVIEW, generateApiKey, hashApiKey, type ApiKeyRow } from "../../lib/api-key-auth";

export const apiKeys = new Hono<{ Bindings: Env }>();

const NAME_MAX = 64;

/** 解析签发请求体：仅接受合法 name 与（可选）最小只读 scope。 */
export function parseKeyBody(body: unknown): { name: string; scope: string } | { error: string } {
  if (!body || typeof body !== "object") return { error: "json body required" };
  const { name, scope } = body as { name?: unknown; scope?: unknown };
  if (typeof name !== "string" || name.trim().length === 0 || name.length > NAME_MAX)
    return { error: `name required, 1..${NAME_MAX} chars` };
  const resolvedScope = scope === undefined || scope === null ? API_KEY_SCOPE_READ_OVERVIEW : scope;
  if (resolvedScope !== API_KEY_SCOPE_READ_OVERVIEW) return { error: "scope must be 'read:overview'" };
  return { name: name.trim(), scope: API_KEY_SCOPE_READ_OVERVIEW };
}

apiKeys.post("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "json body required" }, 400);
  }
  const parsed = parseKeyBody(body);
  if ("error" in parsed) return c.json({ ok: false, error: parsed.error }, 400);

  const { token, keyPrefix } = generateApiKey();
  const keyHash = await hashApiKey(token); // 只落库哈希
  const id = crypto.randomUUID();
  const createdBy = adminClaimsOf(c)?.sub ?? "admin";
  const created = new Date().toISOString();

  await executeSql(
    c.env.DB,
    `INSERT INTO external_api_keys (id, name, scope, key_hash, key_prefix, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, parsed.name, parsed.scope, keyHash, keyPrefix, createdBy, created],
  );

  return c.json(
    {
      ok: true,
      key: {
        id,
        name: parsed.name,
        scope: parsed.scope,
        prefix: keyPrefix,
        created_by: createdBy,
        created_at: created,
        revoked_at: null,
        expires_at: null,
      },
      // 明文仅此一次返回；此后只能按哈希验证，库中无明文可泄露。
      token,
    },
    201,
  );
});

apiKeys.get("/", async (c) => {
  const rows = await queryAll<ApiKeyRow>(
    c.env.DB,
    `SELECT id, name, scope, key_prefix, created_by, created_at, last_used_at, expires_at, revoked_at
     FROM external_api_keys ORDER BY created_at DESC LIMIT 100`,
  );
  const now = new Date().toISOString();
  return c.json({
    ok: true,
    keys: rows.map((row) => ({
      id: row.id,
      name: row.name,
      scope: row.scope,
      prefix: row.key_prefix,
      created_by: row.created_by,
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      expires_at: row.expires_at,
      revoked: row.revoked_at !== null,
      revoked_at: row.revoked_at,
      active: row.revoked_at === null && (!row.expires_at || row.expires_at > now),
    })),
  });
});

apiKeys.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const res = await executeSql(
    c.env.DB,
    `UPDATE external_api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
    [now, id],
  );
  if (res.changes === 0) return c.json({ ok: false, error: "not_found" }, 404);
  return c.json({ ok: true, revoked: id });
});
