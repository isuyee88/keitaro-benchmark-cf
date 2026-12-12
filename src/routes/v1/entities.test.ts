import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { generateApiKey, hashApiKey } from "../../lib/api-key-auth";
import type { Env } from "../../types";

async function seedKey(db: Awaited<ReturnType<typeof createTestD1>>, name: string, scope: string): Promise<string> {
  const { token, keyPrefix } = generateApiKey();
  const hash = await hashApiKey(token);
  await db
    .prepare(
      "INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'test', ?)",
    )
    .bind(crypto.randomUUID(), name, scope, hash, keyPrefix, new Date().toISOString())
    .run();
  return token;
}

describe("V1 Entities Read Contract (/api/v1/entities/:type)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let readToken: string;
  let overviewToken: string;

  beforeEach(async () => {
    DB = await createTestD1();
    readToken = await seedKey(DB, "test-read", "agent:read");
    overviewToken = await seedKey(DB, "test-overview", "read:overview");

    await DB.prepare(
      "INSERT INTO campaigns (id, name, state, alias) VALUES (101, 'Camp Active', 'active', 'c101')",
    ).run();
    await DB.prepare(
      "INSERT INTO campaigns (id, name, state, alias) VALUES (102, 'Camp Paused', 'inactive', 'c102')",
    ).run();
    await DB.prepare(
      "INSERT INTO offers (id, name, url, status) VALUES (201, 'Offer One', 'https://offer.example/1', 'active')",
    ).run();
  });

  function makeEnv(): Env {
    return { DB } as unknown as Env;
  }

  it("rejects unauthorized and read:overview scope with 401/403", async () => {
    const anon = await app.request("/api/v1/entities/campaign", {}, makeEnv());
    expect(anon.status).toBe(401);

    const forbidden = await app.request(
      "/api/v1/entities/campaign",
      { headers: { Authorization: `Bearer ${overviewToken}` } },
      makeEnv(),
    );
    expect(forbidden.status).toBe(403);
  });

  it("lists entities with agent:read, filters by state, and rejects unknown entity types with 400", async () => {
    const bad = await app.request(
      "/api/v1/entities/unknown_type",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(bad.status).toBe(400);

    const activeOnly = await app.request(
      "/api/v1/entities/campaign?state=active&limit=10",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(activeOnly.status).toBe(200);
    expect(activeOnly.headers.get("cache-control")).toContain("no-store");
    expect(activeOnly.headers.get("server-timing")).toContain("total;dur=");
    const body = (await activeOnly.json()) as {
      ok: boolean;
      data: { type: string; items: Array<{ id: string; name: string; state: string }> };
    };
    expect(body.ok).toBe(true);
    expect(body.data.type).toBe("campaign");
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0]).toMatchObject({ id: "101", name: "Camp Active", state: "active" });
  });

  it("reads a single entity by id and returns 404 when missing", async () => {
    const found = await app.request(
      "/api/v1/entities/offer/201",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(found.status).toBe(200);
    const body = (await found.json()) as { ok: boolean; data: { type: string; item: { id: string; name: string } } };
    expect(body.ok).toBe(true);
    expect(body.data.type).toBe("offer");
    expect(body.data.item).toMatchObject({ id: "201", name: "Offer One" });

    const missing = await app.request(
      "/api/v1/entities/offer/99999",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(missing.status).toBe(404);
  });
});
