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
});
