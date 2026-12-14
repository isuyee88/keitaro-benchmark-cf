// src/lib/v1-write-guard.test.ts —— V1 写操作三件套守卫（Idempotency-Key / X-Dry-Run / X-Actor-Trace）与 entity_revisions 原子记录测试（TDD）。
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Context } from "hono";

import { executeSql, prepareStmt, queryAll, queryOne, type DbLike } from "../infra/db";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  canonicalJson,
  executeIdempotentWrite,
  hashRequestPayload,
  parseWriteHeaders,
  revisionInsertStmt,
  type IdempotentWritePlan,
  type WriteEnvelopeHeaders,
} from "./v1-write-guard";

function mockHeaderContext(headers: Record<string, string | undefined>): Pick<Context, "req"> {
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) normalized.set(k.toLowerCase(), v);
  }
  return {
    req: {
      header(name?: string) {
        if (name === undefined) {
          return Object.fromEntries(normalized.entries());
        }
        return normalized.get(name.toLowerCase());
      },
    },
  } as unknown as Pick<Context, "req">;
}

describe("parseWriteHeaders", () => {
  it("parses valid headers with X-Dry-Run omitted / false / true (case-insensitive)", () => {
    const omitted = parseWriteHeaders(
      mockHeaderContext({
        "Idempotency-Key": "  idem-abc_123:01  ",
        "X-Actor-Trace": "  agent:key-1/run-42  ",
      }),
    );
    expect(omitted).toEqual({
      ok: true,
      headers: {
        idempotencyKey: "idem-abc_123:01",
        actorTrace: "agent:key-1/run-42",
        dryRun: false,
      },
    });

    const dryTrue = parseWriteHeaders(
      mockHeaderContext({
        "idempotency-key": "idem-2",
        "x-actor-trace": "agent:key-2",
        "x-dry-run": " TrUe ",
      }),
    );
    expect(dryTrue).toEqual({
      ok: true,
      headers: {
        idempotencyKey: "idem-2",
        actorTrace: "agent:key-2",
        dryRun: true,
      },
    });

    const dryFalse = parseWriteHeaders(
      mockHeaderContext({
        "Idempotency-Key": "idem-3",
        "X-Actor-Trace": "agent:key-3",
        "X-Dry-Run": "FALSE",
      }),
    );
    expect(dryFalse).toEqual({
      ok: true,
      headers: {
        idempotencyKey: "idem-3",
        actorTrace: "agent:key-3",
        dryRun: false,
      },
    });
  });

  it("rejects missing, empty, too-long, whitespace-containing, or non-ASCII Idempotency-Key", () => {
    const cases = [undefined, "", "   ", "has space", "a".repeat(129), "ctrl\x07char", "中文key"];
    for (const key of cases) {
      const res = parseWriteHeaders(
        mockHeaderContext({
          "Idempotency-Key": key,
          "X-Actor-Trace": "agent:ok",
        }),
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.code).toBeTruthy();
        expect(res.error).toBeTruthy();
      }
    }
  });

  it("rejects missing, empty, too-long, whitespace-containing, or non-ASCII X-Actor-Trace", () => {
    const cases = [undefined, "", "   ", "agent trace", "x".repeat(193), "bad\ttrace", "agent:非ASCII"];
    for (const trace of cases) {
      const res = parseWriteHeaders(
        mockHeaderContext({
          "Idempotency-Key": "idem-ok",
          "X-Actor-Trace": trace,
        }),
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.code).toBeTruthy();
        expect(res.error).toBeTruthy();
      }
    }
  });

  it("rejects invalid X-Dry-Run values with 400 invalid_dry_run_header", () => {
    for (const bad of ["", "   ", "1", "0", "yes", "no", "truthy"]) {
      const res = parseWriteHeaders(
        mockHeaderContext({
          "Idempotency-Key": "idem-ok",
          "X-Actor-Trace": "agent:ok",
          "X-Dry-Run": bad,
        }),
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.code).toBe("invalid_dry_run_header");
      }
    }
  });
});

