import { describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";

describe("GET /api/admin/bootstrap (#881 Phase 3)", () => {
  it("未鉴权请求返回 401", async () => {
    const res = await app.request("/api/admin/bootstrap", {}, { ADMIN_JWT_SECRET: "a".repeat(32) } as never);
    expect(res.status).toBe(401);
  });

  it("已鉴权管理员一次返回 me + currency + timezone + customMetrics", async () => {
    const secret = "a".repeat(32);
    const { token } = await signJwt("admin", secret, Date.now(), { role: "administrator" });
    const first = vi.fn().mockResolvedValue(null);
    const env = {
      ADMIN_JWT_SECRET: secret,
      DB: {
        prepare: () => ({ all: async () => ({ results: [] }), first }),
      },
    };
    const res = await app.request(
      "/api/admin/bootstrap",
      { headers: { authorization: `Bearer ${token}` } },
      env as never,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      me: { sub: string; role: string };
      currency: string;
      timezone: string;
      customMetrics: unknown[];
    };
    expect(body.ok).toBe(true);
    expect(body.me.sub).toBe("admin");
    expect(body.me.role).toBe("administrator");
    expect(typeof body.currency).toBe("string");
    expect(Array.isArray(body.customMetrics)).toBe(true);
  });

  it("缺 role 的 token 在 me 中返回 null 而非默认提权为 administrator (#1746 E-3)", async () => {
    const secret = "a".repeat(32);
    const { token } = await signJwt("legacy", secret);
    const first = vi.fn().mockResolvedValue(null);
    const env = {
      ADMIN_JWT_SECRET: secret,
      DB: {
        prepare: () => ({ all: async () => ({ results: [] }), first }),
      },
    };
    const res = await app.request(
      "/api/admin/bootstrap",
      { headers: { authorization: `Bearer ${token}` } },
      env as never,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; me: { sub: string; role: string | null } };
    expect(body.ok).toBe(true);
    expect(body.me.sub).toBe("legacy");
    expect(body.me.role).toBeNull();
  });
});
