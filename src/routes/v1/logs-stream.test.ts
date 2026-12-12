import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app";
import { generateApiKey, hashApiKey } from "../../lib/api-key-auth";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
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

describe("Next-Gen v2 GET /api/v1/logs/:stream", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let readToken: string;

  beforeEach(async () => {
    DB = await createTestD1();
    readToken = await seedKey(DB, "logs-read", "agent:read");

    await DB.prepare(
      "INSERT INTO conversions (conversion_id, click_id, campaign_id, offer_id, status, payout, revenue, conversion_type, created_at) VALUES ('conv-1', 'clk-1', '59', '259', 'approved', 2.5, 2.5, 'sale', '2026-12-12T10:00:00Z')",
    ).run();
    await DB.prepare(
      "INSERT INTO entity_revisions (id, entity_type, entity_id, action, before_json, after_json, actor_trace) VALUES ('rev-log-1', 'campaign', '59', 'v1_entity_patch', '{}', '{\"state\":\"active\"}', 'buyer:bot:run-log-1')",
    ).run();
  });

  function makeEnv(): Env {
    return { DB } as unknown as Env;
  }

  it("enforces agent:read, rejects unknown stream with 400, and queries conversions & audit streams cleanly", async () => {
    const anon = await app.request("/api/v1/logs/conversions", {}, makeEnv());
    expect(anon.status).toBe(401);

    const bad = await app.request(
      "/api/v1/logs/unknown_stream",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(bad.status).toBe(400);

    const conv = await app.request(
      "/api/v1/logs/conversions?limit=10",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(conv.status).toBe(200);
    expect(conv.headers.get("cache-control")).toContain("no-store");
    const convBody = (await conv.json()) as {
      ok: boolean;
      data: { stream: string; items: Array<{ click_id: string; status: string }> };
    };
    expect(convBody.ok).toBe(true);
    expect(convBody.data.stream).toBe("conversions");
    expect(convBody.data.items).toHaveLength(1);
    expect(convBody.data.items[0]).toMatchObject({ click_id: "clk-1", status: "approved" });

    const audit = await app.request(
      "/api/v1/logs/audit?limit=5",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(audit.status).toBe(200);
    const auditBody = (await audit.json()) as {
      ok: boolean;
      data: { stream: string; items: Array<{ id: string; actor_trace: string }> };
    };
    expect(auditBody.data.stream).toBe("audit");
    expect(auditBody.data.items[0]).toMatchObject({ id: "rev-log-1", actor_trace: "buyer:bot:run-log-1" });
  });
});
