/**
 * src/infra/db/usage.test.ts —— D1 用量归因包装层契约测试。
 */
import { describe, expect, it } from "vitest";

import { createDbUsage, formatDbUsage, wrapDbWithUsage } from "./usage";

function fakeDb() {
  const calls: string[] = [];
  const statement = (sql: string) => ({
    sql,
    bind(...params: unknown[]) {
      calls.push(`bind:${sql}:${params.length}`);
      return this;
    },
    async all() {
      calls.push(`all:${sql}`);
      return { success: true, results: [{ id: 1 }], meta: { rows_read: 12, rows_written: 0, duration: 1.5 } };
    },
    async first() {
      calls.push(`first:${sql}`);
      return { id: 1 };
    },
    async run() {
      calls.push(`run:${sql}`);
      return { success: true, meta: { rows_read: 0, rows_written: 3, duration: 0.5, changes: 3 } };
    },
  });
  const db = {
    prepare: (sql: string) => statement(sql),
    async batch(statements: unknown[]) {
      calls.push(`batch:${statements.length}`);
      return [
        { success: true, meta: { rows_read: 7, rows_written: 1, duration: 2 } },
        { success: true, meta: { rows_read: 5, rows_written: 0, duration: 1 } },
      ];
    },
    withSession(constraint?: string) {
      calls.push(`withSession:${constraint}`);
      return db;
    },
  };
  return { calls, db };
}

describe("src/infra/db/usage", () => {
  it("all/run/batch 累加 meta，bind 后仍被包装", async () => {
    const { db } = fakeDb();
    const usage = createDbUsage();
    const wrapped = wrapDbWithUsage(db, usage);

    const rows = (await wrapped.prepare("SELECT 1").bind(1).all()) as { results: unknown[] };
    expect(rows.results).toEqual([{ id: 1 }]);
    await wrapped.prepare("UPDATE x").run();
    await wrapped.batch([wrapped.prepare("a"), wrapped.prepare("b")]);
    await wrapped.prepare("SELECT 2").first();

    expect(usage.queries).toBe(5);
    expect(usage.rowsRead).toBe(12 + 7 + 5);
    expect(usage.rowsWritten).toBe(3 + 1);
    expect(usage.durationMs).toBe(1.5 + 0.5 + 2 + 1);
    expect(formatDbUsage(usage)).toBe("q=5 r=24 w=4");
  });

  it("withSession 返回值继续计入同一 usage", async () => {
    const { db, calls } = fakeDb();
    const usage = createDbUsage();
    const wrapped = wrapDbWithUsage(db, usage);
    const session = wrapped.withSession("first-primary") as typeof db;
    await session.prepare("SELECT 3").all();
    expect(usage.queries).toBe(1);
    expect(usage.rowsRead).toBe(12);
    expect(calls).toContain("withSession:first-primary");
  });

  it("缺失 meta 不炸，计数仍增加", async () => {
    const usage = createDbUsage();
    const bare = {
      prepare: (_sql?: string) => ({
        async all() {
          return { success: true };
        },
      }),
    };
    const wrapped = wrapDbWithUsage(bare, usage);
    await wrapped.prepare("SELECT 4").all();
    expect(usage.queries).toBe(1);
    expect(usage.rowsRead).toBe(0);
    expect(usage.rowsWritten).toBe(0);
  });
});
