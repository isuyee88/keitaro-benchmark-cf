/**
 * src/infra/db/index.test.ts —— D1 唯一入口门面契约测试。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";

import { createTestD1 } from "../../lib/testing/sqlite-d1";
import {
  D1_MAX_BIND_PARAMS,
  chunkedInQuery,
  dbSession,
  executeBatch,
  executeSql,
  isUniqueError,
  prepareStmt,
  queryAll,
  queryOne,
} from "./index";

describe("src/infra/db facade", () => {
  let db: Awaited<ReturnType<typeof createTestD1>> | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  it("executes CRUD and normalizes changes / null / empty array", async () => {
    db = await createTestD1();
    await executeSql(db, "CREATE TABLE IF NOT EXISTS tmp_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");

    const ins = await executeSql(db, "INSERT INTO tmp_kv (k, v) VALUES (?, ?)", ["a", "1"]);
    expect(ins.success).toBe(true);
    expect(ins.changes).toBe(1);

    const hit = await queryOne<{ k: string; v: string }>(db, "SELECT k, v FROM tmp_kv WHERE k = ?", ["a"]);
    expect(hit).toEqual({ k: "a", v: "1" });

    const miss = await queryOne<{ k: string }>(db, "SELECT k FROM tmp_kv WHERE k = ?", ["missing"]);
    expect(miss).toBeNull();

    const all = await queryAll<{ k: string }>(db, "SELECT k FROM tmp_kv ORDER BY k");
    expect(all).toEqual([{ k: "a" }]);

    const del = await executeSql(db, "DELETE FROM tmp_kv WHERE k = ?", ["a"]);
    expect(del.changes).toBe(1);
    expect(await queryAll(db, "SELECT k FROM tmp_kv")).toEqual([]);
  });

  it("rejects single statements exceeding D1_MAX_BIND_PARAMS", () => {
    const fakeDb = { prepare: vi.fn() };
    const tooMany = Array.from({ length: D1_MAX_BIND_PARAMS + 1 }, (_, i) => i);
    expect(() => prepareStmt(fakeDb, "SELECT ?", tooMany)).toThrow(/D1 bind limit exceeded/);
    expect(fakeDb.prepare).not.toHaveBeenCalled();
  });

  it("chunkedInQuery splits large ID lists safely under D1 bind limit", async () => {
    db = await createTestD1();
    await executeSql(db, "CREATE TABLE IF NOT EXISTS tmp_items (id INTEGER PRIMARY KEY, grp TEXT NOT NULL)");
    const stmts = Array.from({ length: 120 }, (_, i) =>
      prepareStmt(db!, "INSERT INTO tmp_items (id, grp) VALUES (?, ?)", [i + 1, i % 2 === 0 ? "even" : "odd"]),
    );
    await executeBatch(db, stmts);

    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const rows = await chunkedInQuery<{ id: number }>(
      db,
      (ph) => `SELECT id FROM tmp_items WHERE id IN (${ph}) AND grp = ? ORDER BY id`,
      ids,
      ["even"],
    );
    expect(rows).toHaveLength(60);
    expect(rows[0].id).toBe(1);
    expect(rows[59].id).toBe(119);
  });

  it("chunkedInQuery returns [] for empty ids and executeBatch returns [] for empty statements", async () => {
    const fakeDb = { prepare: vi.fn(), batch: vi.fn() };
    expect(await chunkedInQuery(fakeDb, (ph) => `SELECT * FROM t WHERE id IN (${ph})`, [])).toEqual([]);
    expect(await executeBatch(fakeDb, [])).toEqual([]);
    expect(fakeDb.prepare).not.toHaveBeenCalled();
    expect(fakeDb.batch).not.toHaveBeenCalled();
  });

  it("dbSession delegates to withSession when present and falls back cleanly when absent", () => {
    const session = { prepare: vi.fn(), batch: vi.fn(), getBookmark: vi.fn() };
    const withSession = vi.fn(() => session);
    expect(dbSession({ prepare: vi.fn(), withSession } as unknown as D1Database, "first-primary")).toBe(session);
    expect(withSession).toHaveBeenCalledWith("first-primary");

    const plain = { prepare: vi.fn() };
    expect(dbSession(plain, "first-unconstrained")).toBe(plain);
  });

  it("re-exports isUniqueError", () => {
    expect(isUniqueError(new Error("UNIQUE constraint failed: users.username"))).toBe(true);
    expect(isUniqueError(new Error("other"))).toBe(false);
  });
});