describe("canonicalJson & hashRequestPayload", () => {
  it("produces identical canonical JSON and SHA-256 hash regardless of object key order and omits undefined", async () => {
    const a = { z: 1, a: { d: 4, b: undefined, c: [3, 1, { y: true, x: null }] }, omit: undefined };
    const b = { a: { c: [3, 1, { x: null, y: true }], d: 4 }, z: 1 };

    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(canonicalJson(a)).toBe('{"a":{"c":[3,1,{"x":null,"y":true}],"d":4},"z":1}');

    const h1 = await hashRequestPayload("post", "/api/v1/campaigns/1", a);
    const h2 = await hashRequestPayload("POST", "/api/v1/campaigns/1", b);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);

    // Array order matters
    const c = { a: { c: [1, 3, { x: null, y: true }], d: 4 }, z: 1 };
    const h3 = await hashRequestPayload("POST", "/api/v1/campaigns/1", c);
    expect(h3).not.toBe(h1);

    // Method & path are part of the hash
    const hMethod = await hashRequestPayload("PATCH", "/api/v1/campaigns/1", b);
    const hPath = await hashRequestPayload("POST", "/api/v1/campaigns/2", b);
    expect(hMethod).not.toBe(h1);
    expect(hPath).not.toBe(h1);
  });
});

