import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { hashPassword } from "../lib/users";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "users-route-test-secret-0123456789abcd";

describe("#70 /api/admin/users CRUD", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let adminToken: string;
  beforeEach(async () => {
    DB = await createTestD1();
    adminToken = (await signJwt("root-admin", SECRET, Date.now(), { role: "administrator" })).token;
  });
  afterEach(() => DB.close());

  const call = async (
    path: string,
    method = "GET",
    body?: unknown,
    token = adminToken,
    extraEnv: Record<string, unknown> = {},
  ) =>
    app.request(
      path,
      {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { DB, ADMIN_JWT_SECRET: SECRET, ...extraEnv } as never,
    );

  async function seedAdmin(username: string) {
    await DB.prepare(
      "INSERT INTO users (username, password_hash, role, permissions) VALUES (?, ?, 'administrator', '{}')",
    )
      .bind(username, await hashPassword("password-123"))
      .run();
  }

  it("creates, lists, updates and archives a member", async () => {
    await seedAdmin("root-admin");
    const created = await call("/api/admin/users", "POST", {
      username: "member-1",
      password: "password-123",
      role: "member",
      permissions: { offers: ["read"] },
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { user: { id: number } }).user.id;

    const list = await call("/api/admin/users");
    expect(list.status).toBe(200);
    const users = ((await list.json()) as { users: Array<{ username: string }> }).users;
    expect(users.map((u) => u.username)).toContain("member-1");

    const updated = await call(`/api/admin/users/${id}`, "PUT", {
      role: "member",
      permissions: { offers: ["read", "write"] },
    });
    expect(updated.status).toBe(200);

    const removed = await call(`/api/admin/users/${id}`, "DELETE");
    expect(removed.status).toBe(200);
    const after = await call("/api/admin/users");
    const remaining = ((await after.json()) as { users: Array<{ username: string }> }).users;
    expect(remaining.map((u) => u.username)).not.toContain("member-1");
  });

  it("rejects unknown permission objects", async () => {
    const res = await call("/api/admin/users", "POST", {
      username: "bad-perm",
      password: "password-123",
      role: "member",
      permissions: { notAnObject: ["read"] },
    });
    expect(res.status).toBe(400);
  });

  it("protects the last administrator from demotion and archival", async () => {
    await seedAdmin("only-admin");
    const list = await call("/api/admin/users");
    const rows = ((await list.json()) as { users: Array<{ id: number; username: string; role: string }> }).users;
    const last = rows.find((r) => r.role === "administrator")!;
    expect((await call(`/api/admin/users/${last.id}`, "PUT", { role: "member" })).status).toBe(409);
    expect((await call(`/api/admin/users/${last.id}`, "DELETE")).status).toBe(409);
  });

  it("lists the environment administrator while the users table is empty", async () => {
    const res = await call("/api/admin/users", "GET", undefined, adminToken, { ADMIN_USERNAME: "env-admin" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      users: [],
      environmentAdmin: { username: "env-admin", role: "administrator" },
    });
  });

  it("stops listing the environment administrator once a table administrator exists", async () => {
    await seedAdmin("table-admin");
    const res = await call("/api/admin/users", "GET", undefined, adminToken, { ADMIN_USERNAME: "env-admin" });
    const body = (await res.json()) as { users: Array<{ username: string }>; environmentAdmin: unknown };
    expect(body.users.map((u) => u.username)).toEqual(["table-admin"]);
    expect(body.environmentAdmin).toBeNull();
  });

  it("refuses a member as the first user so the environment login is not locked out", async () => {
    const member = await call("/api/admin/users", "POST", {
      username: "first-member",
      password: "password-123",
      role: "member",
    });
    expect(member.status).toBe(409);
    expect(await member.json()).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining("administrator"),
    });
    expect(await DB.prepare("SELECT COUNT(*) AS n FROM users").first()).toEqual({ n: 0 });

    const admin = await call("/api/admin/users", "POST", {
      username: "first-admin",
      password: "password-123",
      role: "administrator",
    });
    expect(admin.status).toBe(201);
  });

  it("denies member role access to user management with 403", async () => {
    const memberToken = (
      await signJwt("member-x", SECRET, Date.now(), {
        role: "member",
        permissions: { settings: ["read", "write"] },
      })
    ).token;
    expect((await call("/api/admin/users", "GET", undefined, memberToken)).status).toBe(403);
  });

  it("writes user.create, user.update, user.permission_change, and user.archive to admin_logs without password plaintext", async () => {
    await seedAdmin("root-admin");
    const secretPass = "InitPass!98765";
    const nextPass = "RotatedPass!4321";

    const created = await call("/api/admin/users", "POST", {
      username: "audited-member",
      password: secretPass,
      role: "member",
      permissions: { offers: ["read"] },
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { user: { id: number } }).user.id;

    const updated = await call(`/api/admin/users/${id}`, "PUT", {
      role: "administrator",
      permissions: { offers: ["read", "write"] },
      password: nextPass,
    });
    expect(updated.status).toBe(200);

    const archived = await call(`/api/admin/users/${id}`, "DELETE");
    expect(archived.status).toBe(200);

    const rows = (
      await DB.prepare(
        "SELECT category, entity_type, entity_id, action, metadata FROM admin_logs WHERE category = 'user' ORDER BY id ASC",
      ).all()
    ).results as Array<{
      category: string;
      entity_type: string;
      entity_id: string;
      action: string;
      metadata: string;
    }>;

    expect(rows.map((r) => r.action)).toEqual(["user.create", "user.update", "user.permission_change", "user.archive"]);

    const permRow = rows.find((r) => r.action === "user.permission_change")!;
    expect(JSON.parse(permRow.metadata)).toMatchObject({
      actor: "root-admin",
      targetUserId: id,
      before: { role: "member", permissions: { offers: ["read"] } },
      after: { role: "administrator", permissions: { offers: ["read", "write"] } },
    });

    const archiveRow = rows.find((r) => r.action === "user.archive")!;
    expect(JSON.parse(archiveRow.metadata)).toMatchObject({
      actor: "root-admin",
      targetUserId: id,
      username: "audited-member",
    });

    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain(secretPass);
    expect(serialized).not.toContain(nextPass);
    expect(serialized).not.toContain(SECRET);
  });
});

