import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { readFlowClickHistory, rollupFlowClickHour } from "./flow-click-ledger";
import { decodeFlowClickSource } from "./flow-click-ledger-query";
// @ts-expect-error Node built-ins are used only by the SQLite integration harness.
const { readFileSync } = await import("node:fs");

const scope = { resourceRole: "production", campaignId: "17" } as const;
const hour = "2026-11-09T10:00:00.000Z";
const nextHour = "2026-11-09T11:00:00.000Z";
const nowMs = Date.parse("2026-11-09T12:30:00.000Z");
const range = { sinceHourUtc: hour, untilIso: "2026-11-09T11:30:00.000Z" };
const source = (data: unknown[] = [{ flowId: "f1", clicks: 2.5 }]) => ({
  data,
  rows: data.length,
  statistics: { elapsed_ms: 1, rows_read: 3, bytes_read: 4 },
});

describe("#190 SQLite-backed complete Flow hour publication", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let query = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    if (!DB.raw.prepare("SELECT name FROM sqlite_master WHERE name='flow_click_ledger_hours'").get())
      DB.exec(readFileSync("migrations/0041_flow_click_ledger.sql", "utf8"));
    query = vi.fn().mockResolvedValue(source());
  });
  afterEach(() => DB.close());
  const env = () => ({ DB, ANALYTICS_SQL: { query } });
  const roll = (at = hour) => rollupFlowClickHour(env(), scope, at, { nowMs });
  const read = (requested = range) => readFlowClickHistory(DB, scope, requested, { nowMs });
  const snapshotCount = () => DB.raw.prepare("SELECT COUNT(*) AS n FROM flow_click_ledger_snapshots").get().n;

  it("publishes a durable receipt and supplies a disjoint real-time tail", async () => {
    const result = await roll();
    expect(result).toMatchObject({
      ok: true,
      receipt: { hourStartUtc: hour, groupCount: 1, totalClicks: 2.5, fence: 1 },
    });
    const history = await read();
    expect(history).toMatchObject({
      ok: true,
      state: "available",
      coverage: {
        complete: true,
        expectedHours: 1,
        coveredHours: 1,
        missingHours: 0,
        sinceHourUtc: hour,
        cutoffUtc: nextHour,
      },
      tail: { sinceIso: nextHour, untilIso: range.untilIso },
    });
    expect(history.ok && history.counts?.get("f1")).toBe(2.5);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("accepts exactly the conservative source-window boundary and refuses one millisecond older", async () => {
    const boundaryNow = Date.parse(hour) + 31 * 24 * 3_600_000;
    expect(await rollupFlowClickHour(env(), scope, hour, { nowMs: boundaryNow })).toMatchObject({ ok: true });
    expect(await rollupFlowClickHour(env(), scope, hour, { nowMs: boundaryNow + 1 })).toEqual({
      ok: false,
      code: "source_range_unavailable",
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("reads durable historical hours even after they leave the source backfill window", async () => {
    await roll();
    const later = await readFlowClickHistory(DB, scope, range, { nowMs: nowMs + 365 * 24 * 3_600_000 });
    expect(later).toMatchObject({ ok: true, state: "available" });
    expect(later.ok && later.counts?.get("f1")).toBe(2.5);
  });

  it("replaces a corrected hour instead of adding it twice or retaining disappeared groups", async () => {
    query.mockResolvedValueOnce(
      source([
        { flowId: "f1", clicks: 9 },
        { flowId: "f2", clicks: 4 },
      ]),
    );
    await roll();
    query.mockResolvedValueOnce(source([{ flowId: "f1", clicks: 3.75 }]));
    expect(await roll()).toMatchObject({ ok: true, receipt: { fence: 2, totalClicks: 3.75 } });
    const history = await read();
    expect(history.ok && [...history.counts!.entries()]).toEqual([["f1", 3.75]]);
    expect(snapshotCount()).toBe(2);
  });

  it("keeps complete empty hours as positive coverage evidence", async () => {
    query.mockResolvedValue(source([]));
    expect(await roll()).toMatchObject({ ok: true, receipt: { groupCount: 0, totalClicks: 0 } });
    expect(await read()).toMatchObject({
      ok: true,
      state: "available",
      counts: new Map(),
      coverage: { coveredHours: 1 },
    });
  });

  it("does not infer a missing historical hour from an empty tail or old rollup rows", async () => {
    await roll();
    const history = await read({ ...range, untilIso: "2026-11-09T12:30:00.000Z" });
    expect(history).toMatchObject({
      ok: true,
      state: "partial",
      counts: null,
      coverage: { complete: false, expectedHours: 2, coveredHours: 1, missingHours: 1 },
    });
    const absent = await read({ sinceHourUtc: "2026-11-08T10:00:00.000Z", untilIso: hour });
    expect(absent).toMatchObject({ ok: true, state: "unavailable", counts: null, coverage: { coveredHours: 0 } });
  });

  it("sums published historical hours and never includes the open tail", async () => {
    await roll();
    await roll(nextHour);
    const history = await read({ ...range, untilIso: new Date(nowMs).toISOString() });
    expect(history.ok && history.counts?.get("f1")).toBe(5);
    expect(history).toMatchObject({ coverage: { coveredHours: 2 }, tail: { sinceIso: "2026-11-09T12:00:00.000Z" } });
  });

  it("separates production, Preview and Campaign identities", async () => {
    await roll();
    const preview = await readFlowClickHistory(DB, { ...scope, resourceRole: "preview" }, range, { nowMs });
    const campaign = await readFlowClickHistory(DB, { ...scope, campaignId: "18" }, range, { nowMs });
    expect(preview).toMatchObject({ ok: true, state: "unavailable", counts: null });
    expect(campaign).toMatchObject({ ok: true, state: "unavailable", counts: null });
  });

  it("preserves the prior receipt after a source permission failure", async () => {
    await roll();
    query.mockRejectedValueOnce(new Error("401 private-account-token"));
    expect(await roll()).toEqual({ ok: false, code: "query_failed" });
    expect(snapshotCount()).toBe(1);
    const history = await read();
    expect(history.ok && history.counts?.get("f1")).toBe(2.5);
  });

  it.each([
    undefined,
    { data: null, rows: 0, statistics: source().statistics },
    { ...source([]), rows: 1 },
    { ...source([]), statistics: {} },
    source([{ flowId: "f1", clicks: -1 }]),
    source([{ flowId: "f1", clicks: "" }]),
    source([{ flowId: "f1", clicks: Infinity }]),
    source([
      { flowId: "f1", clicks: 1 },
      { flowId: "f1", clicks: 2 },
    ]),
    source([
      { flowId: "f1", clicks: Number.MAX_SAFE_INTEGER },
      { flowId: "f2", clicks: 1 },
    ]),
  ])("refuses malformed source data without publishing a zero: %j", async (response) => {
    query.mockResolvedValue(response);
    expect(await roll()).toEqual({ ok: false, code: "source_invalid_response" });
    expect(snapshotCount()).toBe(0);
    expect(await read()).toMatchObject({ ok: true, state: "unavailable", counts: null });
  });

  it("detects the LIMIT overflow sentinel rather than accepting a truncated hour", async () => {
    query.mockResolvedValue(source(Array.from({ length: 1001 }, (_, i) => ({ flowId: `f${i}`, clicks: 1 }))));
    expect(await roll()).toEqual({ ok: false, code: "group_overflow" });
    expect(snapshotCount()).toBe(0);
  });

  it("publishes the complete maximum group count within D1 parameter bounds", async () => {
    query.mockResolvedValue(source(Array.from({ length: 1000 }, (_, i) => ({ flowId: `f${i}`, clicks: 0.5 }))));
    expect(await roll()).toMatchObject({ ok: true, receipt: { groupCount: 1000, totalClicks: 500 } });
    const history = await read();
    expect(history.ok && history.counts?.size).toBe(1000);
  });

  it("rolls back header, rows and pointer together when a later row insertion fails", async () => {
    await roll();
    DB.exec(
      "CREATE TRIGGER ledger_write_failure BEFORE INSERT ON flow_click_ledger_counts WHEN NEW.flow_id='f2' BEGIN SELECT RAISE(ABORT,'private-data'); END",
    );
    query.mockResolvedValueOnce(
      source([
        { flowId: "f1", clicks: 9 },
        { flowId: "f2", clicks: 4 },
      ]),
    );
    expect(await roll()).toEqual({ ok: false, code: "publication_unknown" });
    expect(snapshotCount()).toBe(1);
    const history = await read();
    expect(history.ok && history.counts?.get("f1")).toBe(2.5);
  });

  it("fences a slow older source query after a newer attempt publishes", async () => {
    let release!: (value: ReturnType<typeof source>) => void;
    query.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const older = roll();
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    query.mockResolvedValueOnce(source([{ flowId: "f1", clicks: 4 }]));
    expect(await roll()).toMatchObject({ ok: true, receipt: { fence: 2 } });
    release(source([{ flowId: "f1", clicks: 99 }]));
    expect(await older).toEqual({ ok: false, code: "superseded" });
    const history = await read();
    expect(history.ok && history.counts?.get("f1")).toBe(4);
  });

  it("does not publish a source query that resolves after its timeout", async () => {
    let release!: (value: ReturnType<typeof source>) => void;
    query.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const result = rollupFlowClickHour(env(), scope, hour, { nowMs, timeoutMs: 30 });
    expect(await result).toEqual({ ok: false, code: "timeout" });
    release(source());
    await Promise.resolve();
    expect(snapshotCount()).toBe(0);
  });

  it("detects a broken published receipt instead of inventing historical zero", async () => {
    await roll();
    DB.exec("UPDATE flow_click_ledger_snapshots SET group_count=2");
    expect(await read()).toMatchObject({ ok: true, state: "unavailable", counts: null, coverage: { missingHours: 1 } });
  });

  it("uses one D1 batch for both historical SELECTs and bounds a failed read", async () => {
    await roll();
    const batch = vi.spyOn(DB, "batch");
    expect(await read()).toMatchObject({ ok: true, state: "available" });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(2);
    batch.mockResolvedValueOnce([
      { success: true, results: [] },
      { success: true, results: [] },
    ]);
    expect(await read()).toEqual({ ok: false, code: "history_invalid_response" });
    batch.mockRejectedValueOnce(new Error("private-database-details"));
    expect(await read()).toEqual({ ok: false, code: "query_failed" });
    batch.mockImplementationOnce(() => new Promise(() => {}));
    expect(await readFlowClickHistory(DB, scope, range, { nowMs, timeoutMs: 5 })).toEqual({
      ok: false,
      code: "timeout",
    });
  });

  it("rejects invalid or future history boundaries before issuing SQL", async () => {
    const batch = vi.spyOn(DB, "batch");
    expect(await read({ sinceHourUtc: "2026-11-09T10:30:00.000Z", untilIso: range.untilIso })).toEqual({
      ok: false,
      code: "invalid_range",
    });
    expect(await read({ sinceHourUtc: hour, untilIso: "2026-11-10T00:00:00.000Z" })).toEqual({
      ok: false,
      code: "invalid_range",
    });
    expect(batch).not.toHaveBeenCalled();
  });

  it("does not confuse a fake source's metadata with actual storage validity", () => {
    expect(
      decodeFlowClickSource({ ...source(), statistics: { elapsed_ms: 0, rows_read: NaN, bytes_read: 0 } }),
    ).toEqual({ ok: false, code: "source_invalid_response" });
  });
});