describe("executeIdempotentWrite", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
    await executeSql(
      db,
      `CREATE TABLE IF NOT EXISTS guard_test_items (
         id TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         status TEXT NOT NULL
       )`,
    );
  });

  afterEach(() => {
    db?.close?.();
  });

  function makeHeaders(overrides: Partial<WriteEnvelopeHeaders> = {}): WriteEnvelopeHeaders {
    return {
      idempotencyKey: "idem-key-001",
      dryRun: false,
      actorTrace: "agent:test-runner",
      ...overrides,
    };
  }

  it("X-Dry-Run: true invokes plan and dryRunBody without writing any domain, revision, or idempotency rows", async () => {
    let planCalls = 0;
    const outcome = await executeIdempotentWrite(db, {
      headers: makeHeaders({ dryRun: true, idempotencyKey: "idem-dry-1" }),
      method: "POST",
      path: "/api/v1/items",
      payload: { id: "item-1", name: "Dry Item", status: "active" },
      nowMs: Date.parse("2026-12-12T10:00:00.000Z"),
      plan: (): IdempotentWritePlan<{ ok: boolean; dryRun?: boolean; itemId: string }> => {
        planCalls += 1;
        return {
          statusCode: 201,
          responseBody: { ok: true, itemId: "item-1" },
          statements: [
            prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
              "item-1",
              "Dry Item",
              "active",
            ]),
          ],
          revisions: [
            {
              entityType: "item",
              entityId: "item-1",
              action: "create",
              before: null,
              after: { id: "item-1", name: "Dry Item", status: "active" },
              actorTrace: "agent:test-runner",
            },
          ],
        };
      },
      dryRunBody: (planned) => ({ ...planned.responseBody, dryRun: true }),
    });

    expect(planCalls).toBe(1);
    expect(outcome).toEqual({
      kind: "dry_run",
      statusCode: 201,
      body: { ok: true, itemId: "item-1", dryRun: true },
    });

    const items = await queryAll(db, "SELECT * FROM guard_test_items");
    const revs = await queryAll(db, "SELECT * FROM entity_revisions");
    const idems = await queryAll(db, "SELECT * FROM api_idempotency_keys");
    expect(items).toHaveLength(0);
    expect(revs).toHaveLength(0);
    expect(idems).toHaveLength(0);
  });

  it("live commit atomically writes domain row, entity_revisions, and api_idempotency_keys", async () => {
    const nowMs = Date.parse("2026-12-12T10:00:00.000Z");
    const outcome = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-live-1", actorTrace: "agent:svc-key-7" }),
      method: "post",
      path: "/api/v1/items",
      payload: { id: "item-10", name: "Live Item", status: "active" },
      nowMs,
      ttlSeconds: 3600,
      plan: () => ({
        statusCode: 201,
        responseBody: { ok: true, id: "item-10", status: "active" },
        statements: [
          prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
            "item-10",
            "Live Item",
            "active",
          ]),
        ],
        revisions: [
          {
            entityType: "item",
            entityId: "item-10",
            action: "create",
            before: null,
            after: { id: "item-10", name: "Live Item", status: "active" },
            actorTrace: "agent:svc-key-7",
          },
        ],
      }),
    });

    expect(outcome.kind).toBe("committed");
    if (outcome.kind !== "committed") throw new Error("expected committed");
    expect(outcome.statusCode).toBe(201);
    expect(outcome.body).toEqual({ ok: true, id: "item-10", status: "active" });
    expect(outcome.replayed).toBe(false);
    expect(outcome.revisionIds).toHaveLength(1);
    const revId = outcome.revisionIds[0];
    expect(revId).toBeTruthy();

    const item = await queryOne<{ id: string; name: string; status: string }>(
      db,
      "SELECT id, name, status FROM guard_test_items WHERE id = ?",
      ["item-10"],
    );
    expect(item).toEqual({ id: "item-10", name: "Live Item", status: "active" });

    const rev = await queryOne<{
      id: string;
      entity_type: string;
      entity_id: string;
      action: string;
      before_json: string | null;
      after_json: string | null;
      actor_trace: string;
      idempotency_key: string | null;
    }>(db, "SELECT * FROM entity_revisions WHERE id = ?", [revId]);
    expect(rev).toMatchObject({
      id: revId,
      entity_type: "item",
      entity_id: "item-10",
      action: "create",
      before_json: null,
      after_json: JSON.stringify({ id: "item-10", name: "Live Item", status: "active" }),
      actor_trace: "agent:svc-key-7",
      idempotency_key: "idem-live-1",
    });

    const idem = await queryOne<{
      key: string;
      method: string;
      path: string;
      request_hash: string;
      status_code: number;
      response_json: string;
      revision_id: string | null;
      created_at: string;
      expires_at: string;
    }>(db, "SELECT * FROM api_idempotency_keys WHERE key = ?", ["idem-live-1"]);
    expect(idem).toMatchObject({
      key: "idem-live-1",
      method: "POST",
      path: "/api/v1/items",
      status_code: 201,
      response_json: JSON.stringify({ ok: true, id: "item-10", status: "active" }),
      revision_id: revId,
      created_at: "2026-12-12T10:00:00.000Z",
      expires_at: "2026-12-12T11:00:00.000Z",
    });
  });

  it("replays cached response with replayed: true for same payload (different key order) without calling plan again", async () => {
    let planCalls = 0;
    const nowMs = Date.parse("2026-12-12T10:00:00.000Z");

    const first = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-replay-1" }),
      method: "POST",
      path: "/api/v1/items",
      payload: { a: 1, b: { y: 2, x: 3 } },
      nowMs,
      plan: () => {
        planCalls += 1;
        return {
          statusCode: 201,
          responseBody: { ok: true, created: "item-r1" },
          statements: [
            prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
              "item-r1",
              "Replay",
              "active",
            ]),
          ],
          revisions: [
            {
              id: "rev-fixed-1",
              entityType: "item",
              entityId: "item-r1",
              action: "create",
              before: null,
              after: { id: "item-r1" },
              actorTrace: "agent:test-runner",
            },
          ],
        };
      },
    });
    expect(first.kind).toBe("committed");
    expect(planCalls).toBe(1);

    // Second call with reordered keys & undefined property
    const second = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-replay-1" }),
      method: "post",
      path: "/api/v1/items",
      payload: { b: { x: 3, y: 2, ignored: undefined }, a: 1 },
      nowMs: nowMs + 60_000,
      plan: () => {
        planCalls += 1;
        throw new Error("plan should not be called on replay");
      },
    });

    expect(planCalls).toBe(1);
    expect(second).toEqual({
      kind: "replayed",
      statusCode: 201,
      body: { ok: true, created: "item-r1" },
      revisionId: "rev-fixed-1",
      replayed: true,
    });
  });

  it("returns 409 idempotency_payload_mismatch when reusing active key with different payload, method, or path", async () => {
    const nowMs = Date.parse("2026-12-12T10:00:00.000Z");

    await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-conflict-1" }),
      method: "POST",
      path: "/api/v1/items",
      payload: { name: "Original" },
      nowMs,
      plan: () => ({
        responseBody: { ok: true },
        statements: [
          prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
            "item-c1",
            "Original",
            "active",
          ]),
        ],
      }),
    });

    // Different body
    let planCalls = 0;
    const diffBody = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-conflict-1" }),
      method: "POST",
      path: "/api/v1/items",
      payload: { name: "Mutated" },
      nowMs: nowMs + 1000,
      plan: () => {
        planCalls += 1;
        return { responseBody: { ok: true }, statements: [] };
      },
    });
    expect(diffBody).toMatchObject({
      kind: "conflict",
      statusCode: 409,
      code: "idempotency_payload_mismatch",
    });

    // Different method
    const diffMethod = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-conflict-1" }),
      method: "PATCH",
      path: "/api/v1/items",
      payload: { name: "Original" },
      nowMs: nowMs + 1000,
      plan: () => {
        planCalls += 1;
        return { responseBody: { ok: true }, statements: [] };
      },
    });
    expect(diffMethod.kind).toBe("conflict");

    // Different path
    const diffPath = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-conflict-1" }),
      method: "POST",
      path: "/api/v1/other",
      payload: { name: "Original" },
      nowMs: nowMs + 1000,
      plan: () => {
        planCalls += 1;
        return { responseBody: { ok: true }, statements: [] };
      },
    });
    expect(diffPath.kind).toBe("conflict");
    expect(planCalls).toBe(0);
  });

  it("allows reusing an expired Idempotency-Key cleanly with a new payload", async () => {
    const t0 = Date.parse("2026-12-12T10:00:00.000Z");

    const first = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-expire-1" }),
      method: "POST",
      path: "/api/v1/items",
      payload: { id: "item-e1", name: "First" },
      nowMs: t0,
      ttlSeconds: 60,
      plan: () => ({
        statusCode: 201,
        responseBody: { ok: true, gen: 1 },
        statements: [
          prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
            "item-e1",
            "First",
            "active",
          ]),
        ],
      }),
    });
    expect(first.kind).toBe("committed");

    // Exactly at expiry (expires_at <= nowIso) -> can be reused with different payload
    const tExpired = t0 + 60_000;
    const second = await executeIdempotentWrite(db, {
      headers: makeHeaders({ idempotencyKey: "idem-expire-1" }),
      method: "POST",
      path: "/api/v1/items",
      payload: { id: "item-e2", name: "Second" },
      nowMs: tExpired,
      ttlSeconds: 60,
      plan: () => ({
        statusCode: 201,
        responseBody: { ok: true, gen: 2 },
        statements: [
          prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
            "item-e2",
            "Second",
            "active",
          ]),
        ],
      }),
    });

    expect(second.kind).toBe("committed");
    if (second.kind === "committed") {
      expect(second.body).toEqual({ ok: true, gen: 2 });
    }
    const items = await queryAll(db, "SELECT id FROM guard_test_items ORDER BY id");
    expect(items).toEqual([{ id: "item-e1" }, { id: "item-e2" }]);
  });

  it("rolls back entity_revisions and api_idempotency_keys atomically when a domain statement fails", async () => {
    // Seed an existing row so a duplicate PK insert fails inside executeBatch
    await executeSql(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
      "item-dup",
      "Existing",
      "active",
    ]);

    await expect(
      executeIdempotentWrite(db, {
        headers: makeHeaders({ idempotencyKey: "idem-fail-1" }),
        method: "POST",
        path: "/api/v1/items",
        payload: { id: "item-dup" },
        plan: () => ({
          responseBody: { ok: true },
          statements: [
            prepareStmt(db, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
              "item-dup",
              "Duplicate",
              "active",
            ]),
          ],
          revisions: [
            {
              entityType: "item",
              entityId: "item-dup",
              action: "create",
              before: null,
              after: { id: "item-dup" },
              actorTrace: "agent:test-runner",
            },
          ],
        }),
      }),
    ).rejects.toThrow(/UNIQUE constraint failed/i);

    const revs = await queryAll(db, "SELECT * FROM entity_revisions");
    const idems = await queryAll(db, "SELECT * FROM api_idempotency_keys");
    expect(revs).toHaveLength(0);
    expect(idems).toHaveLength(0);
  });

  it("handles concurrent PK race on api_idempotency_keys by re-reading and returning replayed or conflict", async () => {
    const nowMs = Date.parse("2026-12-12T10:00:00.000Z");
    const racingKey = "idem-race-1";

    // Simulate another writer inserting the same active key between our initial SELECT and executeBatch.
    const samePayload = { id: "item-race", v: 1 };
    const racingHash = await hashRequestPayload("POST", "/api/v1/items", samePayload);

    const raceDb: DbLike = {
      prepare: db.prepare.bind(db),
      batch: async (stmts) => {
        // Inject the concurrent winner right before our batch runs (only once)
        const exists = await queryOne(db, "SELECT key FROM api_idempotency_keys WHERE key = ?", [racingKey]);
        if (!exists) {
          await executeSql(
            db,
            `INSERT INTO api_idempotency_keys (key, method, path, request_hash, status_code, response_json, revision_id, created_at, expires_at)
             VALUES (?, 'POST', '/api/v1/items', ?, 201, ?, 'rev-winner', ?, ?)`,
            [
              racingKey,
              racingHash,
              JSON.stringify({ ok: true, winner: true }),
              "2026-12-12T10:00:00.000Z",
              "2026-12-13T10:00:00.000Z",
            ],
          );
        }
        return db.batch(stmts);
      },
    };

    const replayedOutcome = await executeIdempotentWrite(raceDb, {
      headers: makeHeaders({ idempotencyKey: racingKey }),
      method: "POST",
      path: "/api/v1/items",
      payload: samePayload,
      nowMs,
      plan: () => ({
        statusCode: 201,
        responseBody: { ok: true, winner: false },
        statements: [
          prepareStmt(raceDb, "INSERT INTO guard_test_items (id, name, status) VALUES (?, ?, ?)", [
            "item-race-loser",
            "Loser",
            "active",
          ]),
        ],
      }),
    });

    expect(replayedOutcome).toEqual({
      kind: "replayed",
      statusCode: 201,
      body: { ok: true, winner: true },
      revisionId: "rev-winner",
      replayed: true,
    });
    // Loser domain row must NOT exist
    expect(await queryOne(db, "SELECT * FROM guard_test_items WHERE id = ?", ["item-race-loser"])).toBeNull();

    // Now simulate a concurrent race with a DIFFERENT payload -> conflict 409
    const racingKey2 = "idem-race-2";
    const otherHash = await hashRequestPayload("POST", "/api/v1/items", { id: "other" });
    const conflictRaceDb: DbLike = {
      prepare: db.prepare.bind(db),
      batch: async (stmts) => {
        const exists = await queryOne(db, "SELECT key FROM api_idempotency_keys WHERE key = ?", [racingKey2]);
        if (!exists) {
          await executeSql(
            db,
            `INSERT INTO api_idempotency_keys (key, method, path, request_hash, status_code, response_json, revision_id, created_at, expires_at)
             VALUES (?, 'POST', '/api/v1/items', ?, 201, '{}', NULL, ?, ?)`,
            [racingKey2, otherHash, "2026-12-12T10:00:00.000Z", "2026-12-13T10:00:00.000Z"],
          );
        }
        return db.batch(stmts);
      },
    };

    const conflictOutcome = await executeIdempotentWrite(conflictRaceDb, {
      headers: makeHeaders({ idempotencyKey: racingKey2 }),
      method: "POST",
      path: "/api/v1/items",
      payload: { id: "mine" },
      nowMs,
      plan: () => ({
        responseBody: { ok: true },
        statements: [],
      }),
    });
    expect(conflictOutcome).toMatchObject({
      kind: "conflict",
      statusCode: 409,
      code: "idempotency_payload_mismatch",
    });
  });

  it("revisionInsertStmt generates unique id when omitted and respects custom id", async () => {
    const autoRev = revisionInsertStmt(db, {
      entityType: "campaign",
      entityId: "42",
      action: "pause",
      before: { status: "active" },
      after: { status: "paused" },
      actorTrace: "agent:key-9",
      idempotencyKey: null,
    });
    expect(autoRev.id).toBeTruthy();

    const explicitRev = revisionInsertStmt(db, {
      id: "rev-explicit-1",
      entityType: "campaign",
      entityId: "42",
      action: "resume",
      before: undefined,
      after: { status: "active" },
      actorTrace: "agent:key-9",
      idempotencyKey: "idem-x",
    });
    expect(explicitRev.id).toBe("rev-explicit-1");

    await db.batch([autoRev.stmt, explicitRev.stmt]);

    const rows = await queryAll<{ id: string; before_json: string | null; after_json: string | null }>(
      db,
      "SELECT id, before_json, after_json FROM entity_revisions ORDER BY id",
    );
    expect(rows).toHaveLength(2);
    const expRow = rows.find((r) => r.id === "rev-explicit-1");
    expect(expRow?.before_json).toBeNull();
    expect(expRow?.after_json).toBe(JSON.stringify({ status: "active" }));
  });
});
