import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  const call = async (path: string, method: string, token?: string, extraEnv: Record<string, unknown> = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    return app.request(path, { method, headers, body: method === "GET" ? undefined : "{}" }, {
      DB,
      ADMIN_JWT_SECRET: SECRET,
      ...extraEnv,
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

  it("#1607 write-surface rate limit: GET bypasses bucket, unsafe methods return 429 + Retry-After, errors fail-open", async () => {
    const { token } = await signJwt("admin-x", SECRET, Date.now(), { role: "administrator" });
    const limit = vi.fn().mockResolvedValue({ success: false });

    const getRes = await call("/api/admin/offers", "GET", token, { ADMIN_WRITE_RATE_LIMITER: { limit } });
    expect(getRes.status).toBe(200);
    expect(limit).not.toHaveBeenCalled();

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const writeRes = await call("/api/admin/offers", method, token, { ADMIN_WRITE_RATE_LIMITER: { limit } });
      expect(writeRes.status).toBe(429);
      expect(writeRes.headers.get("Retry-After")).toBe("60");
      expect(await writeRes.json()).toEqual({ ok: false, status: 429, error: "rate limited" });
    }
    expect(limit).toHaveBeenCalledWith({ key: "admin-write:admin-x" });

    // binding 抛异常时 fail-open
    const throwingLimit = vi.fn().mockRejectedValue(new Error("limiter unavailable"));
    const failOpenRes = await call("/api/admin/offers", "POST", token, {
      ADMIN_WRITE_RATE_LIMITER: { limit: throwingLimit },
    });
    expect(failOpenRes.status).not.toBe(429);
  });
});
