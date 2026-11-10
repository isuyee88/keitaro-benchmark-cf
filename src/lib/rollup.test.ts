// rollup.test.ts —— AE → D1 小时汇总：SQL 契约、幂等 UPSERT、失败记录。
import { describe, it, expect, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { isHourISO, mapRollupRows, recentCompleteHours, rollupHour, rollupQuery, runRollup } from "./rollup";
import { CLICK_AE_DATASETS } from "./ae-dataset";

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
