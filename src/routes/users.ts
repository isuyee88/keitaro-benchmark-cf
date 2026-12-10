// routes/users.ts —— #70 用户管理（仅 administrator；/api/admin/users）。
// GET / → 列表；POST / → 新建；PUT /:id → 改角色/权限/口令/用户名；DELETE /:id → 停用（archived）。
// 保护：不可移除/停用最后一个管理员；不可停用当前登录用户。口令 PBKDF2（users.ts）。
import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "../types";
import { executeSql, isUniqueError, queryAll, queryOne } from "../infra/db";
import { adminClaimsOf, bearerToken } from "../lib/auth";
import { writeAuditLogs } from "../lib/admin-logs";
import { verifyJwt } from "../lib/jwt";
import {
  AUTH_OBJECTS,
  ROLES,
  apiKeyPublic,
  countUsers,
  generateApiKey,
  hashPassword,
  parsePermissions,
  userPublic,
  type ApiKeyRow,
  type Role,
  type UserRow,
} from "../lib/users";

export const users = new Hono<{ Bindings: Env }>();

const permissionShape = z.record(z.string(), z.array(z.enum(["read", "write"])));
const createSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._@-]+$/),
  password: z.string().min(8).max(200),
  role: z.enum(ROLES),
  permissions: permissionShape.optional(),
});
const updateSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._@-]+$/)
      .optional(),
    password: z.string().min(8).max(200).optional(),
    role: z.enum(ROLES).optional(),
    permissions: permissionShape.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "no fields to update" });

const apiKeyNameSchema = z.object({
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
async function apiKeysTableAvailable(db: Env["DB"]): Promise<boolean> {
  try {
    await executeSql(db, "SELECT 1 FROM user_api_keys LIMIT 0");
    return true;
  } catch {
    return false;
  }
}

/** 权限对象白名单校验：未知对象直接 400（不静默丢弃）；动作仅 read/write。 */
function sanitizePermissions(raw: Record<string, unknown> | undefined): string {
  if (!raw) return "{}";
  const normalized: Record<string, string[]> = {};
  for (const object of Object.keys(raw)) {
    if (!(AUTH_OBJECTS as readonly string[]).includes(object)) throw new Error(`unknown permission object: ${object}`);
    const value = raw[object];
    if (Array.isArray(value)) {
      const actions = value.filter((action): action is "read" | "write" => action === "read" || action === "write");
      if (actions.length > 0) normalized[object] = [...new Set(actions)];
    }
  }
  return JSON.stringify(normalized);
}

function publicUser(row: UserRow) {
  return userPublic(row);
}

async function adminCount(c: { env: { DB: Env["DB"] } }): Promise<number> {
  const row = await queryOne<{ n: number }>(
    c.env.DB,
    "SELECT COUNT(*) AS n FROM users WHERE role = 'administrator' AND archived_at IS NULL",
  );
  return Number(row?.n ?? 0);
}

async function currentUsername(c: {
  req: { header(name: string): string | undefined };
  env: Env;
  get?: (key: string) => unknown;
}): Promise<string | null> {
  const fromCtx = adminClaimsOf(c as Parameters<typeof adminClaimsOf>[0])?.sub;
  if (fromCtx) return fromCtx;
  const claims = await verifyJwt(bearerToken(c.req.header("authorization")) ?? "", c.env.ADMIN_JWT_SECRET);
  return claims?.sub ?? null;
}

users.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const rows = await queryAll<UserRow>(
    c.env.DB,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE archived_at IS NULL ORDER BY id ASC",
  );
  // #468：活跃 API key 计数（表未就绪时回落 0，不阻断列表）。
  let counts = new Map<number, number>();
  if (await apiKeysTableAvailable(c.env.DB)) {
    const countRows = await queryAll<{ user_id: number; n: number }>(
      c.env.DB,
      "SELECT user_id, COUNT(*) AS n FROM user_api_keys WHERE status = 'active' GROUP BY user_id",
    );
    counts = new Map(countRows.map((r) => [r.user_id, Number(r.n)]));
  }
  // Login falls back to ADMIN_USERNAME only while the table has no active user (routes/auth.ts).
  // Report that account so the list never hides the administrator who is signed in.
  const environmentAdmin =
    rows.length === 0 && c.env.ADMIN_USERNAME ? { username: c.env.ADMIN_USERNAME, role: "administrator" } : null;
  return c.json({
    ok: true,
    users: rows.map((row) => ({ ...publicUser(row), apiKeyCount: counts.get(row.id) ?? 0 })),
    environmentAdmin,
  });
});

