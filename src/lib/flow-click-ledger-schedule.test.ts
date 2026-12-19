import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runFlowClickLedger } from "./flow-click-ledger-schedule";
import { readFlowClickHistory } from "./flow-click-ledger";
import { createTestD1 } from "./testing/sqlite-d1";
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { readFileSync } = await import("node:fs");
const nowMs = Date.parse("2026-11-10T01:07:00.000Z");
const createdAt = "2026-11-09T17:15:00.000Z";

describe("bounded permanent Flow ledger Cron work", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let env: ReturnType<typeof setup>;
  function setup() {
    return {
      DB,
      ENVIRONMENT: "prod",
      ANALYTICS_SQL: {
        query: vi.fn().mockResolvedValue({
          data: [{ flowId: "1", clicks: 2 }],
          rows: 1,
          statistics: { elapsed_ms: 1, rows_read: 1, bytes_read: 2 },
        }),
      },
    };
  }
  /** Scheduling cursor persisted in D1 app_meta (#665 M1: no KV binding). */
  function cursor(role = "production"): string | undefined {
    return DB.raw.prepare("SELECT value FROM app_meta WHERE key=?").get(`flow-click-ledger:cursor:${role}`)?.value;
  }
  function campaign(id: number, date = createdAt) {
    DB.raw.prepare("INSERT INTO campaigns(id,name) VALUES (?,?)").run(id, `Campaign ${id}`);
    DB.raw
      .prepare("INSERT INTO flows(id,campaign_id,name,created_at) VALUES (?,?,?,?)")
      .run(id, String(id), `Flow ${id}`, date);
  }
  beforeEach(async () => {
    DB = await createTestD1();
    if (!DB.raw.prepare("SELECT name FROM sqlite_master WHERE name='flow_click_ledger_hours'").get())
      DB.exec(readFileSync("migrations/0041_flow_click_ledger.sql", "utf8"));
    env = setup();
  });
  afterEach(() => {
    vi.useRealTimers();
    DB.close();
  });

  it("caps work, repairs missing hours, and reprocesses recent hours without adding totals twice", async () => {
    campaign(1);
    expect(await runFlowClickLedger(env as never, { nowMs })).toEqual({
      campaigns: 1,
      attempted: 6,
      published: 6,
      failed: 0,
    });
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledTimes(6);
    expect(await runFlowClickLedger(env as never, { nowMs })).toEqual({
      campaigns: 1,
      attempted: 5,
      published: 5,
      failed: 0,
    });
    const history = await readFlowClickHistory(
      DB,
      { resourceRole: "production", campaignId: "1" },
      { sinceHourUtc: "2026-11-09T17:00:00.000Z", untilIso: new Date(nowMs).toISOString() },
      { nowMs },
    );
    expect(history).toMatchObject({ ok: true, state: "available", coverage: { expectedHours: 8, coveredHours: 8 } });
    expect(history.ok && history.counts?.get("1")).toBe(16);
  });

  it("rotates Campaigns with a durable cursor and wraps after the final ID", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    campaign(2, "2026-11-10T00:15:00.000Z");
    for (const expected of ["1", "2", "1"]) {
      expect(await runFlowClickLedger(env as never, { nowMs, maxCampaigns: 1 })).toMatchObject({
        campaigns: 1,
        published: 1,
      });
      expect(cursor()).toBe(expected);
    }
  });

  it("first run with no D1 cursor starts from 0 and persists progress in app_meta", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    expect(cursor()).toBeUndefined();
    expect(await runFlowClickLedger(env as never, { nowMs })).toMatchObject({ campaigns: 1, published: 1 });
    const row = DB.raw
      .prepare("SELECT value, updated_at FROM app_meta WHERE key='flow-click-ledger:cursor:production'")
      .get();
    expect(row.value).toBe("1");
    expect(Number.isFinite(Date.parse(row.updated_at))).toBe(true);
  });

  it("never reads or writes KV even if a legacy KV cursor exists", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    campaign(2, "2026-11-10T00:15:00.000Z");
    const legacy = { get: vi.fn(async () => "1"), put: vi.fn(async () => undefined) };
    const result = await runFlowClickLedger({ ...env, AE_STATS_CACHE: legacy } as never, { nowMs, maxCampaigns: 1 });
    expect(result).toMatchObject({ campaigns: 1, published: 1 });
    expect(result.code).toBeUndefined();
    expect(cursor()).toBe("1");
    expect(legacy.get).not.toHaveBeenCalled();
    expect(legacy.put).not.toHaveBeenCalled();
  });

  it("resumes from the stored cursor on the next run without reprocessing earlier campaigns", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    campaign(2, "2026-11-10T00:15:00.000Z");
    DB.raw.prepare("INSERT INTO app_meta(key,value) VALUES ('flow-click-ledger:cursor:production','1')").run();
    expect(await runFlowClickLedger(env as never, { nowMs, maxCampaigns: 1 })).toMatchObject({ campaigns: 1 });
    expect(env.ANALYTICS_SQL.query.mock.calls.every(([query]) => query.params.campaign === "2")).toBe(true);
    expect(cursor()).toBe("2");
  });

  it("#627 advances the cursor for every Campaign in one run without same-key write spacing", async () => {
    campaign(1, "2026-11-10T01:05:00.000Z"); // brand-new hour: entered, no work
    campaign(2, "2026-11-10T00:15:00.000Z"); // one closed hour to publish
    const started = Date.now();
    expect(await runFlowClickLedger(env as never, { nowMs })).toEqual({
      campaigns: 2,
      attempted: 1,
      published: 1,
      failed: 0,
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(cursor()).toBe("2");
  });

  it("never treats expired prehistory as an empty source hour", async () => {
    campaign(1, "2026-01-01T00:00:00.000Z");
    await runFlowClickLedger(env as never, { nowMs });
    expect(
      env.ANALYTICS_SQL.query.mock.calls.every(([query]) => Date.parse(query.params.since) >= nowMs - 31 * 86_400_000),
    ).toBe(true);
    const history = await readFlowClickHistory(
      DB,
      { resourceRole: "production", campaignId: "1" },
      { sinceHourUtc: "2026-01-01T00:00:00.000Z", untilIso: new Date(nowMs).toISOString() },
      { nowMs },
    );
    expect(history).toMatchObject({ ok: true, state: "partial", counts: null, coverage: { complete: false } });
  });

  it("does not roll an open hour or fabricate hours before actual Flow creation", async () => {
    campaign(1, "2026-11-10T01:05:00.000Z");
    expect(await runFlowClickLedger(env as never, { nowMs })).toMatchObject({ campaigns: 1, attempted: 0 });
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("excludes archived Campaigns, archived Flows and Campaigns with no Flow", async () => {
    campaign(1);
    campaign(2);
    campaign(3);
    DB.raw.prepare("UPDATE campaigns SET archived_at=? WHERE id=2").run(new Date(nowMs).toISOString());
    DB.raw.prepare("UPDATE flows SET archived_at=? WHERE id=3").run(new Date(nowMs).toISOString());
    DB.raw.prepare("INSERT INTO campaigns(id,name) VALUES (4,'Empty')").run();
    expect(await runFlowClickLedger(env as never, { nowMs })).toMatchObject({ campaigns: 1 });
    expect(env.ANALYTICS_SQL.query.mock.calls.every(([query]) => query.params.campaign === "1")).toBe(true);
  });

  it("preserves unknown coverage after failed source queries and still advances scheduling", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    env.ANALYTICS_SQL.query.mockRejectedValue(new Error("private source details"));
    expect(await runFlowClickLedger(env as never, { nowMs })).toEqual({
      campaigns: 1,
      attempted: 1,
      published: 0,
      failed: 1,
    });
    expect(cursor()).toBe("1");
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM flow_click_ledger_snapshots").get().n).toBe(0);
  });

  it("isolates Preview publication and cursor identity", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    await runFlowClickLedger({ ...env, ENVIRONMENT: "preview" } as never, { nowMs });
    expect(cursor("preview")).toBe("1");
    expect(env.ANALYTICS_SQL.query.mock.calls[0][0].query).toContain("keitaro_click_events_preview");
    expect(DB.raw.prepare("SELECT resource_role FROM flow_click_ledger_hours").get().resource_role).toBe("preview");
  });

  it("cannot start source work if cursor persistence is unavailable", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    DB.exec("CREATE TRIGGER app_meta_ro BEFORE INSERT ON app_meta BEGIN SELECT RAISE(ABORT,'private D1 error'); END;");
    expect(await runFlowClickLedger(env as never, { nowMs })).toMatchObject({
      code: "schedule_unavailable",
      published: 0,
    });
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("applies its whole-run deadline while the database is stalled", async () => {
    vi.useFakeTimers();
    let resolve!: (value: never) => void;
    const pending = new Promise<never>((done) => {
      resolve = done;
    });
    vi.spyOn(DB, "prepare").mockReturnValue({
      bind: () => ({ all: () => pending, first: () => pending, run: () => pending }),
    });
    let settled: unknown;
    void runFlowClickLedger(env as never, { nowMs, deadlineMs: 10 }).then((result) => {
      settled = result;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toMatchObject({ code: "schedule_unavailable", attempted: 0 });
    resolve({ success: true, results: [] } as never);
    await vi.advanceTimersByTimeAsync(1);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("rejects invalid budgets and absent required bindings without external work", async () => {
    for (const options of [
      { nowMs: NaN },
      { nowMs, maxCampaigns: 0 },
      { nowMs, maxCampaigns: 21 },
      { nowMs, maxHoursPerCampaign: 2 },
      { nowMs, maxHoursPerCampaign: 25 },
      { nowMs, deadlineMs: 0 },
      { nowMs, deadlineMs: 15001 },
    ])
      expect(await runFlowClickLedger(env as never, options)).toMatchObject({ code: "invalid_options" });
    expect(await runFlowClickLedger({} as never, { nowMs })).toMatchObject({ code: "binding_missing" });
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
});
