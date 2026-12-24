import { describe, expect, it, vi } from "vitest";
import type { DbLike } from "../infra/db";
import {
  chunkItems,
  d1ResultRows,
  d1StatementChanged,
  executeChunkedD1Batch,
  isCanonicalUtcIso,
  isWholeHourIso,
  runHourlySnapshotBatch,
  runHourlySnapshotPipeline,
  wholeHourRange,
} from "./hourly-snapshot-pipeline";

function createMockDb(batchImpl?: (stmts: D1PreparedStatement[]) => Promise<D1Result[]>): DbLike {
  return {
    prepare(sql: string) {
      const stmt = {
        sql,
        bindings: [] as unknown[],
        bind(...args: unknown[]) {
          stmt.bindings = args;
          return stmt;
        },
      };
      return stmt as unknown as D1PreparedStatement;
    },
    batch: batchImpl ?? (async (stmts) => stmts.map(() => ({ success: true, meta: { changes: 1 } }) as D1Result)),
  } as unknown as DbLike;
}

describe("hourly-snapshot-pipeline (#1746 C1-3)", () => {
  it("validates whole-hour and canonical UTC ISO timestamps and builds 1h ranges", () => {
    expect(isWholeHourIso("2026-12-24T05:00:00.000Z")).toBe(true);
    expect(isWholeHourIso("2026-12-24T05:30:00.000Z")).toBe(false);
    expect(isCanonicalUtcIso("2026-12-24T05:12:34.567Z")).toBe(true);
    expect(isCanonicalUtcIso("2026-12-24T05:12:34+08:00")).toBe(false);
    expect(wholeHourRange("2026-12-24T05:00:00.000Z")).toEqual({
      from: "2026-12-24T05:00:00.000Z",
      to: "2026-12-24T06:00:00.000Z",
    });
  });

  it("decodes D1 result rows and detects single-row changes safely", () => {
    expect(d1ResultRows({ success: true, results: [{ id: 1 }] } as unknown as D1Result)).toEqual([{ id: 1 }]);
    expect(d1ResultRows({ success: false, results: [] } as unknown as D1Result)).toBeNull();
    expect(d1StatementChanged({ success: true, meta: { changes: 1 } } as unknown as D1Result)).toBe(true);
    expect(d1StatementChanged({ success: true, meta: { changes: 0 } } as unknown as D1Result)).toBe(false);
    expect(chunkItems([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("executes chunked batches, honors deadline, and detects lease loss when requireAllChanged is set", async () => {
    const batchCalls: number[] = [];
    const db = createMockDb(async (stmts) => {
      batchCalls.push(stmts.length);
      return stmts.map(() => ({ success: true, meta: { changes: 1 } }) as D1Result);
    });
    const ok = await executeChunkedD1Batch(db, [1, 2, 3, 4, 5], (n) => db.prepare("INSERT ?").bind(n), {
      chunkSize: 2,
      requireAllChanged: true,
    });
    expect(ok).toEqual({ ok: true, written: 5 });
    expect(batchCalls).toEqual([2, 2, 1]);

    const expired = await executeChunkedD1Batch(db, [1], (n) => db.prepare("INSERT ?").bind(n), {
      deadlineAt: Date.now() - 1,
    });
    expect(expired).toEqual({ ok: false, code: "deadline_exceeded" });

    const lostDb = createMockDb(async () => [{ success: true, meta: { changes: 0 } } as D1Result]);
    const lost = await executeChunkedD1Batch(lostDb, [1], (n) => lostDb.prepare("INSERT ?").bind(n), {
      requireAllChanged: true,
    });
    expect(lost).toEqual({ ok: false, code: "lease_lost" });
  });

  it("runs single-hour and multi-hour snapshot pipelines with failure isolation and AbortSignal", async () => {
    const db = createMockDb();
    const failures: string[] = [];
    const spec = {
      name: "test-rollup",
      async loadHour(hourIso: string) {
        if (hourIso.includes("T02:")) throw new Error("ae timeout");
        return [hourIso];
      },
      buildPublication(hourIso: string, rows: string[]) {
        return { statements: [db.prepare("INSERT ?").bind(hourIso)], rowCount: rows.length };
      },
      async onFailure(res: { hour: string }) {
        failures.push(res.hour);
      },
    };

    const single = await runHourlySnapshotPipeline(db, spec, "2026-12-24T01:00:00.000Z");
    expect(single).toEqual({ hour: "2026-12-24T01:00:00.000Z", rows: 1, ok: true });

    const batch = await runHourlySnapshotBatch(db, spec, [
      "2026-12-24T01:00:00.000Z",
      "2026-12-24T02:00:00.000Z",
      "2026-12-24T03:00:00.000Z",
    ]);
    expect(batch).toEqual([
      { hour: "2026-12-24T01:00:00.000Z", rows: 1, ok: true },
      { hour: "2026-12-24T02:00:00.000Z", rows: 0, ok: false, error: "ae timeout" },
      { hour: "2026-12-24T03:00:00.000Z", rows: 1, ok: true },
    ]);
    expect(failures).toEqual(["2026-12-24T02:00:00.000Z"]);

    const controller = new AbortController();
    controller.abort(new Error("cron timed out"));
    const loadSpy = vi.fn();
    await expect(
      runHourlySnapshotBatch(db, { ...spec, loadHour: loadSpy }, ["2026-12-24T04:00:00.000Z"], {
        signal: controller.signal,
      }),
    ).rejects.toThrow("cron timed out");
    expect(loadSpy).not.toHaveBeenCalled();
  });
});