users.post("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "invalid user payload", issues: parsed.error.issues }, 400);
  let permissions: string;
  try {
    permissions = sanitizePermissions(parsed.data.permissions);
  } catch (error) {
    return c.json({ ok: false, status: 400, error: (error as Error).message }, 400);
  }
  // The first active user disables the environment login. A member-only table would lock out every administrator.
  if (parsed.data.role !== "administrator" && (await countUsers(c.env.DB)) === 0) {
    return c.json(
      {
        ok: false,
        status: 409,
        error: "Create an administrator first. The environment login stops working after the first user is saved.",
      },
      409,
    );
  }
  const hash = await hashPassword(parsed.data.password);
  try {
    await executeSql(c.env.DB, "INSERT INTO users (username, password_hash, role, permissions) VALUES (?, ?, ?, ?)", [
      parsed.data.username,
      hash,
      parsed.data.role,
      permissions,
    ]);
  } catch (error) {
    if (isUniqueError(error)) return c.json({ ok: false, status: 409, error: "username exists" }, 409);
    throw error;
  }
  const row = await queryOne<UserRow>(
    c.env.DB,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE username = ?",
    [parsed.data.username],
  );
  const actor = (await currentUsername(c)) ?? "unknown";
  if (row) {
    await writeAuditLogs(c, [
      {
        category: "user",
        entityType: "user",
        entityId: String(row.id),
        action: "user.create",
        method: "POST",
        url: "/api/admin/users",
        status: 201,
        metadata: JSON.stringify({
          actor,
          targetUserId: row.id,
          username: row.username,
          role: row.role,
          permissions: parsePermissions(row.permissions),
        }),
      },
    ]);
  }
  return c.json({ ok: true, user: row ? publicUser(row) : null }, 201);
});

users.put("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  const existing = await queryOne<UserRow>(
    c.env.DB,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (!existing) return c.json({ ok: false, status: 404, error: "user not found" }, 404);
  const parsed = updateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "invalid user payload", issues: parsed.error.issues }, 400);
  const body = parsed.data;

  // 最后管理员保护：管理员降级为 member 前需仍有其他活跃管理员。
  if (existing.role === "administrator" && body.role === "member") {
    const admins = await queryOne<{ n: number }>(
      c.env.DB,
      "SELECT COUNT(*) AS n FROM users WHERE role = 'administrator' AND archived_at IS NULL AND id != ?",
      [id],
    );
    if (Number(admins?.n ?? 0) === 0)
      return c.json({ ok: false, status: 409, error: "cannot demote the last administrator" }, 409);
  }
  let permissions: string | undefined;
  if (body.permissions) {
    try {
      permissions = sanitizePermissions(body.permissions);
    } catch (error) {
      return c.json({ ok: false, status: 400, error: (error as Error).message }, 400);
    }
  }
  const passwordHash = body.password ? await hashPassword(body.password) : undefined;
  // #666 A3：只要发生角色/权限/口令/用户名变更，就递增 token_version 吊销该用户所有旧会话令牌。
  const revoke =
    body.password || body.role !== undefined || body.permissions !== undefined || body.username !== undefined;
  await executeSql(
    c.env.DB,
    `UPDATE users SET
      username = COALESCE(?, username),
      password_hash = COALESCE(?, password_hash),
      role = COALESCE(?, role),
      permissions = COALESCE(?, permissions),
      token_version = token_version + ${revoke ? 1 : 0},
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND archived_at IS NULL`,
    [body.username ?? null, passwordHash ?? null, body.role ?? null, permissions ?? null, id],
  );
  const savedRow = await queryOne<UserRow>(
    c.env.DB,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE id = ?",
    [id],
  );
  const actor = (await currentUsername(c)) ?? "unknown";
  if (savedRow) {
    const beforePermissions = parsePermissions(existing.permissions);
    const afterPermissions = parsePermissions(savedRow.permissions);
    const roleChanged = existing.role !== savedRow.role;
    const permissionsChanged = JSON.stringify(beforePermissions) !== JSON.stringify(afterPermissions);
    const entries = [
      {
        category: "user",
        entityType: "user",
        entityId: String(id),
        action: "user.update",
        method: "PUT",
        url: `/api/admin/users/${id}`,
        status: 200,
        metadata: JSON.stringify({
          actor,
          targetUserId: id,
          before: { username: existing.username, role: existing.role, permissions: beforePermissions },
          after: { username: savedRow.username, role: savedRow.role, permissions: afterPermissions },
          passwordChanged: Boolean(body.password),
        }),
      },
    ];
    if (roleChanged || permissionsChanged) {
      entries.push({
        category: "user",
        entityType: "user",
        entityId: String(id),
        action: "user.permission_change",
        method: "PUT",
        url: `/api/admin/users/${id}`,
        status: 200,
        metadata: JSON.stringify({
          actor,
          targetUserId: id,
          before: { role: existing.role, permissions: beforePermissions },
          after: { role: savedRow.role, permissions: afterPermissions },
        }),
      });
    }
    await writeAuditLogs(c, entries);
  }
  return c.json({ ok: true, user: savedRow ? publicUser(savedRow) : null });
});

