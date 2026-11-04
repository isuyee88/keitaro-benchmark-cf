// runtime.test.ts —— 公开币种投影：默认值 / KV 快照 / 坏数据降级 / 设置写穿链路。
import { describe, it, expect } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";

function envWith(cached?: string | null) {
  return {
    ENVIRONMENT: "test",
    DOMAIN_CONFIG_CACHE: {
      get: async () => cached ?? null,
    },
  } as any;
}

describe("GET /api/runtime/currency", () => {
  it("无快照 → USD，且可公开缓存", async () => {
    const res = await app.request("/api/runtime/currency", {}, envWith(null));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, currency: "USD" });
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("KV 快照 → 返回设置币种", async () => {
    const cached = JSON.stringify({ version: 1, main: { currency: "EUR" } });
    const res = await app.request("/api/runtime/currency", {}, envWith(cached));
    expect(await res.json()).toEqual({ ok: true, currency: "EUR" });
  });

  it("坏 JSON → 默认 USD（不 5xx）", async () => {
    const res = await app.request("/api/runtime/currency", {}, envWith("{bad"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, currency: "USD" });
  });

  it("PUT /api/admin/settings/main → 写穿 KV → 公开投影立即更新", async () => {
    const DB = await createTestD1();
    const kv = new Map<string, string>();
    const env = {
      ENVIRONMENT: "test",
      DB,
      ADMIN_JWT_SECRET: SECRET,
      POSTBACK_KEY: "test-postback-key",
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => kv.get(key) ?? null,
        put: async (key: string, value: string) => {
          kv.set(key, value);
        },
      },
    } as any;
    const { token } = await signJwt("admin", SECRET);

    const put = await app.request(
      "/api/admin/settings/main",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ currency: "EUR" }),
      },
      env
    );
    expect(put.status).toBe(200);

    const res = await app.request("/api/runtime/currency", {}, env);
    expect(await res.json()).toEqual({ ok: true, currency: "EUR" });
  });
});
