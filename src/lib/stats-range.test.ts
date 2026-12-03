// stats-range.test.ts —— 历史 D1 / 今天 AE / 跨天合并的分层读取（M5）。
import { describe, it, expect, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { d1DimensionQuery, dimensionRange, mapTotals, mergeTotals } from "./stats-range";

const NOW = Date.parse("2026-11-04T06:00:00.000Z"); // 北京时间 11-04 14:00；今天起点 = 11-03T16:00Z

async function seed(db: any, rows: Array<[string, string, number, number]>) {
  for (const [hour, country, clicks, uniques] of rows) {
    await db
      .prepare(
        `INSERT INTO click_stats_hourly
         (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at)
         VALUES (?, 'camp-1', 'offer-1', '', '', '', '', ?, 'desktop', 'windows', 'chrome', ?, ?, ?)`,
      )
      .bind(hour, country, clicks, uniques, hour)
      .run();
    await db
      .prepare("INSERT INTO rollup_runs (hour_utc, rows, ok, updated_at) VALUES (?, 1, 1, ?)")
      .bind(hour, hour)
      .run();
  }
}

function ae(handler: (params: Record<string, string>) => unknown[]) {
  return { query: vi.fn((req: any) => Promise.resolve({ data: handler(req.params) })) };
}

describe("stats-range", () => {
  it("D1 SQL 走白名单列 + 小时范围 + SUM", () => {
    const q = d1DimensionQuery("subId", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z");
    expect(q).not.toBeNull();
    const { sql, params } = q!;
    expect(sql).toContain("sub_id            AS dim_value");
    expect(sql).toContain("SUM(clicks)");
    expect(sql).toContain("SUM(uniques)");
    expect(sql).toContain("hour_utc >= ?");
    expect(params).toEqual(["2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z"]);
  });

  it("sub_id_N 无 D1 列 → d1DimensionQuery 返回 null（历史段交 AE，不产生非法 SQL）", () => {
    expect(d1DimensionQuery("subId1", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z")).toBeNull();
    expect(d1DimensionQuery("subId5", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z")).toBeNull();
  });

  it("mergeTotals 按维度值求和、按 clicks 降序", () => {
    const out = mergeTotals(
      [
        { value: "US", clicks: 1, uniques: 1 },
        { value: "JP", clicks: 5, uniques: 2 },
      ],
      [{ value: "US", clicks: 2, uniques: 1 }],
    );
    expect(out).toEqual([
      { value: "JP", clicks: 5, uniques: 2 },
      { value: "US", clicks: 3, uniques: 2 },
    ]);
    expect(mapTotals([{ dim_value: null, clicks: "2", uniques: "1" }])[0]).toEqual({
      value: "",
      clicks: 2,
      uniques: 1,
    });
  });

  it("完全在今天之前 → 只读 D1（永久历史），coverage 如实", async () => {
    const db = await createTestD1();
    await seed(db, [
      ["2026-11-02T00:00:00.000Z", "US", 4, 2],
      ["2026-11-02T01:00:00.000Z", "US", 1, 1],
      ["2026-11-02T02:00:00.000Z", "JP", 3, 1],
    ]);
    const query = vi.fn();
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: { query } as any },
      "country",
      "2026-11-02T00:00:00.000Z",
      "2026-11-02T03:00:00.000Z",
      NOW,
    );
    expect(out.source).toBe("d1");
    expect(out.coverage).toEqual({ hours: 3, rolled: 3, complete: true });
    expect(out.rows).toEqual([
      { value: "US", clicks: 5, uniques: 3 },
      { value: "JP", clicks: 3, uniques: 1 },
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it("完全在今天之内 → 只读 AE，不查 D1", async () => {
    const db = await createTestD1();
    const q = ae(() => [{ country: "US", clicks: 7, uniques: 3 }]);
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-04T00:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
    );
    expect(out.source).toBe("ae");
    expect(out.rows).toEqual([{ value: "US", clicks: 7, uniques: 3 }]);
    const params = q.query.mock.calls[0][0].params;
    expect(params).toEqual({ from: "2026-11-04T00:00:00.000Z", until: "2026-11-04T06:00:00.000Z" });
  });

  it("跨今天 → D1 [from, 今天起点) + AE [今天起点, to) 合并", async () => {
    const db = await createTestD1();
    await seed(db, [
      ["2026-11-03T12:00:00.000Z", "US", 2, 1],
      ["2026-11-03T15:00:00.000Z", "JP", 1, 1],
    ]);
    const q = ae((params) => {
      expect(params.from).toBe("2026-11-03T16:00:00.000Z"); // +08 今天起点
      return [{ country: "US", clicks: 5, uniques: 2 }];
    });
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-03T12:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
    );
    expect(out.source).toBe("d1+ae");
    expect(out.coverage).toEqual({ hours: 4, rolled: 2, complete: false });
    expect(out.rows).toEqual([
      { value: "US", clicks: 7, uniques: 3 },
      { value: "JP", clicks: 1, uniques: 1 },
    ]);
  });

  it("sub_id_N（无 D1 列）历史区间 → 整段读 AE，不静默丢历史", async () => {
    const db = await createTestD1();
    const q = ae((p) => {
      expect(p.from).toBe("2026-11-01T00:00:00.000Z");
      expect(p.until).toBe("2026-11-04T06:00:00.000Z");
      return [{ subId1: "zone-7", clicks: 9, uniques: 4 }];
    });
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "subId1",
      "2026-11-01T00:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
    );
    expect(q.query).toHaveBeenCalledTimes(1);
    expect(out.source).toBe("ae");
    expect(out.rows).toEqual([{ value: "zone-7", clicks: 9, uniques: 4 }]);
    expect(out.coverage.complete).toBe(true);
  });

  it("sub_id_N 区间超出 AE 90 天保留 → 从保留起点读并标记 coverage 不完整", async () => {
    const db = await createTestD1();
    const cutoff = new Date(NOW - 90 * 86_400_000).toISOString();
    const q = ae((p) => {
      expect(p.from).toBe(cutoff);
      return [{ subId1: "zone-7", clicks: 3, uniques: 1 }];
    });
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "subId1",
      "2026-06-01T00:00:00.000Z",
      "2026-11-02T00:00:00.000Z",
      NOW,
    );
    expect(out.source).toBe("ae");
    expect(out.coverage.complete).toBe(false);
  });

  it("reportTimezone = America/New_York 时按纽约午夜（UTC-5）切分 D1/AE 边界", async () => {
    const db = await createTestD1();
    await seed(db, [
      ["2026-11-04T01:00:00.000Z", "US", 4, 2],
      ["2026-11-04T04:00:00.000Z", "CA", 2, 1],
    ]);
    const q = ae((params) => {
      // NOW = 2026-11-04T06:00Z -> America/New_York (EST, UTC-5) 01:00 -> 纽约午夜 = 2026-11-04T05:00:00.000Z
      expect(params.from).toBe("2026-11-04T05:00:00.000Z");
      expect(params.until).toBe("2026-11-04T06:00:00.000Z");
      return [{ country: "US", clicks: 3, uniques: 1 }];
    });
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-04T00:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
      "America/New_York",
    );
    expect(out.source).toBe("d1+ae");
    expect(out.coverage).toEqual({ hours: 5, rolled: 2, complete: false });
    expect(out.rows).toEqual([
      { value: "US", clicks: 7, uniques: 3 },
      { value: "CA", clicks: 2, uniques: 1 },
    ]);
  });

  it("非法区间 / 未知维度 → 抛错（路由层 400）", async () => {
    const db = await createTestD1();
    await expect(
      dimensionRange(
        { DB: db, ANALYTICS_SQL: {} as any },
        "country",
        "2026-11-04T00:00:00Z",
        "2026-11-03T00:00:00Z",
        NOW,
      ),
    ).rejects.toThrow(/invalid range/);
    await expect(
      dimensionRange(
        { DB: db, ANALYTICS_SQL: {} as any },
        "nope" as any,
        "2026-11-03T00:00:00Z",
        "2026-11-04T00:00:00Z",
        NOW,
      ),
    ).rejects.toThrow(/unsupported dim/);
  });
});
