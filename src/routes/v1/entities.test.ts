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

  it("PATCH /api/v1/entities/:type/:id enforces agent:operate, supports X-Dry-Run, idempotent replay, 409 mismatch, and writes entity_revisions", async () => {
    const operateToken = await seedKey(DB, "test-operate", "agent:operate");

    // 1) agent:read must get 403
    const denied = await app.request(
      "/api/v1/entities/campaign/101",
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${readToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-patch-1",
          "X-Actor-Trace": "buyer:bot:run-patch-1",
        },
        body: JSON.stringify({ state: "inactive" }),
      },
      makeEnv(),
    );
    expect(denied.status).toBe(403);

    // 2) X-Dry-Run: true returns diff without mutating DB
    const dry = await app.request(
      "/api/v1/entities/campaign/101",
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-patch-dry",
          "X-Actor-Trace": "buyer:bot:run-patch-dry",
          "X-Dry-Run": "true",
        },
        body: JSON.stringify({ state: "inactive", name: "Camp Dry" }),
      },
      makeEnv(),
    );
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as {
      ok: boolean;
      data: { dryRun: boolean; before: { state: string }; after: { state: string; name: string } };
    };
    expect(dryBody.ok).toBe(true);
    expect(dryBody.data.dryRun).toBe(true);
    expect(dryBody.data.before.state).toBe("active");
    expect(dryBody.data.after).toMatchObject({ state: "inactive", name: "Camp Dry" });
    const unchanged = (await DB.prepare("SELECT state, name FROM campaigns WHERE id = 101").first()) as {
      state: string;
      name: string;
    };
    expect(unchanged).toEqual({ state: "active", name: "Camp Active" });

    // 3) Real commit updates DB + records entity_revisions
    const committed = await app.request(
      "/api/v1/entities/campaign/101",
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-patch-commit-1",
          "X-Actor-Trace": "buyer:bot:run-patch-commit-1",
        },
        body: JSON.stringify({ state: "inactive" }),
      },
      makeEnv(),
    );
    expect(committed.status).toBe(200);
    const committedBody = (await committed.json()) as {
      ok: boolean;
      data: { dryRun: boolean; after: { state: string } };
      meta: { replayed?: boolean; revisionId?: string };
    };
    expect(committedBody.ok).toBe(true);
    expect(committedBody.data.dryRun).toBe(false);
    expect(committedBody.data.after.state).toBe("inactive");
    expect(committedBody.meta.replayed).toBe(false);
    expect(committedBody.meta.revisionId).toBeTruthy();

    const updated = (await DB.prepare("SELECT state FROM campaigns WHERE id = 101").first()) as { state: string };
    expect(updated.state).toBe("inactive");

    // 4) Same Idempotency-Key + same payload replays cleanly
    const replayed = await app.request(
      "/api/v1/entities/campaign/101",
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-patch-commit-1",
          "X-Actor-Trace": "buyer:bot:run-patch-commit-1",
        },
        body: JSON.stringify({ state: "inactive" }),
      },
      makeEnv(),
    );
    expect(replayed.status).toBe(200);
    const replayedBody = (await replayed.json()) as { meta: { replayed?: boolean } };
    expect(replayedBody.meta.replayed).toBe(true);

    // 5) Same Idempotency-Key + different payload returns 409
    const conflict = await app.request(
      "/api/v1/entities/campaign/101",
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-patch-commit-1",
          "X-Actor-Trace": "buyer:bot:run-patch-commit-1",
        },
        body: JSON.stringify({ state: "active" }),
      },
      makeEnv(),
    );
    expect(conflict.status).toBe(409);
  });

  it("POST /api/v1/entities/:type enforces agent:operate, supports X-Dry-Run, idempotency, and creates campaign/offer", async () => {
    const operateToken = await seedKey(DB, "test-operate-post", "agent:operate");

    const denied = await app.request(
      "/api/v1/entities/campaign",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${readToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-post-1",
          "X-Actor-Trace": "buyer:bot:run-post-1",
        },
        body: JSON.stringify({ name: "Denied Camp" }),
      },
      makeEnv(),
    );
    expect(denied.status).toBe(403);

    const dry = await app.request(
      "/api/v1/entities/campaign",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-post-dry",
          "X-Actor-Trace": "buyer:bot:run-post-dry",
          "X-Dry-Run": "true",
        },
        body: JSON.stringify({ name: "New Camp Dry", state: "inactive" }),
      },
      makeEnv(),
    );
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as { ok: boolean; data: { dryRun: boolean; item: { name: string } } };
    expect(dryBody.ok).toBe(true);
    expect(dryBody.data.dryRun).toBe(true);
    expect(dryBody.data.item.name).toBe("New Camp Dry");
    const dryRow = await DB.prepare("SELECT id FROM campaigns WHERE name = 'New Camp Dry'").first();
    expect(dryRow).toBeNull();

    const created = await app.request(
      "/api/v1/entities/offer",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-post-offer-1",
          "X-Actor-Trace": "buyer:bot:run-post-offer-1",
        },
        body: JSON.stringify({ name: "Created Offer", url: "https://offer.example/new", status: "active" }),
      },
      makeEnv(),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      ok: boolean;
      data: { dryRun: boolean; item: { id: string; name: string } };
      meta: { revisionId?: string; replayed?: boolean };
    };
    expect(createdBody.ok).toBe(true);
    expect(createdBody.data.item.name).toBe("Created Offer");
    expect(createdBody.meta.replayed).toBe(false);
    expect(createdBody.meta.revisionId).toBeTruthy();

    const replay = await app.request(
      "/api/v1/entities/offer",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-post-offer-1",
          "X-Actor-Trace": "buyer:bot:run-post-offer-1",
        },
        body: JSON.stringify({ name: "Created Offer", url: "https://offer.example/new", status: "active" }),
      },
      makeEnv(),
    );
    expect(replay.status).toBe(201);
    const replayBody = (await replay.json()) as { meta: { replayed?: boolean } };
    expect(replayBody.meta.replayed).toBe(true);
  });

  it("DELETE /api/v1/entities/:type/:id enforces agent:delete + X-Approval-Id gate, supports X-Dry-Run and soft-archives with revision", async () => {
    const operateToken = await seedKey(DB, "test-operate-del", "agent:operate");
    const deleteToken = await seedKey(DB, "test-delete", "agent:delete");

    // 1) agent:operate must get 403
    const opDenied = await app.request(
      "/api/v1/entities/campaign/102",
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-del-1",
          "X-Actor-Trace": "buyer:bot:run-del-1",
          "X-Approval-Id": "apr-123456",
        },
      },
      makeEnv(),
    );
    expect(opDenied.status).toBe(403);

    // 2) agent:delete without X-Approval-Id must fail closed with 403
    const noApproval = await app.request(
      "/api/v1/entities/campaign/102",
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${deleteToken}`,
          "Idempotency-Key": "idem-del-no-apr",
          "X-Actor-Trace": "buyer:bot:run-del-no-apr",
        },
      },
      makeEnv(),
    );
    expect(noApproval.status).toBe(403);

    // 3) X-Dry-Run: true does not archive
    const dryDel = await app.request(
      "/api/v1/entities/campaign/102",
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${deleteToken}`,
          "Idempotency-Key": "idem-del-dry",
          "X-Actor-Trace": "buyer:bot:run-del-dry",
          "X-Approval-Id": "apr-123456",
          "X-Dry-Run": "true",
        },
      },
      makeEnv(),
    );
    expect(dryDel.status).toBe(200);
    const stillThere = (await DB.prepare("SELECT archived_at FROM campaigns WHERE id = 102").first()) as {
      archived_at: string | null;
    };
    expect(stillThere.archived_at).toBeNull();

    // 4) Real delete soft-archives and records entity_revisions
    const deleted = await app.request(
      "/api/v1/entities/campaign/102",
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${deleteToken}`,
          "Idempotency-Key": "idem-del-commit",
          "X-Actor-Trace": "buyer:bot:run-del-commit",
          "X-Approval-Id": "apr-123456",
        },
      },
      makeEnv(),
    );
    expect(deleted.status).toBe(200);
    const deletedBody = (await deleted.json()) as {
      ok: boolean;
      data: { dryRun: boolean; archived: boolean };
      meta: { revisionId?: string };
    };
    expect(deletedBody.ok).toBe(true);
    expect(deletedBody.data.archived).toBe(true);
    expect(deletedBody.meta.revisionId).toBeTruthy();

    const archivedRow = (await DB.prepare("SELECT archived_at FROM campaigns WHERE id = 102").first()) as {
      archived_at: string | null;
    };
    expect(archivedRow.archived_at).toBeTruthy();
  });

  it("POST /api/v1/revisions/:revisionId/rollback enforces agent:operate, supports X-Dry-Run, restores prior state, and records new revision", async () => {
    const operateToken = await seedKey(DB, "test-operate-rb", "agent:operate");

    // Patch campaign 101 to inactive first to produce a revisionId
    const patchRes = await app.request(
      "/api/v1/entities/campaign/101",
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-rb-setup-1",
          "X-Actor-Trace": "buyer:bot:run-rb-setup",
        },
        body: JSON.stringify({ state: "inactive", name: "Camp Mutated" }),
      },
      makeEnv(),
    );
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { meta: { revisionId: string } };
    const revId = patchBody.meta.revisionId;

    // 1) agent:read must get 403
    const denied = await app.request(
      `/api/v1/revisions/${revId}/rollback`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${readToken}`,
          "Idempotency-Key": "idem-rb-deny",
          "X-Actor-Trace": "buyer:bot:run-rb-deny",
        },
      },
      makeEnv(),
    );
    expect(denied.status).toBe(403);

    // 2) Unknown revisionId returns 404
    const missing = await app.request(
      "/api/v1/revisions/non-existent-rev/rollback",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-rb-miss",
          "X-Actor-Trace": "buyer:bot:run-rb-miss",
        },
      },
      makeEnv(),
    );
    expect(missing.status).toBe(404);

    // 3) X-Dry-Run: true previews rollback without mutating DB
    const dry = await app.request(
      `/api/v1/revisions/${revId}/rollback`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-rb-dry",
          "X-Actor-Trace": "buyer:bot:run-rb-dry",
          "X-Dry-Run": "true",
        },
      },
      makeEnv(),
    );
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as { data: { dryRun: boolean; restored: { state: string; name: string } } };
    expect(dryBody.data.dryRun).toBe(true);
    expect(dryBody.data.restored).toMatchObject({ state: "active", name: "Camp Active" });
    const stillMutated = (await DB.prepare("SELECT state, name FROM campaigns WHERE id = 101").first()) as {
      state: string;
      name: string;
    };
    expect(stillMutated).toEqual({ state: "inactive", name: "Camp Mutated" });

    // 4) Real rollback restores original state and records new revision
    const committed = await app.request(
      `/api/v1/revisions/${revId}/rollback`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-rb-commit",
          "X-Actor-Trace": "buyer:bot:run-rb-commit",
        },
      },
      makeEnv(),
    );
    expect(committed.status).toBe(200);
    const committedBody = (await committed.json()) as {
      ok: boolean;
      data: { dryRun: boolean; restored: { state: string; name: string } };
      meta: { revisionId?: string; replayed?: boolean };
    };
    expect(committedBody.ok).toBe(true);
    expect(committedBody.data.dryRun).toBe(false);
    expect(committedBody.data.restored).toMatchObject({ state: "active", name: "Camp Active" });
    expect(committedBody.meta.revisionId).toBeTruthy();

    const restoredRow = (await DB.prepare("SELECT state, name FROM campaigns WHERE id = 101").first()) as {
      state: string;
      name: string;
    };
    expect(restoredRow).toEqual({ state: "active", name: "Camp Active" });
  });
});
