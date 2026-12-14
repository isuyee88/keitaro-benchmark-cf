// routes/user-api-keys.ts —— #468 API keys（用户级凭据）域拆分（从 users.ts 迁出）。
// 路由仍挂在 /api/admin/users 下，由 registerUserApiKeyRoutes(users) 在原 Hono 实例上注册，
// 路径/行为与测试完全不变；apiKeysTableAvailable 作为单源导出，users.ts 复用。
import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "../types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import { apiKeyPublic, generateApiKey, type ApiKeyRow, type UserRow } from "../lib/users";

export const apiKeyNameSchema = z.object({
  name: z.string().trim().min(1).max(64),
});

/** 在日志里脱敏 API key 明文，只留展示前缀（#468 CF 配套，防误打点）。 */
function redactKey(raw: string): string {
  return `…${raw.slice(0, 4)}`;
}

/**
 * 校验 user_api_keys 表是否已就绪。生产在 lead 落表前返回 503，避免把「缺表」伪装成业务错误。
 * DDL（评估用）：见 we5-report.md —— 仅当 lead 批准迁移后才应存在该表。
 */
export async function apiKeysTableAvailable(db: Env["DB"]): Promise<boolean> {
  try {
    await executeSql(db, "SELECT 1 FROM user_api_keys LIMIT 0");
    return true;
  } catch {
    return false;
  }
}

/** 校验目标用户存在且未归档；不存在返回 404 标记。 */
async function requireActiveUser(db: Env["DB"], id: number): Promise<UserRow | null> {
  return queryOne<UserRow>(db, "SELECT id, username, role FROM users WHERE id = ? AND archived_at IS NULL", [id]);
}

function registerApiKeyList(users: Hono<{ Bindings: Env }>): void {
  users.get("/:id/api-keys", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
    if (!(await apiKeysTableAvailable(c.env.DB)))
      return c.json({ ok: false, status: 503, error: "API key storage not provisioned yet" }, 503);
    if (!(await requireActiveUser(c.env.DB, id)))
      return c.json({ ok: false, status: 404, error: "user not found" }, 404);
    const rows = await queryAll<ApiKeyRow>(
      c.env.DB,
      "SELECT id, user_id, name, key_hash, key_prefix, status, created_at, revoked_at FROM user_api_keys WHERE user_id = ? ORDER BY id ASC",
      [id],
    );
    return c.json({ ok: true, apiKeys: rows.map(apiKeyPublic) });
  });
}

function registerApiKeyCreate(users: Hono<{ Bindings: Env }>): void {
  users.post("/:id/api-keys", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
    if (!(await apiKeysTableAvailable(c.env.DB)))
      return c.json({ ok: false, status: 503, error: "API key storage not provisioned yet" }, 503);
    if (!(await requireActiveUser(c.env.DB, id)))
      return c.json({ ok: false, status: 404, error: "user not found" }, 404);
    const parsed = apiKeyNameSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ ok: false, status: 400, error: "invalid api key payload", issues: parsed.error.issues }, 400);
    const { raw, hash, prefix } = await generateApiKey();
    const insert = await executeSql(
      c.env.DB,
      "INSERT INTO user_api_keys (user_id, name, key_hash, key_prefix, status) VALUES (?, ?, ?, ?, 'active')",
      [id, parsed.data.name, hash, prefix],
    );
    const row =
      insert.lastRowId !== null
        ? await queryOne<ApiKeyRow>(
            c.env.DB,
            "SELECT id, user_id, name, key_hash, key_prefix, status, created_at, revoked_at FROM user_api_keys WHERE id = ?",
            [insert.lastRowId],
          )
        : null;
    // 打点：#468 记录创建（明文已脱敏为前缀；错误不影响主流程）。
    try {
      await executeSql(
        c.env.DB,
        "INSERT INTO admin_logs (category, entity_type, entity_id, action, error, metadata) VALUES ('maintenance', 'user', ?, 'api_key_create', NULL, ?)",
        [String(id), JSON.stringify({ name: parsed.data.name, key: redactKey(raw) })],
      );
    } catch {
      // 审计写入失败不阻断创建。
    }
    return c.json({ ok: true, apiKey: row ? apiKeyPublic(row) : null, raw }, 201);
  });
}

function registerApiKeyRevoke(users: Hono<{ Bindings: Env }>): void {
  users.post("/:id/api-keys/:keyId/revoke", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = Number(c.req.param("id"));
    const keyId = Number(c.req.param("keyId"));
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(keyId) || keyId < 1)
      return c.json({ ok: false, status: 400, error: "bad id" }, 400);
    if (!(await apiKeysTableAvailable(c.env.DB)))
      return c.json({ ok: false, status: 503, error: "API key storage not provisioned yet" }, 503);
    const existing = await queryOne<{ id: number; name: string; key_prefix: string; status: string }>(
      c.env.DB,
      "SELECT id, name, key_prefix, status FROM user_api_keys WHERE id = ? AND user_id = ?",
      [keyId, id],
    );
    if (!existing) return c.json({ ok: false, status: 404, error: "api key not found" }, 404);
    if (existing.status === "revoked") return c.json({ ok: false, status: 409, error: "api key already revoked" }, 409);
    await executeSql(
      c.env.DB,
      "UPDATE user_api_keys SET status = 'revoked', revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?",
      [keyId, id],
    );
    // 打点：记录撤销（明文脱敏）。
    try {
      await executeSql(
        c.env.DB,
        "INSERT INTO admin_logs (category, entity_type, entity_id, action, error, metadata) VALUES ('maintenance', 'user', ?, 'api_key_revoke', NULL, ?)",
        [String(id), JSON.stringify({ name: existing.name, key: existing.key_prefix })],
      );
    } catch {
      // 审计写入失败不阻断撤销。
    }
    return c.json({ ok: true, revoked: keyId });
  });
}

export function registerUserApiKeyRoutes(users: Hono<{ Bindings: Env }>): void {
  registerApiKeyList(users);
  registerApiKeyCreate(users);
  registerApiKeyRevoke(users);
}
