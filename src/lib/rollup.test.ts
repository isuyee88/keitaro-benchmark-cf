// rollup.test.ts —— AE → D1 小时汇总：SQL 契约、幂等 UPSERT、失败记录。
import { describe, it, expect, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import {
  failedRollupHours,
  isHourISO,
  mapRollupRows,
  mergeRollupHours,
  recentCompleteHours,
  rollupHour,
  rollupQuery,
  runRollup,
} from "./rollup";
import { CLICK_AE_DATASETS } from "./ae-dataset";
import { rangeCoverage } from "./stats-range";

const HOUR = "2026-11-04T05:00:00.000Z";

function aeEnv(rows: unknown[]) {
  const query = vi.fn().mockResolvedValue({ data: rows });
  return { query };
}

function row(over: Record<string, unknown> = {}) {
  return {
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "flow-1",
    landingId: "landing-1",
    sourceId: "",
    subId: "sub-1",
    country: "US",
    device: "desktop",
    os: "windows",
    browser: "chrome",
    clicks: "3",
    uniques: "2",
    ...over,
  };
}

describe("rollup SQL 契约", () => {
  it("uses the selected click dataset for hybrid remote reads", () => {
    expect(rollupQuery(HOUR, "2026-11-04T06:00:00.000Z", CLICK_AE_DATASETS.preview).sql).toContain(
      'FROM events.analyticsEngine."keitaro_click_events_preview"',
    );
  });

  it("10 维白名单 + 全小时窗口 + Analytics SQL 加权口径", () => {
    const { sql, params } = rollupQuery(HOUR, "2026-11-04T06:00:00.000Z");
    expect(params).toEqual({ from: HOUR, until: "2026-11-04T06:00:00.000Z" });
    expect(sql).toContain("index1 AS campaignId");
    expect(sql).toContain("blob13 AS subId");
    expect(sql).not.toContain("COALESCE"); // Analytics SQL 方言不支持 coalesce（云端实测）
    expect(sql).toContain("GROUP BY index1, blob2, blob3, blob4, blob5, blob13, blob6, blob7, blob8, blob9");
    expect(sql).toContain("COUNT()");
    expect(sql).toContain("SUM(double1)");
    expect(sql).toContain("timestamp >= $from");
    expect(sql).toContain("timestamp < $until");
    expect(sql).not.toContain("_sample_interval");
    expect(sql).not.toContain("accountTag");
  });

  it("mapRollupRows：null 维度归一为 ''、计数转 number", () => {
    const [r] = mapRollupRows([row({ offerId: null, country: undefined, clicks: "12", uniques: 4 })]);
    expect(r.offerId).toBe("");
    expect(r.country).toBe("");
    expect(r.clicks).toBe(12);
    expect(r.uniques).toBe(4);
  });

  it("isHourISO 只接受整点；recentCompleteHours 不含当前小时", () => {
    expect(isHourISO(HOUR)).toBe(true);
    expect(isHourISO("2026-11-04T05:30:00.000Z")).toBe(false);
    expect(recentCompleteHours(Date.parse("2026-11-04T05:20:00Z"), 2)).toEqual([
      "2026-11-04T03:00:00.000Z",
      "2026-11-04T04:00:00.000Z",
    ]);
  });
});

describe("rollupHour", () => {
  it("publishes a complete replacement at one commit boundary, including its success marker", async () => {
    const db = await createTestD1();
    try {
      const rows = Array.from({ length: 60 }, (_, i) => row({ subId: String(i), clicks: 1 }));
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv(rows) as any }, HOUR);
      const observations: { clicks: number; complete: boolean }[] = [];
      const inspect = async () =>
        observations.push({
          clicks: (await db.prepare("SELECT SUM(clicks) n FROM click_stats_hourly").first()).n,
          complete: (await rangeCoverage(db, HOUR, "2026-11-04T06:00:00.000Z")).complete,
        });
      await inspect();
      const batch = vi.fn(async (statements: any[]) => {
        const result = await db.batch(statements);
        // Simulate a concurrent report between independently committed D1 calls.
        await inspect();
        return result;
      });
      await rollupHour(
        { DB: { ...db, batch }, ANALYTICS_SQL: aeEnv(rows.map((r) => ({ ...r, clicks: 2 }))) as any },
        HOUR,
      );
      expect(observations).toEqual([
        { clicks: 60, complete: true },
        { clicks: 120, complete: true },
      ]);
      expect(batch).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it("retains the complete old hour when an insert after the former 50-row commit boundary fails", async () => {
    const db = await createTestD1();
    try {
      const rows = Array.from({ length: 60 }, (_, i) => row({ subId: String(i), clicks: 1 }));
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv(rows) as any }, HOUR);
      db.raw.exec(
        "CREATE TRIGGER fail_late_rollup BEFORE INSERT ON click_stats_hourly WHEN NEW.sub_id = '50' AND NEW.clicks = 2 BEGIN SELECT RAISE(ABORT, 'late rollup failure'); END;",
      );
      await expect(
        rollupHour({ DB: db, ANALYTICS_SQL: aeEnv(rows.map((r) => ({ ...r, clicks: 2 }))) as any }, HOUR),
      ).rejects.toThrow("late rollup failure");
      expect(await db.prepare("SELECT COUNT(*) n,SUM(clicks) clicks FROM click_stats_hourly").first()).toEqual({
        n: 60,
        clicks: 60,
      });
      expect((await rangeCoverage(db, HOUR, "2026-11-04T06:00:00.000Z")).complete).toBe(false);
    } finally {
      db.close();
    }
  });

  it("rolls back changed counts when writing the success marker fails", async () => {
    const db = await createTestD1();
    try {
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv([row({ clicks: 1 })]) as any }, HOUR);
      db.raw.exec(
        "CREATE TRIGGER fail_rollup_marker BEFORE INSERT ON rollup_runs WHEN NEW.ok = 1 BEGIN SELECT RAISE(ABORT, 'marker failure'); END;",
      );
      await expect(rollupHour({ DB: db, ANALYTICS_SQL: aeEnv([row({ clicks: 2 })]) as any }, HOUR)).rejects.toThrow(
        "marker failure",
      );
      expect((await db.prepare("SELECT SUM(clicks) clicks FROM click_stats_hourly").first()).clicks).toBe(1);
    } finally {
      db.close();
    }
  });

  it("removes vanished dimensions and publishes an empty corrected hour", async () => {
    const db = await createTestD1();
    try {
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv([row(), row({ subId: "removed" })]) as any }, HOUR);
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv([row()]) as any }, HOUR);
      expect((await db.prepare("SELECT COUNT(*) n FROM click_stats_hourly").first()).n).toBe(1);
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv([]) as any }, HOUR);
      expect((await db.prepare("SELECT COUNT(*) n FROM click_stats_hourly").first()).n).toBe(0);
      expect(await db.prepare("SELECT rows,ok FROM rollup_runs").first()).toEqual({ rows: 0, ok: 1 });
    } finally {
      db.close();
    }
  });

  it("skips unchanged rows on idempotent re-run without full-hour DELETE", async () => {
    const db = await createTestD1();
    try {
      const rows = [row({ subId: "a", clicks: "3", uniques: "2" }), row({ subId: "b", clicks: "5", uniques: "4" })];
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv(rows) as any }, HOUR);

      const preparedSqls: string[] = [];
      const prepareSpy = vi.fn((sql: string) => {
        preparedSqls.push(sql);
        return db.prepare(sql);
      });
      const spiedDb = { ...db, prepare: prepareSpy, batch: db.batch.bind(db) };

      const second = await rollupHour({ DB: spiedDb as any, ANALYTICS_SQL: aeEnv(rows) as any }, HOUR);
      expect(second).toEqual({ hour: HOUR, rows: 2, ok: true });
      expect(preparedSqls.some((s) => /DELETE\s+FROM\s+click_stats_hourly\s+WHERE\s+hour_utc\s*=\s*\?/i.test(s))).toBe(
        false,
      );
      expect(preparedSqls.some((s) => /INSERT\s+INTO\s+click_stats_hourly/i.test(s))).toBe(false);
      expect(await db.prepare("SELECT COUNT(*) n, SUM(clicks) clicks FROM click_stats_hourly").first()).toEqual({
        n: 2,
        clicks: 8,
      });
    } finally {
      db.close();
    }
  });

  it("upserts only changed rows when re-running an hour with partial updates", async () => {
    const db = await createTestD1();
    try {
      const initial = [
        row({ subId: "unchanged", clicks: "3", uniques: "2" }),
        row({ subId: "changed", clicks: "5", uniques: "4" }),
      ];
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv(initial) as any }, HOUR);

      const preparedSqls: string[] = [];
      const prepareSpy = vi.fn((sql: string) => {
        preparedSqls.push(sql);
        return db.prepare(sql);
      });
      const spiedDb = { ...db, prepare: prepareSpy, batch: db.batch.bind(db) };

      const updated = [
        row({ subId: "unchanged", clicks: "3", uniques: "2" }),
        row({ subId: "changed", clicks: "9", uniques: "4" }),
      ];
      await rollupHour({ DB: spiedDb as any, ANALYTICS_SQL: aeEnv(updated) as any }, HOUR);

      const insertCount = preparedSqls.filter((s) => /INSERT\s+INTO\s+click_stats_hourly/i.test(s)).length;
      expect(insertCount).toBe(1);
      expect(preparedSqls.some((s) => /DELETE\s+FROM\s+click_stats_hourly\s+WHERE\s+hour_utc\s*=\s*\?/i.test(s))).toBe(
        false,
      );
      expect(await db.prepare("SELECT COUNT(*) n, SUM(clicks) clicks FROM click_stats_hourly").first()).toEqual({
        n: 2,
        clicks: 12,
      });
    } finally {
      db.close();
    }
  });

  it("写入 10 维行；重跑同小时覆盖计数（幂等）", async () => {
    const db = await createTestD1();
    const query = vi.fn().mockResolvedValueOnce({ data: [row({ clicks: "3", uniques: "2" })] });
    const env = { DB: db, ANALYTICS_SQL: { query } as any };

    const first = await rollupHour(env, HOUR);
    expect(first).toEqual({ hour: HOUR, rows: 1, ok: true });
    let res = await db.prepare("SELECT * FROM click_stats_hourly").all();
    expect(res.results).toHaveLength(1);
    expect(res.results[0]).toMatchObject({
      hour_utc: HOUR,
      campaign_id: "camp-1",
      sub_id: "sub-1",
      country: "US",
      clicks: 3,
      uniques: 2,
    });

    // AE 迟到修正：同小时重跑 → 覆盖，不新增行
    query.mockResolvedValueOnce({ data: [row({ clicks: "9", uniques: "5" })] });
    const second = await rollupHour(env, HOUR);
    expect(second.rows).toBe(1);
    res = await db.prepare("SELECT * FROM click_stats_hourly").all();
    expect(res.results).toHaveLength(1);
    expect(res.results[0].clicks).toBe(9);
    expect(res.results[0].uniques).toBe(5);
  });

  it("AE 查询失败 → 记录 ok=0 并抛出；runRollup 不阻断后续小时", async () => {
    const db = await createTestD1();
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error("ae down"))
      .mockResolvedValueOnce({ data: [row()] });
    const env = { DB: db, ANALYTICS_SQL: { query } as any };

    await expect(rollupHour(env, HOUR)).rejects.toThrow("ae down");
    const runs = await db.prepare("SELECT hour_utc, ok, error FROM rollup_runs").all();
    expect(runs.results[0]).toMatchObject({ hour_utc: HOUR, ok: 0, error: "ae down" });

    const out = await runRollup(
      {
        DB: db,
        ANALYTICS_SQL: {
          query: vi
            .fn()
            .mockRejectedValueOnce(new Error("ae down"))
            .mockResolvedValueOnce({ data: [row()] }),
        } as any,
      },
      [HOUR, "2026-11-04T06:00:00.000Z"],
    );
    expect(out.map((r) => r.ok)).toEqual([false, true]);
  });

  it("非整点输入直接拒绝", async () => {
    const db = await createTestD1();
    await expect(
      rollupHour({ DB: db, ANALYTICS_SQL: { query: vi.fn() } as any }, "2026-11-04T05:10:00.000Z"),
    ).rejects.toThrow(/整点/);
  });
});

