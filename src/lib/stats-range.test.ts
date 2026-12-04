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
      .prepare("INSERT OR IGNORE INTO rollup_runs (hour_utc, rows, ok, updated_at) VALUES (?, 1, 1, ?)")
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

  it("sub_id_N 区间超出 AE 90 天保留 → 从保留起点读并标记 coverage 不完整 + 披露截断", async () => {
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
    // #662 R2：与 /over、/group 一致，明确披露 AE 90 天保留截断。
    expect(out.retention).toEqual({ truncated: true, retentionDays: 90 });
  });

  it("sub_id_N 区间在 AE 90 天保留内 → 披露字段缺省（不伪装截断）", async () => {
    const db = await createTestD1();
    const q = ae(() => [{ subId1: "zone-7", clicks: 3, uniques: 1 }]);
    const out = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "subId1",
      "2026-11-01T00:00:00.000Z",
      "2026-11-02T00:00:00.000Z",
      NOW,
    );
    expect(out.coverage.complete).toBe(true);
    expect(out.retention).toBeUndefined();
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

  it("d1DimensionQuery / mergeTotals 支持 limit/offset 与边界夹紧", () => {
    const qDefault = d1DimensionQuery("country", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z")!;
    expect(qDefault.sql).toContain("LIMIT 201");
    expect(qDefault.sql).not.toContain("OFFSET");

    const qPaged = d1DimensionQuery("country", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z", {
      limit: 5000,
      offset: -3,
    })!;
    expect(qPaged.sql).toContain("LIMIT 2001");
    expect(qPaged.sql).not.toContain("OFFSET");

    const qOffset = d1DimensionQuery("country", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z", {
      limit: 50,
      offset: 200,
    })!;
    expect(qOffset.sql).toContain("LIMIT 51\nOFFSET 200");

    const merged = mergeTotals(
      [
        { value: "A", clicks: 10, uniques: 5 },
        { value: "B", clicks: 6, uniques: 3 },
        { value: "C", clicks: 4, uniques: 2 },
      ],
      [{ value: "C", clicks: 5, uniques: 2 }],
      { limit: 1, offset: 1 },
    );
    // C=9, A=10, B=6 -> offset 1, limit 1 = C
    expect(merged).toEqual([{ value: "C", clicks: 9, uniques: 4 }]);
  });

  it("d1+ae 跨天分页尾部合并准确（limit=1, offset=1）且 hasMore 在中间页为 true、末页为 false", async () => {
    const db = await createTestD1();
    // D1 rank: #1 US (10), #2 TAIL (6), #3 JP (4)
    await seed(db, [
      ["2026-11-03T12:00:00.000Z", "US", 10, 5],
      ["2026-11-03T13:00:00.000Z", "TAIL", 6, 3],
      ["2026-11-03T14:00:00.000Z", "JP", 4, 2],
    ]);
    // AE rank: #1 DE (12), #2 TAIL (5), #3 FR (2) -> TAIL is #2 in D1 and #2 in AE (outside top-1 in both)
    // Combined: DE(12), TAIL(11), US(10), JP(4), FR(2)
    const aeData = [
      { country: "DE", clicks: 12, uniques: 6 },
      { country: "TAIL", clicks: 5, uniques: 2 },
      { country: "FR", clicks: 2, uniques: 1 },
    ];
    const q = {
      query: vi.fn((req: { query: string }) => {
        const limitMatch = /LIMIT\s+(\d+)/i.exec(req.query);
        const limit = limitMatch ? Number(limitMatch[1]) : 200;
        return Promise.resolve({ data: aeData.slice(0, limit) });
      }),
    };

    const page2 = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-03T12:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 1, offset: 1 },
    );
    expect(page2.source).toBe("d1+ae");
    expect(page2.rows).toEqual([{ value: "TAIL", clicks: 11, uniques: 5 }]);
    expect(page2.hasMore).toBe(true);

    const lastPage = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-03T12:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 2, offset: 3 },
    );
    expect(lastPage.rows).toEqual([
      { value: "JP", clicks: 4, uniques: 2 },
      { value: "FR", clicks: 2, uniques: 1 },
    ]);
    expect(lastPage.hasMore).toBe(false);
  });

  it("d1+ae 支持超越 Top 200 分页（limit=200, offset=200）且正确合并尾部项", async () => {
    const db = await createTestD1();
    const d1Rows: Array<[string, string, number, number]> = [];
    for (let i = 0; i < 210; i++) {
      // D1: top-200 are d1-0..d1-199 (clicks 1000..801), tail item "TAIL-200" is #205 (clicks 500)
      d1Rows.push(["2026-11-03T12:00:00.000Z", `d1-${i}`, 1000 - i, 1]);
    }
    d1Rows.push(["2026-11-03T12:00:00.000Z", "TAIL-200", 500, 2]);
    await seed(db, d1Rows);

    const aeRows: Array<{ country: string; clicks: number; uniques: number }> = [];
    for (let i = 0; i < 205; i++) {
      // AE: top-205 are ae-0..ae-204 (clicks 2000..1796), tail item "TAIL-200" is #206 (clicks 450)
      aeRows.push({ country: `ae-${i}`, clicks: 2000 - i, uniques: 1 });
    }
    aeRows.push({ country: "TAIL-200", clicks: 450, uniques: 2 });

    const q = {
      query: vi.fn((req: { query: string }) => {
        const limitMatch = /LIMIT\s+(\d+)/i.exec(req.query);
        const limit = limitMatch ? Number(limitMatch[1]) : 200;
        return Promise.resolve({ data: aeRows.slice(0, limit) });
      }),
    };

    const page2 = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-03T12:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 200, offset: 200 },
    );
    expect(page2.source).toBe("d1+ae");
    expect(page2.hasMore).toBe(true);
    expect(page2.rows).toHaveLength(200);
    // TAIL-200 has 500+450=950 clicks, which places it inside offset=200..399 (above d1-51..d1-199)
    expect(page2.rows.find((r) => r.value === "TAIL-200")).toEqual({
      value: "TAIL-200",
      clicks: 950,
      uniques: 4,
    });
  });

  it("纯 D1 与纯 AE 分页正确返回 hasMore", async () => {
    const db = await createTestD1();
    await seed(db, [
      ["2026-11-02T00:00:00.000Z", "US", 10, 5],
      ["2026-11-02T01:00:00.000Z", "JP", 8, 4],
      ["2026-11-02T02:00:00.000Z", "DE", 6, 3],
    ]);
    const d1Page1 = await dimensionRange(
      { DB: db, ANALYTICS_SQL: { query: vi.fn() } as any },
      "country",
      "2026-11-02T00:00:00.000Z",
      "2026-11-02T03:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 2, offset: 0 },
    );
    expect(d1Page1.rows).toEqual([
      { value: "US", clicks: 10, uniques: 5 },
      { value: "JP", clicks: 8, uniques: 4 },
    ]);
    expect(d1Page1.hasMore).toBe(true);

    const d1Page2 = await dimensionRange(
      { DB: db, ANALYTICS_SQL: { query: vi.fn() } as any },
      "country",
      "2026-11-02T00:00:00.000Z",
      "2026-11-02T03:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 2, offset: 2 },
    );
    expect(d1Page2.rows).toEqual([{ value: "DE", clicks: 6, uniques: 3 }]);
    expect(d1Page2.hasMore).toBe(false);

    const aeData = [
      { country: "US", clicks: 9, uniques: 4 },
      { country: "JP", clicks: 5, uniques: 2 },
    ];
    const q = {
      query: vi.fn((req: { query: string }) => {
        const limitMatch = /LIMIT\s+(\d+)/i.exec(req.query);
        const offsetMatch = /OFFSET\s+(\d+)/i.exec(req.query);
        const limit = limitMatch ? Number(limitMatch[1]) : 200;
        const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
        return Promise.resolve({ data: aeData.slice(offset, offset + limit) });
      }),
    };
    const aePage1 = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-04T00:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 1, offset: 0 },
    );
    expect(aePage1.rows).toEqual([{ value: "US", clicks: 9, uniques: 4 }]);
    expect(aePage1.hasMore).toBe(true);

    const aePage2 = await dimensionRange(
      { DB: db, ANALYTICS_SQL: q as any },
      "country",
      "2026-11-04T00:00:00.000Z",
      "2026-11-04T06:00:00.000Z",
      NOW,
      "Asia/Shanghai",
      { limit: 1, offset: 1 },
    );
    expect(aePage2.rows).toEqual([{ value: "JP", clicks: 5, uniques: 2 }]);
    expect(aePage2.hasMore).toBe(false);
  });
});
