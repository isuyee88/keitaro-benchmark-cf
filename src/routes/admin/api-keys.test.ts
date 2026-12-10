// src/routes/admin/api-keys.test.ts —— 管理侧 API 密钥签发 / 列表 / 撤销。
// 覆盖：匿名 401、签发成功且只存哈希、参数校验、列表不泄露 token、撤销生效。
import { describe, it, expect, beforeAll } from "vitest";

import { app } from "../../app";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { signJwt } from "../../lib/jwt";
import { generateApiKey, hashApiKey } from "../../lib/api-key-auth";

const SECRET = "test-admin-secret-0123456789abcdef";
const TOKEN_RE = /^trk_live_[0-9a-f]{64}$/;

let AUTH_HEADERS: Record<string, string>;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH_HEADERS = { authorization: `Bearer ${token}` };
});

function env(db: unknown) {
  return { ADMIN_JWT_SECRET: SECRET, DB: db } as any;
}

function post(init?: Record<string, unknown>, headers: Record<string, string> = {}) {
  return {
    method: "POST",
    headers: { ...AUTH_HEADERS, "content-type": "application/json", ...headers },
    body: JSON.stringify(init ?? {}),
  };
}

describe("POST /api/admin/api-keys", () => {
  it("匿名 → 401", async () => {
    const db = await createTestD1();
    const r = await app.request(
      "/api/admin/api-keys",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "x" }) },
      env(db),
    );
    expect(r.status).toBe(401);
  });

  it("签发成功 → 201，返回明文 token 一次，DB 只存哈希", async () => {
    const db = await createTestD1();
    const r = await app.request("/api/admin/api-keys", post({ name: "overview" }), env(db));
    expect(r.status).toBe(201);
    const body: any = await r.json();
    expect(body.ok).toBe(true);
    expect(body.token).toMatch(TOKEN_RE);
    expect(body.key).toMatchObject({ name: "overview", scope: "read:overview" });
    expect(body.key.token).toBeUndefined();
    expect(body.key.key_hash).toBeUndefined();

    const row = await db.prepare("SELECT key_hash FROM external_api_keys WHERE name = ?").bind("overview").first();
    expect(row.key_hash).toBe(await hashApiKey(body.token)); // 库里是哈希
    expect(row.key_hash).not.toBe(body.token); // 绝不是明文
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("name / scope 非法 → 400", async () => {
    const db = await createTestD1();
    const bad = [
      {},
      { name: "" },
      { name: "   " },
      { name: "x".repeat(65) },
      { name: "ok", scope: "admin:*" },
      { name: "ok", scope: "read:everything" },
    ];
    for (const init of bad) {
      const r = await app.request("/api/admin/api-keys", post(init), env(db));
      expect(r.status).toBe(400);
    }
  });
});

describe("GET /api/admin/api-keys", () => {
  it("列表不暴露 token / hash", async () => {
    const db = await createTestD1();
    const { token, keyPrefix } = generateApiKey();
    const keyHash = await hashApiKey(token);
    await db
      .prepare("INSERT INTO external_api_keys (id, name, scope, key_hash, key_prefix, created_by) VALUES (?,?,?,?,?,?)")
      .bind("k1", "overview", "read:overview", keyHash, keyPrefix, "admin")
      .run();

    const r = await app.request("/api/admin/api-keys", { headers: AUTH_HEADERS }, env(db));
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.ok).toBe(true);
    expect(body.keys.length).toBe(1);
    expect(body.keys[0]).toMatchObject({ id: "k1", scope: "read:overview", active: true, revoked: false });
    expect(body.keys[0].key_hash).toBeUndefined();
    expect(body.keys[0].token).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(token);
  });
});

describe("DELETE /api/admin/api-keys/:id", () => {
  it("撤销 → 200 且软撤销；重复撤销 → 404", async () => {
    const db = await createTestD1();
    const { token, keyPrefix } = generateApiKey();
    const keyHash = await hashApiKey(token);
    await db
      .prepare("INSERT INTO external_api_keys (id, name, scope, key_hash, key_prefix, created_by) VALUES (?,?,?,?,?,?)")
      .bind("k1", "overview", "read:overview", keyHash, keyPrefix, "admin")
      .run();

    const del = await app.request("/api/admin/api-keys/k1", { method: "DELETE", headers: AUTH_HEADERS }, env(db));
    expect(del.status).toBe(200);

    const row = await db.prepare("SELECT revoked_at FROM external_api_keys WHERE id = 'k1'").first();
    expect(row.revoked_at).not.toBeNull(); // 软撤销，不物理删除

    const del2 = await app.request("/api/admin/api-keys/k1", { method: "DELETE", headers: AUTH_HEADERS }, env(db));
    expect(del2.status).toBe(404);

    const missing = await app.request(
      "/api/admin/api-keys/no-such-id",
      { method: "DELETE", headers: AUTH_HEADERS },
      env(db),
    );
    expect(missing.status).toBe(404);
  });
});