describe("#468 /api/admin/users API keys", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let adminToken: string;
  beforeEach(async () => {
    DB = await createTestD1();
    // 测试专用落表：生产由 lead 迁移（we5-report.md），本 harness 不触碰 migrations/。
    DB.exec(`
      CREATE TABLE IF NOT EXISTS user_api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        revoked_at TEXT
      )
    `);
    adminToken = (await signJwt("root-admin", SECRET, Date.now(), { role: "administrator" })).token;
  });
  afterEach(() => DB.close());

  const call = async (path: string, method = "GET", body?: unknown, token = adminToken) =>
    app.request(
      path,
      {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as never,
    );

  async function seedAdmin(username: string) {
    await DB.prepare(
      "INSERT INTO users (username, password_hash, role, permissions) VALUES (?, ?, 'administrator', '{}')",
    )
      .bind(username, await hashPassword("password-123"))
      .run();
    const row = await DB.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
    return (row as { id: number }).id;
  }

  it("lists zero api keys, creates one (hash-stored), lists it and revokes it", async () => {
    const userId = await seedAdmin("root-admin");
    expect((await call(`/api/admin/users/${userId}/api-keys`)).status).toBe(200);

    const created = await call(`/api/admin/users/${userId}/api-keys`, "POST", { name: "ops-bot" });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { apiKey: { id: number; name: string; status: string }; raw: string };
    expect(body.apiKey.name).toBe("ops-bot");
    expect(body.apiKey.status).toBe("active");
    expect(typeof body.raw).toBe("string");
    expect(body.raw.length).toBeGreaterThan(8);

    // 哈希存储：表里只有摘要，明文不可见。
    const stored = await DB.prepare("SELECT key_hash, key_prefix FROM user_api_keys WHERE id = ?")
      .bind(body.apiKey.id)
      .first();
    const storedRow = stored as { key_hash: string; key_prefix: string };
    expect(storedRow.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(storedRow.key_hash).not.toContain(body.raw.slice(0, 8));
    expect(storedRow.key_prefix).toContain(body.raw.slice(0, 8));

    const list = (
      (await (await call(`/api/admin/users/${userId}/api-keys`)).json()) as {
        apiKeys: Array<{ id: number; status: string }>;
      }
    ).apiKeys;
    expect(list).toHaveLength(1);

    const revoked = await call(`/api/admin/users/${userId}/api-keys/${body.apiKey.id}/revoke`, "POST");
    expect(revoked.status).toBe(200);
    const status = await DB.prepare("SELECT status FROM user_api_keys WHERE id = ?").bind(body.apiKey.id).first();
    expect((status as { status: string }).status).toBe("revoked");
    // 已撤销的 key 不再计入列表计数。
    const listAfter = (
      (await (await call(`/api/admin/users`)).json()) as {
        users: Array<{ apiKeyCount: number }>;
      }
    ).users;
    expect(listAfter.find((u) => u.apiKeyCount === 0)).toBeTruthy();
  });

  it("refuses to double-revoke and rejects unknown user or key", async () => {
    const userId = await seedAdmin("root-admin");
    const created = (await (await call(`/api/admin/users/${userId}/api-keys`, "POST", { name: "k" })).json()) as {
      apiKey: { id: number };
    };
    expect((await call(`/api/admin/users/${userId}/api-keys/${created.apiKey.id}/revoke`, "POST")).status).toBe(200);
    expect((await call(`/api/admin/users/${userId}/api-keys/${created.apiKey.id}/revoke`, "POST")).status).toBe(409);
    expect((await call(`/api/admin/users/999999/api-keys`)).status).toBe(404);
    expect((await call(`/api/admin/users/${userId}/api-keys/999999/revoke`, "POST")).status).toBe(404);
    expect((await call(`/api/admin/users/${userId}/api-keys`, "POST", { name: "" })).status).toBe(400);
  });

  it("includes api_key_count in the users list when storage is provisioned", async () => {
    const userId = await seedAdmin("root-admin");
    await call(`/api/admin/users/${userId}/api-keys`, "POST", { name: "a" });
    const list = ((await (await call("/api/admin/users")).json()) as { users: Array<{ apiKeyCount: number }> }).users;
    expect(list.find((u) => u.apiKeyCount === 1)).toBeTruthy();
  });

  it("resets subuser password via POST /:id/password, revokes sessions, and never leaks plaintext (#1651 PR-5)", async () => {
    await seedAdmin("root-admin");
    const created = await call("/api/admin/users", "POST", {
      username: "sub-member",
      password: "initial-password-1",
      role: "member",
      permissions: { campaigns: ["read"] },
    });
    expect(created.status).toBe(201);
    const { user } = (await created.json()) as { user: { id: number } };

    // 400 on short or mismatched password
    expect(
      (await call(`/api/admin/users/${user.id}/password`, "POST", { password: "short", confirmPassword: "short" }))
        .status,
    ).toBe(400);
    expect(
      (
        await call(`/api/admin/users/${user.id}/password`, "POST", {
          password: "new-password-123",
          confirmPassword: "different-password",
        })
      ).status,
    ).toBe(400);
    // 400 on missing confirmPassword
    expect((await call(`/api/admin/users/${user.id}/password`, "POST", { password: "new-password-123" })).status).toBe(
      400,
    );
    // 403 when member role attempts to reset a password
    const memberToken = (await signJwt("sub-member", SECRET, Date.now(), { role: "member" })).token;
    expect(
      (
        await call(
          `/api/admin/users/${user.id}/password`,
          "POST",
          { password: "new-password-123", confirmPassword: "new-password-123" },
          memberToken,
        )
      ).status,
    ).toBe(403);
    // 404 on unknown user
    expect(
      (
        await call(`/api/admin/users/999999/password`, "POST", {
          password: "new-password-123",
          confirmPassword: "new-password-123",
        })
      ).status,
    ).toBe(404);

    const beforeRow = (await DB.prepare("SELECT password_hash, token_version FROM users WHERE id = ?")
      .bind(user.id)
      .first()) as { password_hash: string; token_version: number };

    const reset = await call(`/api/admin/users/${user.id}/password`, "POST", {
      password: "new-password-123",
      confirmPassword: "new-password-123",
    });
    expect(reset.status).toBe(200);
    const resetText = await reset.text();
    expect(resetText).not.toContain("new-password-123");
    expect(resetText).not.toContain("password_hash");

    const afterRow = (await DB.prepare("SELECT password_hash, token_version FROM users WHERE id = ?")
      .bind(user.id)
      .first()) as { password_hash: string; token_version: number };
    expect(afterRow.password_hash).not.toBe(beforeRow.password_hash);
    expect(afterRow.token_version).toBe(beforeRow.token_version + 1);
  });
});
