// routes/users.ts —— #70 用户管理（仅 administrator；/api/admin/users）。
// GET / → 列表；POST / → 新建；PUT /:id → 改角色/权限/口令/用户名；DELETE /:id → 停用（archived）。
// 保护：不可移除/停用最后一个管理员；不可停用当前登录用户。口令 PBKDF2（users.ts）。
import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "../types";
import { executeSql, isUniqueError, queryAll, queryOne } from "../infra/db";
import { apiKeysTableAvailable, registerUserApiKeyRoutes } from "./user-api-keys";
import { adminClaimsOf, bearerToken } from "../lib/auth";
import { writeAuditLogs, type AdminLogEntry } from "../lib/admin-logs";
import { verifyJwt } from "../lib/jwt";
import {
  AUTH_OBJECTS,
  ROLES,
  countUsers,
  hashPassword,
  parsePermissions,
  userPublic,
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

const resetPasswordSchema = z
  .object({
    password: z.string().min(8).max(200),
    confirmPassword: z.string().min(8).max(200).optional(),
  })
  .refine((value) => value.confirmPassword === undefined || value.password === value.confirmPassword, {
    message: "passwords do not match",
  });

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

function parseUserId(c: { req: { param: (k: string) => string } }): number | null {
  const id = Number(c.req.param("id"));
  return Number.isInteger(id) && id >= 1 ? id : null;
}

async function loadEditableUser(db: Env["DB"], id: number): Promise<UserRow | null> {
  return queryOne<UserRow>(
    db,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE id = ? AND archived_at IS NULL",
    [id],
  );
}

/** 最后管理员保护：管理员降级为 member 前需仍有其他活跃管理员；无碍时返回 null。 */
async function lastAdminGuard(db: Env["DB"], id: number, currentRole: Role, nextRole?: Role): Promise<string | null> {
  if (currentRole !== "administrator" || nextRole !== "member") return null;
  const admins = await queryOne<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM users WHERE role = 'administrator' AND archived_at IS NULL AND id != ?",
    [id],
  );
  return Number(admins?.n ?? 0) === 0 ? "cannot demote the last administrator" : null;
}

function sanitizePermissionsSafely(
  raw: Record<string, unknown> | undefined,
): { ok: true; permissions: string | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, permissions: undefined };
  try {
    return { ok: true, permissions: sanitizePermissions(raw) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

interface UserUpdateBody {
  username?: string;
  role?: Role;
  permissions?: Record<string, unknown>;
  password?: string;
}

async function applyUserUpdate(
  db: Env["DB"],
  id: number,
  body: UserUpdateBody,
  permissions: string | undefined,
  passwordHash: string | undefined,
  revoke: boolean,
): Promise<UserRow | null> {
  await executeSql(
    db,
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
  return queryOne<UserRow>(
    db,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE id = ?",
    [id],
  );
}

/** 审计条目：user.update +（角色/权限变化时）user.permission_change。 */
function buildUserUpdateAudit(
  existing: UserRow,
  savedRow: UserRow,
  body: UserUpdateBody,
  actor: string,
  id: number,
): AdminLogEntry[] {
  const beforePermissions = parsePermissions(existing.permissions);
  const afterPermissions = parsePermissions(savedRow.permissions);
  const roleChanged = existing.role !== savedRow.role;
  const permissionsChanged = JSON.stringify(beforePermissions) !== JSON.stringify(afterPermissions);
  const base: Omit<AdminLogEntry, "action"> = {
    category: "user",
    entityType: "user",
    entityId: String(id),
    method: "PUT",
    url: `/api/admin/users/${id}`,
    status: 200,
  };
  const entries: AdminLogEntry[] = [
    {
      ...base,
      action: "user.update",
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
      ...base,
      action: "user.permission_change",
      metadata: JSON.stringify({
        actor,
        targetUserId: id,
        before: { role: existing.role, permissions: beforePermissions },
        after: { role: savedRow.role, permissions: afterPermissions },
      }),
    });
  }
  return entries;
}

users.put("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = parseUserId(c);
  if (!id) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  const existing = await loadEditableUser(c.env.DB, id);
  if (!existing) return c.json({ ok: false, status: 404, error: "user not found" }, 404);
  const parsed = updateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "invalid user payload", issues: parsed.error.issues }, 400);
  const body = parsed.data as UserUpdateBody;

  // 最后管理员保护：管理员降级为 member 前需仍有其他活跃管理员。
  const adminError = await lastAdminGuard(c.env.DB, id, existing.role, body.role);
  if (adminError) return c.json({ ok: false, status: 409, error: adminError }, 409);
  const permissionResult = sanitizePermissionsSafely(body.permissions);
  if (!permissionResult.ok) return c.json({ ok: false, status: 400, error: permissionResult.error }, 400);
  const passwordHash = body.password ? await hashPassword(body.password) : undefined;
  // #666 A3：只要发生角色/权限/口令/用户名变更，就递增 token_version 吊销该用户所有旧会话令牌。
  const revoke = Boolean(
    body.password || body.role !== undefined || body.permissions !== undefined || body.username !== undefined,
  );
  const savedRow = await applyUserUpdate(c.env.DB, id, body, permissionResult.permissions, passwordHash, revoke);
  const actor = (await currentUsername(c)) ?? "unknown";
  if (savedRow) await writeAuditLogs(c, buildUserUpdateAudit(existing, savedRow, body, actor, id));
  return c.json({ ok: true, user: savedRow ? publicUser(savedRow) : null });
});

users.post("/:id/password", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = parseUserId(c);
  if (!id) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  const existing = await loadEditableUser(c.env.DB, id);
  if (!existing) return c.json({ ok: false, status: 404, error: "user not found" }, 404);

  const parsed = resetPasswordSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "invalid password payload", issues: parsed.error.issues }, 400);

  const passwordHash = await hashPassword(parsed.data.password);
  const savedRow = await applyUserUpdate(c.env.DB, id, {}, undefined, passwordHash, true);
  const actor = (await currentUsername(c)) ?? "unknown";
  await writeAuditLogs(c, [
    {
      category: "user",
      entityType: "user",
      entityId: String(id),
      action: "user.password_reset",
      method: "POST",
      url: `/api/admin/users/${id}/password`,
      status: 200,
      metadata: JSON.stringify({ actor, targetUserId: id, targetUsername: existing.username }),
    },
  ]);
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

// #468 API keys（用户级凭据）→ 域拆分至 ./user-api-keys.ts（路径/行为不变）。
registerUserApiKeyRoutes(users);
