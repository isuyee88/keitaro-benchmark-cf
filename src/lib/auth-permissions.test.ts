import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "auth-permissions-test-secret-0123456789";

describe("#70 requireAdmin object/action permissions", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => DB.close());

  const call = async (path: string, method: string, token?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    return app.request(path, { method, headers, body: method === "GET" ? undefined : "{}" }, {
      DB,
      ADMIN_JWT_SECRET: SECRET,
    } as never);
  };

  it("401 without a token", async () => {
    expect((await call("/api/admin/offers", "GET")).status).toBe(401);
  });

  it("legacy token without role is treated as administrator", async () => {
    const { token } = await signJwt("admin", SECRET);
    const res = await call("/api/admin/offers", "GET", token);
    expect(res.status).toBe(200);
  });

  it("member may read an object it is granted but not write it", async () => {
    const { token } = await signJwt("member-a", SECRET, Date.now(), {
      role: "member",
      permissions: { offers: ["read"] },
    });
    expect((await call("/api/admin/offers", "GET", token)).status).toBe(200);
    expect((await call("/api/admin/offers", "POST", token)).status).toBe(403);
  });

  it("member is denied objects it has no permission for", async () => {
    const { token } = await signJwt("member-b", SECRET, Date.now(), {
      role: "member",
      permissions: { offers: ["read"] },
    });
    expect((await call("/api/admin/campaigns", "GET", token)).status).toBe(403);
  });

  it("administrator can write any object", async () => {
    const { token } = await signJwt("admin-x", SECRET, Date.now(), { role: "administrator" });
    const res = await call("/api/admin/offers", "POST", token);
    expect(res.status).not.toBe(403);
  });
});