it("does not certify a truncated hour with more than 10000 dimension groups", async () => {
  const db = await createTestD1();
  const groups = Array.from({ length: 10001 }, (_, i) => row({ subId: String(i) }));
  const query = vi.fn().mockResolvedValue({ data: groups.slice(0, 10000) });
  await expect(rollupHour({ DB: db, ANALYTICS_SQL: { query } as any }, HOUR)).rejects.toThrow("incomplete");
  expect((await db.prepare("SELECT ok FROM rollup_runs").first()).ok).toBe(0);
  expect((await db.prepare("SELECT count(*) AS n FROM click_stats_hourly").first()).n).toBe(0);
});

it("splits a >10000-group hour and merges repeated tuples before recording success", async () => {
  const db = await createTestD1();
  const left = Array.from({ length: 6000 }, (_, i) => row({ subId: String(i) }));
  const right = Array.from({ length: 6000 }, (_, i) => row({ subId: String(i + 5000) }));
  const query = vi
    .fn()
    .mockResolvedValueOnce({ data: [...left, ...right].slice(0, 10000) })
    .mockResolvedValueOnce({ data: left })
    .mockResolvedValueOnce({ data: right });
  const result = await rollupHour({ DB: db, ANALYTICS_SQL: { query } as any }, HOUR);
  expect(result).toEqual({ hour: HOUR, rows: 11000, ok: true });
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.calls[1][0].params.until).toBe(query.mock.calls[2][0].params.from);
  expect((await db.prepare("SELECT clicks FROM click_stats_hourly WHERE sub_id = '5000'").first()).clicks).toBe(6);
});

