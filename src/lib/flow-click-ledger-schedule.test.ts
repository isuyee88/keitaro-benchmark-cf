import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runFlowClickLedger } from "./flow-click-ledger-schedule";
import { readFlowClickHistory } from "./flow-click-ledger";
import { createTestD1 } from "./testing/sqlite-d1";
// @ts-expect-error Node-only migration fixture.
const { readFileSync } = await import("node:fs");
const nowMs = Date.parse("2026-11-10T01:07:00.000Z");
const createdAt = "2026-11-09T17:15:00.000Z";

describe("bounded permanent Flow ledger Cron work", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let cache: Map<string, string>;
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
      AE_STATS_CACHE: {
        get: vi.fn(async (key: string) => cache.get(key) ?? null),
        put: vi.fn(async (key: string, value: string) => {
          cache.set(key, value);
        }),
      },
    };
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
    cache = new Map();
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
      expect(cache.get("flow-click-ledger:cursor:production")).toBe(expected);
    }
  });

  it("#627 spaces same-key cursor writes so a second Campaign is never aborted by the KV 1s limit", async () => {
    campaign(1, "2026-11-10T01:05:00.000Z"); // brand-new hour: entered, no work
    campaign(2, "2026-11-10T00:15:00.000Z"); // one closed hour to publish
    const writes: number[] = [];
    const put = vi.fn(async (key: string, value: string) => {
      const now = Date.now();
      const gap = writes.length ? now - writes[writes.length - 1] : Infinity;
      if (gap < 1000) throw new Error("429 (modeled same-key write limit)");
      writes.push(now);
      cache.set(key, value);
    });
    env.AE_STATS_CACHE.put = put;
    const result = await runFlowClickLedger(env as never, { nowMs });
    expect(result).toEqual({ campaigns: 2, attempted: 1, published: 1, failed: 0 });
    // 覆盖证据在小时表而非游标；同轮内游标推进到第二个 Campaign，且没有触发 429。
    expect(cache.get("flow-click-ledger:cursor:production")).toBe("2");
    expect(writes).toHaveLength(2);
    expect(writes[1] - writes[0]).toBeGreaterThanOrEqual(1000);
    // 下一轮从该游标继续也可收敛（不再重复发布已闭合小时；recent 小时按既有语义幂等重算）。
    // 生产为小时级 Cron，轮间远超 KV 1s 限流窗口；此处清空写入时间戳模拟轮间窗口已过。
    writes.length = 0;
    expect(await runFlowClickLedger(env as never, { nowMs })).toMatchObject({ campaigns: 2 });
    expect(cache.get("flow-click-ledger:cursor:production")).toBe("2");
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
    expect(cache.get("flow-click-ledger:cursor:production")).toBe("1");
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM flow_click_ledger_snapshots").get().n).toBe(0);
  });

  it("isolates Preview publication and cursor identity", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    await runFlowClickLedger({ ...env, ENVIRONMENT: "preview" } as never, { nowMs });
    expect(cache.get("flow-click-ledger:cursor:preview")).toBe("1");
    expect(env.ANALYTICS_SQL.query.mock.calls[0][0].query).toContain("keitaro_click_events_preview");
    expect(DB.raw.prepare("SELECT resource_role FROM flow_click_ledger_hours").get().resource_role).toBe("preview");
  });

  it("cannot start source work if cursor persistence is unavailable", async () => {
    campaign(1, "2026-11-10T00:15:00.000Z");
    env.AE_STATS_CACHE.put.mockRejectedValue(new Error("private KV error"));
    expect(await runFlowClickLedger(env as never, { nowMs })).toMatchObject({
      code: "schedule_unavailable",
      published: 0,
    });
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it.each(["cache", "database"])("applies its whole-run deadline while %s is stalled", async (target) => {
    vi.useFakeTimers();
    let resolve!: (value: never) => void;
    const pending = new Promise<never>((done) => {
      resolve = done;
    });
    if (target === "cache") env.AE_STATS_CACHE.get.mockReturnValue(pending);
    else vi.spyOn(DB, "prepare").mockReturnValue({ bind: () => ({ all: () => pending }) });
    let settled: unknown;
    void runFlowClickLedger(env as never, { nowMs, deadlineMs: 10 }).then((result) => {
      settled = result;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toMatchObject({ code: "schedule_unavailable", attempted: 0 });
    resolve((target === "cache" ? null : { success: true, results: [] }) as never);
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
    expect(env.AE_STATS_CACHE.get).not.toHaveBeenCalled();
  });
});
