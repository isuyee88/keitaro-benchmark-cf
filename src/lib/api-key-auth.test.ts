// src/lib/api-key-auth.test.ts —— 多作用域 Service API Key 鉴权与管理端点测试（TDD）。
import { describe, it, expect, beforeAll } from "vitest";
import { Hono } from "hono";

import { app } from "../app";
import type { Env } from "../types";
import { createTestD1 } from "./testing/sqlite-d1";
import { signJwt } from "./jwt";
import {
  SERVICE_API_SCOPES,
  isServiceApiScope,
  apiKeyPrincipalOf,
  requireApiKey,
  generateApiKey,
  hashApiKey,
  type ServiceApiScope,
} from "./api-key-auth";

const SECRET = "test-admin-secret-0123456789abcdef";

let AUTH_HEADERS: Record<string, string>;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH_HEADERS = { authorization: `Bearer ${token}` };
});

function adminEnv(db: unknown) {
  return { ADMIN_JWT_SECRET: SECRET, DB: db } as unknown as Env;
}

async function seedServiceKey(
  db: Awaited<ReturnType<typeof createTestD1>>,
  opts: { id: string; name?: string; scope: string; expires_at?: string | null; revoked_at?: string | null },
) {
  const { token, keyPrefix } = generateApiKey();
  const keyHash = await hashApiKey(token);
  await db
    .prepare(
      `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      opts.id,
      opts.name ?? opts.id,
      opts.scope,
      keyHash,
      keyPrefix,
      "admin",
      opts.expires_at ?? null,
      opts.revoked_at ?? null,
    )
    .run();
  return { token, keyHash, keyPrefix };
}

async function seedLegacyKey(
  db: Awaited<ReturnType<typeof createTestD1>>,
  opts: { id: string; name?: string; expires_at?: string | null; revoked_at?: string | null },
) {
  const { token, keyPrefix } = generateApiKey();
  const keyHash = await hashApiKey(token);
  await db
    .prepare(
      `INSERT INTO external_api_keys (id, name, scope, key_hash, key_prefix, created_by, expires_at, revoked_at)
       VALUES (?, ?, 'read:overview', ?, ?, ?, ?, ?)`,
    )
    .bind(opts.id, opts.name ?? opts.id, keyHash, keyPrefix, "admin", opts.expires_at ?? null, opts.revoked_at ?? null)
    .run();
  return { token, keyHash, keyPrefix };
}

function buildTestApp(requiredScope: ServiceApiScope | readonly ServiceApiScope[]) {
  const testApp = new Hono<{ Bindings: Env }>();
  testApp.use("/protected", requireApiKey(requiredScope));
  testApp.get("/protected", (c) => {
    const principal = apiKeyPrincipalOf(c);
    return c.json({ ok: true, principal });
  });
  return testApp;
}

describe("SERVICE_API_SCOPES & isServiceApiScope", () => {
  it("exports exact least-privilege scopes and validates strictly (fail-closed)", () => {
    expect(SERVICE_API_SCOPES).toEqual([
      "read:overview",
      "agent:read",
      "agent:operate",
      "agent:delete",
      "emdash:bridge",
    ]);

    for (const s of SERVICE_API_SCOPES) {
      expect(isServiceApiScope(s)).toBe(true);
    }

    for (const bad of ["", "admin:*", "read:everything", "agent:write", null, undefined, 123, {}]) {
      expect(isServiceApiScope(bad)).toBe(false);
    }
  });
});

describe("requireApiKey & apiKeyPrincipalOf", () => {
  it("legacy external_api_keys (read:overview) still authenticates GET /api/v1/overview and sets source='legacy'", async () => {
    const db = await createTestD1();
    const { token } = await seedLegacyKey(db, { id: "legacy-1", name: "legacy-overview" });

    const overviewRes = await app.request("/api/v1/overview", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as unknown as Env);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.headers.get("cache-control")).toBe("no-store");

    const testApp = buildTestApp("read:overview");
    const res = await testApp.request("/protected", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as unknown as Env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: boolean; principal: unknown };
    expect(body.principal).toEqual({
      id: "legacy-1",
      name: "legacy-overview",
      scope: "read:overview",
      source: "legacy",
    });
  });

  it("legacy external_api_keys gets 403 when hitting an endpoint requiring agent:operate", async () => {
    const db = await createTestD1();
    const { token } = await seedLegacyKey(db, { id: "legacy-2", name: "legacy-overview" });
    const testApp = buildTestApp("agent:operate");

    const res = await testApp.request("/protected", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as unknown as Env);
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: boolean; status: number; error: string };
    expect(body).toEqual({ ok: false, status: 403, error: "forbidden" });
  });

  it("service_api_keys with agent:read passes requireApiKey(['agent:read', 'agent:operate']) and gets 403 on requireApiKey('agent:operate')", async () => {
    const db = await createTestD1();
    const { token } = await seedServiceKey(db, { id: "svc-read", name: "feishu-reader", scope: "agent:read" });

    const multiScopeApp = buildTestApp(["agent:read", "agent:operate"]);
    const okRes = await multiScopeApp.request("/protected", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as unknown as Env);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    const okBody = (await okRes.json()) as { ok: boolean; principal: unknown };
    expect(okBody.principal).toEqual({
      id: "svc-read",
      name: "feishu-reader",
      scope: "agent:read",
      source: "service",
    });

    const operateOnlyApp = buildTestApp("agent:operate");
    const denyRes = await operateOnlyApp.request("/protected", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as unknown as Env);
    expect(denyRes.status).toBe(403);
    expect(denyRes.headers.get("cache-control")).toBe("no-store");
    const denyBody = (await denyRes.json()) as { ok: boolean; status: number; error: string };
    expect(denyBody).toEqual({ ok: false, status: 403, error: "forbidden" });
  });

  it("supports all 5 scopes independently (read:overview, agent:read, agent:operate, agent:delete, emdash:bridge)", async () => {
    const db = await createTestD1();
    for (const scope of SERVICE_API_SCOPES) {
      const { token } = await seedServiceKey(db, { id: `svc-${scope}`, name: `key-${scope}`, scope });
      const testApp = buildTestApp(scope);
      const res = await testApp.request("/protected", { headers: { authorization: `Bearer ${token}` } }, {
        DB: db,
      } as unknown as Env);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { principal: { scope: string; source: string } };
      expect(body.principal.scope).toBe(scope);
      expect(body.principal.source).toBe("service");
    }
  });

  it("missing, invalid, revoked, or expired keys return 401 with Cache-Control: no-store", async () => {
    const db = await createTestD1();
    const { token: revokedToken } = await seedServiceKey(db, {
      id: "svc-revoked",
      scope: "agent:read",
      revoked_at: "2026-01-01T00:00:00.000Z",
    });
    const { token: expiredToken } = await seedServiceKey(db, {
      id: "svc-expired",
      scope: "agent:read",
      expires_at: "2000-01-01T00:00:00.000Z",
    });

    const testApp = buildTestApp("agent:read");

    const missing = await testApp.request("/protected", {}, { DB: db } as unknown as Env);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(await missing.json()).toEqual({ ok: false, status: 401, error: "unauthorized" });

    const invalid = await testApp.request(
      "/protected",
      { headers: { authorization: `Bearer trk_live_${"a".repeat(64)}` } },
      { DB: db } as unknown as Env,
    );
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("cache-control")).toBe("no-store");
    expect(await invalid.json()).toEqual({ ok: false, status: 401, error: "unauthorized" });

    const revoked = await testApp.request("/protected", { headers: { authorization: `Bearer ${revokedToken}` } }, {
      DB: db,
    } as unknown as Env);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get("cache-control")).toBe("no-store");
    expect(await revoked.json()).toEqual({ ok: false, status: 401, error: "unauthorized" });

    const expired = await testApp.request("/protected", { headers: { authorization: `Bearer ${expiredToken}` } }, {
      DB: db,
    } as unknown as Env);
    expect(expired.status).toBe(401);
    expect(expired.headers.get("cache-control")).toBe("no-store");
    expect(await expired.json()).toEqual({ ok: false, status: 401, error: "key expired" });
  });

  it("apiKeyPrincipalOf returns null when middleware has not run", async () => {
    const testApp = new Hono<{ Bindings: Env }>();
    testApp.get("/unprotected", (c) => c.json({ principal: apiKeyPrincipalOf(c) }));
    const res = await testApp.request("/unprotected");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ principal: null });
  });

  it("returns 503 auth unavailable with Cache-Control: no-store on DB error", async () => {
    const brokenDb = {
      prepare() {
        throw new Error("DB down");
      },
    };
    const testApp = buildTestApp("agent:read");
    const res = await testApp.request(
      "/protected",
      { headers: { authorization: `Bearer trk_live_${"b".repeat(64)}` } },
      { DB: brokenDb } as unknown as Env,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: false, status: 503, error: "auth unavailable" });
  });

  it("rejects empty or unknown requiredScope eagerly (fail-closed) and denies unknown DB scope with 403", async () => {
    expect(() => requireApiKey([])).toThrow();
    expect(() => requireApiKey("admin:*" as ServiceApiScope)).toThrow();

    const fakeDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                return {
                  id: "tampered-1",
                  name: "tampered",
                  scope: "admin:*",
                  key_prefix: "trk_live_tampered",
                  created_by: "admin",
                  created_at: "2026-01-01T00:00:00.000Z",
                  last_used_at: null,
                  expires_at: null,
                  revoked_at: null,
                };
              },
            };
          },
        };
      },
    };
    const testApp = buildTestApp("agent:read");
    const res = await testApp.request(
      "/protected",
      { headers: { authorization: `Bearer trk_live_${"c".repeat(64)}` } },
      { DB: fakeDb } as unknown as Env,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: false, status: 403, error: "forbidden" });
  });
});

describe("Admin API key management (/api/admin/api-keys) multi-scope & dual-table", () => {
  it("POST issues multi-scope keys into service_api_keys with optional future expires_at and rejects invalid scope/expires_at", async () => {
    const db = await createTestD1();
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const okRes = await app.request(
      "/api/admin/api-keys",
      {
        method: "POST",
        headers: { ...AUTH_HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ name: "agent-ops", scope: "agent:operate", expires_at: futureIso }),
      },
      adminEnv(db),
    );
    expect(okRes.status).toBe(201);
    const created = (await okRes.json()) as {
      ok: boolean;
      token: string;
      key: { id: string; name: string; scope: string; expires_at: string | null };
    };
    expect(created.ok).toBe(true);
    expect(created.key.name).toBe("agent-ops");
    expect(created.key.scope).toBe("agent:operate");
    expect(created.key.expires_at).toBe(futureIso);

    const dbRow = (await db
      .prepare("SELECT id, scope, key_hash, expires_at FROM service_api_keys WHERE id = ?")
      .bind(created.key.id)
      .first()) as { id: string; scope: string; key_hash: string; expires_at: string | null } | null;
    expect(dbRow).not.toBeNull();
    expect(dbRow!.scope).toBe("agent:operate");
    expect(dbRow!.key_hash).toBe(await hashApiKey(created.token));
    expect(dbRow!.expires_at).toBe(futureIso);

    const invalidCases = [
      { name: "bad-scope", scope: "super:admin" },
      { name: "past-expiry", scope: "agent:read", expires_at: "2000-01-01T00:00:00.000Z" },
      { name: "garbage-expiry", scope: "agent:read", expires_at: "not-a-date" },
      { name: "non-string-expiry", scope: "agent:read", expires_at: 12345 },
      { name: "empty-string-expiry", scope: "agent:read", expires_at: "" },
    ];
    for (const payload of invalidCases) {
      const r = await app.request(
        "/api/admin/api-keys",
        {
          method: "POST",
          headers: { ...AUTH_HEADERS, "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
        adminEnv(db),
      );
      expect(r.status).toBe(400);
    }
  });

  it("GET lists keys merged from service_api_keys and external_api_keys sorted by created_at DESC without leaking hashes/tokens", async () => {
    const db = await createTestD1();
    const {
      token: legacyToken,
      keyHash: legacyHash,
      keyPrefix: legacyPrefix,
    } = await seedLegacyKey(db, {
      id: "legacy-k",
      name: "legacy-name",
    });
    await db
      .prepare("UPDATE external_api_keys SET created_at = ? WHERE id = 'legacy-k'")
      .bind("2026-01-01T00:00:00.000Z")
      .run();

    const {
      token: svcToken,
      keyHash: svcHash,
      keyPrefix: svcPrefix,
    } = await seedServiceKey(db, {
      id: "svc-k",
      name: "service-name",
      scope: "emdash:bridge",
    });
    await db
      .prepare("UPDATE service_api_keys SET created_at = ? WHERE id = 'svc-k'")
      .bind("2026-06-01T00:00:00.000Z")
      .run();

    const res = await app.request("/api/admin/api-keys", { headers: AUTH_HEADERS }, adminEnv(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      keys: Array<{ id: string; scope: string; prefix: string; active: boolean; revoked: boolean }>;
    };
    expect(body.ok).toBe(true);
    expect(body.keys.map((k) => k.id)).toEqual(["svc-k", "legacy-k"]);
    expect(body.keys[0]).toMatchObject({ id: "svc-k", scope: "emdash:bridge", prefix: svcPrefix, active: true });
    expect(body.keys[1]).toMatchObject({ id: "legacy-k", scope: "read:overview", prefix: legacyPrefix, active: true });

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(legacyToken);
    expect(serialized).not.toContain(legacyHash);
    expect(serialized).not.toContain(svcToken);
    expect(serialized).not.toContain(svcHash);
  });

  it("DELETE soft-revokes keys in service_api_keys and falls back to external_api_keys, returning 404 when absent or already revoked", async () => {
    const db = await createTestD1();
    await seedServiceKey(db, { id: "svc-del", scope: "agent:delete" });
    await seedLegacyKey(db, { id: "leg-del" });

    const r1 = await app.request(
      "/api/admin/api-keys/svc-del",
      { method: "DELETE", headers: AUTH_HEADERS },
      adminEnv(db),
    );
    expect(r1.status).toBe(200);
    const svcRow = (await db.prepare("SELECT revoked_at FROM service_api_keys WHERE id = 'svc-del'").first()) as {
      revoked_at: string | null;
    };
    expect(svcRow.revoked_at).not.toBeNull();

    const r1Again = await app.request(
      "/api/admin/api-keys/svc-del",
      { method: "DELETE", headers: AUTH_HEADERS },
      adminEnv(db),
    );
    expect(r1Again.status).toBe(404);

    const r2 = await app.request(
      "/api/admin/api-keys/leg-del",
      { method: "DELETE", headers: AUTH_HEADERS },
      adminEnv(db),
    );
    expect(r2.status).toBe(200);
    const legRow = (await db.prepare("SELECT revoked_at FROM external_api_keys WHERE id = 'leg-del'").first()) as {
      revoked_at: string | null;
    };
    expect(legRow.revoked_at).not.toBeNull();

    const r2Again = await app.request(
      "/api/admin/api-keys/leg-del",
      { method: "DELETE", headers: AUTH_HEADERS },
      adminEnv(db),
    );
    expect(r2Again.status).toBe(404);

    const rMissing = await app.request(
      "/api/admin/api-keys/non-existent",
      { method: "DELETE", headers: AUTH_HEADERS },
      adminEnv(db),
    );
    expect(rMissing.status).toBe(404);
  });
});