describe("failedRollupHours & mergeRollupHours (#663 C2)", () => {
  const H1 = "2026-11-04T01:00:00.000Z";
  const H2 = "2026-11-04T02:00:00.000Z";
  const H3 = "2026-11-04T03:00:00.000Z";
  const H4 = "2026-11-04T04:00:00.000Z";
  const H5 = "2026-11-04T05:00:00.000Z";

  it("queries ok=0 hours sorted ascending, respects sinceISO & limit, and drops recovered hours", async () => {
    const db = await createTestD1();
    try {
      const insertRun = db.prepare(
        "INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at) VALUES (?, ?, ?, ?, ?)",
      );
      await db.batch([
        insertRun.bind(H1, 0, 0, "err1", H5),
        insertRun.bind(H2, 5, 1, null, H5),
        insertRun.bind(H3, 0, 0, "err3", H5),
        insertRun.bind(H4, 0, 0, "err4", H5),
        insertRun.bind("2026-11-04T04:30:00.000Z", 0, 0, "bad-hour", H5),
      ]);

      expect(await failedRollupHours(db)).toEqual([H1, H3, H4]);
      expect(await failedRollupHours(db, { sinceISO: H3 })).toEqual([H3, H4]);
      expect(await failedRollupHours(db, { limit: 2 })).toEqual([H3, H4]);
      expect(await failedRollupHours(db, { limit: 0 })).toEqual([]);

      // Recovery: re-running H3 succeeds (ok = 1) -> no longer returned
      await rollupHour({ DB: db, ANALYTICS_SQL: aeEnv([row()]) as any }, H3);
      expect(await failedRollupHours(db)).toEqual([H1, H4]);
    } finally {
      db.close();
    }
  });

  it("mergeRollupHours deduplicates, sorts ascending, and caps total hours", () => {
    expect(mergeRollupHours([H4, H5], [H3, H4, H1])).toEqual([H1, H3, H4, H5]);
    // Cap = 3: preserves recentHours [H4, H5] and takes 1 oldest failed hour [H1]
    expect(mergeRollupHours([H4, H5], [H1, H2, H3], 3)).toEqual([H1, H4, H5]);
    // Cap = 2 when recentHours already fills cap: keeps newest recentHours
    expect(mergeRollupHours([H3, H4, H5], [H1], 2)).toEqual([H4, H5]);
    expect(mergeRollupHours([H4], [H1], 0)).toEqual([]);
  });
});
