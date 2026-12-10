// report-groups-time.test.ts —— #492 时间分组维度（/api/report/group?dims=year|month|week|weekday|day|hour）：
// 路由白名单、AE SQL 桶表达式、D1 转化可用性与合并后的 values 顺序。
import { describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { writeConversion } from "../lib/conversions";
import { groupedDimensionQuery } from "../lib/report";

const SINCE = "2026-11-01T00:00:00Z";

describe("#492 time grouping dimensions on /api/report/group", () => {
  it("accepts time dims, emits calendar-bucket SQL and echoes decoded dims", async () => {
    const query = vi.fn().mockImplementation(async (input: { query: string }) => ({
      data: input.query.includes("GROUP BY d0")
        ? [{ d0: "2026-11-01 00:00:00", clicks: 3, uniques: 2, cost: 0.1, bots: 1 }]
        : [],
    }));
    const response = await adminRequest(
      `/api/report/group?dims=day&since_iso=${SINCE}&metrics=1`,
      {},
      { ANALYTICS_SQL: { query }, AE_STATS_CACHE: {} },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      dims: string[];
      rows: Array<{ values: string[]; clicks: number }>;
      conversion_metrics_available: boolean;
    };
    expect(body.dims).toEqual(["day"]);
    expect(body.rows[0].values).toEqual(["2026-11-01 00:00:00"]);
    expect(body.conversion_metrics_available).toBe(false); // 未绑 DB → 转化面关闭（与既有契约一致）
    expect(query.mock.calls[0][0].query).toContain(
      "toStartOfInterval((timestamp + INTERVAL '8' HOUR), INTERVAL '1' DAY) AS d0",
    );
  });

  it("mixes time and entity dims in one grouping and keeps values in dims order", async () => {
    const query = vi.fn().mockResolvedValue({
      data: [{ d0: "2026", d1: "camp-a", clicks: 5, uniques: 4, cost: 0.2, bots: 0 }],
    });
    const response = await adminRequest(
      `/api/report/group?dims=year,offerId&since_iso=${SINCE}`,
      {},
      { ANALYTICS_SQL: { query }, AE_STATS_CACHE: {} },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { dims: string[]; rows: Array<{ values: string[] }> };
    expect(body.dims).toEqual(["year", "offerId"]);
    expect(body.rows[0].values).toEqual(["2026", "camp-a"]);
    const sql = query.mock.calls[0][0].query as string;
    expect(sql).toContain("toYear((timestamp + INTERVAL '8' HOUR)) AS d0");
    expect(sql).toContain("blob2,");
    expect(sql).toContain("GROUP BY d0, blob2");
  });

  it("marks time-grouped reports conversion-capable with D1 and merges real D1 buckets", async () => {
    const db = await createTestD1();
    await writeConversion(db, {
      conversionId: "td-1",
      clickId: "td-1",
      campaignId: "a",
      offerId: "o",
      revenue: 30,
      payout: 10,
      status: "sale",
      createdAt: "2026-11-15T08:00:00.000Z",
    });
    const query = vi.fn().mockResolvedValue({
      data: [{ d0: "2026-11-15 00:00:00", clicks: 2, uniques: 2, cost: 0.1, bots: 0 }],
    });
    const response = await adminRequest(
      `/api/report/group?dims=day&since_iso=${SINCE}&metrics=1`,
      {},
      { ANALYTICS_SQL: { query }, AE_STATS_CACHE: {}, DB: db },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      conversion_metrics_available: boolean;
      rows: Array<{ values: string[]; conversions: number; revenue: number }>;
    };
    expect(body.conversion_metrics_available).toBe(true);
    const row = body.rows.find((r) => r.values[0] === "2026-11-15 00:00:00");
    expect(row).toBeTruthy();
    expect(row!.conversions).toBe(1);
    expect(row!.revenue).toBe(30);
  });

  it("rejects unknown grouping dims with 400 without querying", async () => {
    const query = vi.fn();
    const response = await adminRequest(
      `/api/report/group?dims=bogus&since_iso=${SINCE}`,
      {},
      { ANALYTICS_SQL: { query }, AE_STATS_CACHE: {} },
    );
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("renders every time-dim expression in groupedDimensionQuery", () => {
    const exprs: Record<string, string> = {
      year: "toYear(timestamp)",
      month: "toStartOfMonth(timestamp)",
      week: "toStartOfWeek(timestamp)",
      weekday: "toDayOfWeek(timestamp)",
      day: "toStartOfInterval(timestamp, INTERVAL '1' DAY)",
      hour: "toStartOfInterval(timestamp, INTERVAL '1' HOUR)",
    };
    for (const [dim, expr] of Object.entries(exprs)) {
      const q = groupedDimensionQuery([dim as never], SINCE);
      expect(q.sql).toContain(`${expr} AS d0`);
    }
  });
});