users.delete("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  const existing = await queryOne<{ id: number; username: string; role: Role }>(
    c.env.DB,
    "SELECT id, username, role FROM users WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (!existing) return c.json({ ok: false, status: 404, error: "user not found" }, 404);
  const me = await currentUsername(c);
  if (me && existing.username === me)
    return c.json({ ok: false, status: 409, error: "cannot archive the current user" }, 409);
  if (existing.role === "administrator" && (await adminCount(c)) <= 1)
    return c.json({ ok: false, status: 409, error: "cannot archive the last administrator" }, 409);
  await executeSql(
    c.env.DB,
    "UPDATE users SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), token_version = token_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    [id],
  );
  await writeAuditLogs(c, [
    {
      category: "user",
      entityType: "user",
      entityId: String(id),
      action: "user.archive",
      method: "DELETE",
      url: `/api/admin/users/${id}`,
      status: 200,
      metadata: JSON.stringify({
        actor: me ?? "unknown",
        targetUserId: id,
        username: existing.username,
        role: existing.role,
      }),
    },
  ]);
  return c.json({ ok: true, archived: id });
});

// ---- #468 API keys（用户级凭据）----

/** 校验目标用户存在且未归档；不存在返回 404 标记。 */
async function requireActiveUser(db: Env["DB"], id: number): Promise<UserRow | null> {
  return queryOne<UserRow>(db, "SELECT id, username, role FROM users WHERE id = ? AND archived_at IS NULL", [id]);
}

users.get("/:id/api-keys", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  if (!(await apiKeysTableAvailable(c.env.DB)))
    return c.json({ ok: false, status: 503, error: "API key storage not provisioned yet" }, 503);
  if (!(await requireActiveUser(c.env.DB, id))) return c.json({ ok: false, status: 404, error: "user not found" }, 404);
  const rows = await queryAll<ApiKeyRow>(
    c.env.DB,
    "SELECT id, user_id, name, key_hash, key_prefix, status, created_at, revoked_at FROM user_api_keys WHERE user_id = ? ORDER BY id ASC",
    [id],
  );
  return c.json({ ok: true, apiKeys: rows.map(apiKeyPublic) });
});

users.post("/:id/api-keys", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  if (!(await apiKeysTableAvailable(c.env.DB)))
    return c.json({ ok: false, status: 503, error: "API key storage not provisioned yet" }, 503);
  if (!(await requireActiveUser(c.env.DB, id))) return c.json({ ok: false, status: 404, error: "user not found" }, 404);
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
