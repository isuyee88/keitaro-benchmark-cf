// src/routes/admin/api-keys.ts —— 管理侧 Service API 密钥签发 / 列表 / 撤销（受 /api/admin/* requireAdmin 保护）。
// POST   /api/admin/api-keys      → 签发至 service_api_keys（DB 只存 SHA-256 哈希，明文仅此一次）
// GET    /api/admin/api-keys      → 合并列出 service_api_keys 与存量 external_api_keys（不含 token / 哈希）
// DELETE /api/admin/api-keys/:id  → 软撤销（先 service_api_keys，未命中回退 external_api_keys，不物理删除）
import { Hono } from "hono";

import type { Env } from "../../types";
import { executeSql, queryAll } from "../../infra/db";
import { adminClaimsOf } from "../../lib/auth";
import {
  API_KEY_SCOPE_READ_OVERVIEW,
  SERVICE_API_SCOPES,
  generateApiKey,
  hashApiKey,
  isServiceApiScope,
  type ApiKeyRow,
  type ServiceApiScope,
} from "../../lib/api-key-auth";

export const apiKeys = new Hono<{ Bindings: Env }>();

const NAME_MAX = 64;
const LIST_LIMIT = 100;
const ISO_8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 解析签发请求体：校验 name（1..64）、可选 scope（默认 read:overview）与可选未来 ISO-8601 expires_at。 */
export function parseKeyBody(
  body: unknown,
): { name: string; scope: ServiceApiScope; expires_at: string | null } | { error: string } {
  if (!body || typeof body !== "object") return { error: "json body required" };
  const { name, scope, expires_at } = body as { name?: unknown; scope?: unknown; expires_at?: unknown };
  if (typeof name !== "string") return { error: `name required, 1..${NAME_MAX} chars` };
  const trimmedName = name.trim();
  if (trimmedName.length === 0 || trimmedName.length > NAME_MAX) {
    return { error: `name required, 1..${NAME_MAX} chars` };
  }

  const resolvedScope = scope === undefined || scope === null ? API_KEY_SCOPE_READ_OVERVIEW : scope;
  if (!isServiceApiScope(resolvedScope)) {
    return { error: `scope must be one of: ${SERVICE_API_SCOPES.join(", ")}` };
  }

  let resolvedExpiresAt: string | null = null;
  if (expires_at !== undefined && expires_at !== null) {
    if (typeof expires_at !== "string" || !ISO_8601_RE.test(expires_at)) {
      return { error: "expires_at must be a valid future ISO-8601 timestamp" };
    }
    const parsedMs = Date.parse(expires_at);
    if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
      return { error: "expires_at must be a valid future ISO-8601 timestamp" };
    }
    // 归一化为 UTC ISO-8601（...Z），确保与 SQLite/JS 字符串比较 `expires_at <= new Date().toISOString()` 时区一致。
    resolvedExpiresAt = new Date(parsedMs).toISOString();
  }

  return { name: trimmedName, scope: resolvedScope, expires_at: resolvedExpiresAt };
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
    `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, parsed.name, parsed.scope, keyHash, keyPrefix, createdBy, created, parsed.expires_at],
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
        expires_at: parsed.expires_at,
      },
      // 明文仅此一次返回；此后只能按哈希验证，库中无明文可泄露。
      token,
    },
    201,
  );
});

apiKeys.get("/", async (c) => {
  const [serviceRows, legacyRows] = await Promise.all([
    queryAll<ApiKeyRow>(
      c.env.DB,
      `SELECT id, name, scope, key_prefix, created_by, created_at, last_used_at, expires_at, revoked_at
       FROM service_api_keys ORDER BY created_at DESC LIMIT ?`,
      [LIST_LIMIT],
    ),
    queryAll<ApiKeyRow>(
      c.env.DB,
      `SELECT id, name, scope, key_prefix, created_by, created_at, last_used_at, expires_at, revoked_at
       FROM external_api_keys ORDER BY created_at DESC LIMIT ?`,
      [LIST_LIMIT],
    ),
  ]);

  const rows = [...serviceRows, ...legacyRows]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, LIST_LIMIT);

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
  const svcRes = await executeSql(
    c.env.DB,
    `UPDATE service_api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
    [now, id],
  );
  if (svcRes.changes > 0) return c.json({ ok: true, revoked: id });

  const legacyRes = await executeSql(
    c.env.DB,
    `UPDATE external_api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
    [now, id],
  );
  if (legacyRes.changes === 0) return c.json({ ok: false, error: "not_found" }, 404);
  return c.json({ ok: true, revoked: id });
});
