// report-dimension-trends.test.ts —— #498 Trends 维度分组（?bucket + ?dim）：
// SQL 白名单/镜像契约 + 合并口径 + 路由校验/缓存/标签。AE 全部 mock（报告加权口径由 report.test.ts
// 既有模板测试锁定），D1 转化面用真实迁移内存库（createTestD1）。
import { describe, expect, it, vi, afterEach } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { writeConversion } from "../lib/conversions";
import {
  mergeTrendDimensionRows,
  queryTrendDimensionConversions,
  trendDimensionConversionQuery,
  trendDimensionSeriesQuery,
  trendDimensionTopQuery,
  type TrendDimensionRow,
} from "../lib/report-object";
import { DIMS, type Bucket, type Dim } from "../lib/report";
import { CONVERSION_DIM_COL } from "../lib/report-metrics";
import { CONVERSION_DIMENSIONS } from "../../shared/report-capabilities";
import { CLICK_AE_DATASETS } from "../lib/ae-dataset";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

const SINCE = "2026-11-01T00:00:00Z";

describe("#498 trend dimension query contracts (mirrors lib/report.ts + report-metrics.ts)", () => {
  it("uses the whitelisted AE column for every dim and excludes blocked rows", () => {
    const expected: Record<Dim, string> = {
      campaignId: "index1",
      offerId: "blob2",
      flowId: "blob3",
      landingId: "blob4",
      sourceId: "blob5",
      subId: "blob13",
      subId1: "blob14",
      subId2: "blob15",
      subId3: "blob16",
      subId4: "blob17",
      subId5: "blob18",
      country: "blob6",
      device: "blob7",
      os: "blob8",
      browser: "blob9",
    };
    for (const dim of DIMS) {
      const { sql } = trendDimensionTopQuery(dim, SINCE, undefined, undefined, 10, CLICK_AE_DATASETS.production);
      expect(sql).toContain(`SELECT\n  ${expected[dim]},`);
      expect(sql).toContain(`GROUP BY ${expected[dim]}`);
      expect(sql).toContain("index1 NOT LIKE '%:blocked'");
    }
  });

  it("renders each time-bucket expression", () => {
    const exprs: Record<string, string> = {
      hour: "toStartOfInterval(timestamp, INTERVAL '1' HOUR)",
      day: "toStartOfInterval(timestamp, INTERVAL '1' DAY)",
      month: "toStartOfMonth(timestamp)",
      weekday: "toDayOfWeek(timestamp)",
    };
    for (const [bucket, expr] of Object.entries(exprs)) {
      const { sql } = trendDimensionSeriesQuery(
        "campaignId",
        bucket as Bucket,
        SINCE,
        undefined,
        undefined,
        ["1"],
        CLICK_AE_DATASETS.production,
      );
      expect(sql).toContain(`${expr} AS bucket`);
    }
  });

  it("binds top-N limit as a literal and IN values as named params", () => {
    const { sql, params } = trendDimensionSeriesQuery(
      "offerId",
      "day",
      SINCE,
      "2026-11-30T00:00:00Z",
      undefined,
      ["a", "b"],
      CLICK_AE_DATASETS.production,
    );
    expect(sql).toContain("blob2 IN ($v_0,$v_1)");
    expect(params).toMatchObject({ v_0: "a", v_1: "b", until: "2026-11-30T00:00:00Z" });
    const top = trendDimensionTopQuery("campaignId", SINCE, undefined, undefined, 7, CLICK_AE_DATASETS.production);
    expect(top.sql).toContain("LIMIT 7");
  });

  it("passes #170 operator filters with bound params (eq/neq/in/not_in; empty IN fails closed)", () => {
    const { sql, params } = trendDimensionSeriesQuery(
      "country",
      "day",
      SINCE,
      undefined,
      { country: "in:US,CA", os: "neq:iOS" },
      ["US", "JP"],
      CLICK_AE_DATASETS.production,
    );
    expect(sql).toMatch(/blob6 IN \(\$f_country_0,\$f_country_1\)/);
    expect(sql).toMatch(/blob8 != \$f_os/);
    expect(params).toMatchObject({ f_country_0: "US", f_country_1: "CA", f_os: "iOS" });
    const empty = trendDimensionTopQuery(
      "country",
      SINCE,
      undefined,
      { country: "in:" },
      10,
      CLICK_AE_DATASETS.production,
    );
    expect(empty.sql).toContain("0 = 1");
  });

  it("refuses D1 conversion queries for non-attribution dims and unmappable filter dims", () => {
    expect(trendDimensionConversionQuery("subId", "day", SINCE, undefined, undefined, undefined)).toBeNull();
    expect(trendDimensionConversionQuery("campaignId", "day", SINCE, undefined, { subId: "s1" }, undefined)).toBeNull();
    const q = trendDimensionConversionQuery("offerId", "day", SINCE, undefined, { offerId: "in:o1,o2" }, undefined)!;
    expect(q.sql).toContain("offer_id IN (?,?)");
    expect(q.params).toEqual([SINCE, "o1", "o2"]);
  });

  it("merges conversion rows into the top-N click series and derives metrics", () => {
    const order = ["2", "1"];
    const clicks = [
      { dimValue: "1", bucket: "2026-11-01 00:00:00", clicks: 10, uniques: 7, cost: 2 },
      { dimValue: "2", bucket: "2026-11-01 00:00:00", clicks: 5, uniques: 4, cost: 0.5 },
    ];
    const convs = [
      {
        dimValue: "1",
        bucket: "2026-11-01 00:00:00",
        conversions: 2,
        sales: 1,
        leads: 1,
        rejected: 0,
        revenue: 20,
        payout: 6,
      },
      // 同值另一桶有转化无点击 → 补零点击行；不在 order 内的值被剔除。
      {
        dimValue: "1",
        bucket: "2026-11-02 00:00:00",
        conversions: 1,
        sales: 0,
        leads: 1,
        rejected: 0,
        revenue: 5,
        payout: 2,
      },
      {
        dimValue: "9",
        bucket: "2026-11-02 00:00:00",
        conversions: 99,
        sales: 0,
        leads: 0,
        rejected: 0,
        revenue: 9,
        payout: 9,
      },
    ];
    const rows = mergeTrendDimensionRows(clicks, convs, order);
    expect(rows.map((r) => r.dimValue)).toEqual(["2", "1", "1"]);
    expect(rows[0]).toMatchObject({ dimValue: "2", clicks: 5, conversions: 0, revenue: 0 });
    expect(rows[1]).toMatchObject({ dimValue: "1", clicks: 10, conversions: 2, revenue: 20 });
    expect(rows[1].profit).toBeCloseTo(18);
    expect(rows[1].epc).toBeCloseTo(2);
    expect(rows[1].cr).toBeCloseTo(0.2);
    expect(rows[2]).toMatchObject({
      dimValue: "1",
      bucket: "2026-11-02 00:00:00",
      clicks: 0,
      conversions: 1,
      revenue: 5,
    });
    expect(rows.some((r) => r.dimValue === "9")).toBe(false);
  });

  it("keeps D1 conversions scoped to the requested window and dim value", async () => {
    const db = await createTestD1();
    await writeConversion(db, {
      conversionId: "td-a",
      clickId: "td-a",
      campaignId: "a",
      offerId: "o",
      revenue: 30,
      payout: 10,
      status: "sale",
      createdAt: "2026-11-15T08:00:00.000Z",
    });
    await writeConversion(db, {
      conversionId: "td-b",
      clickId: "td-b",
      campaignId: "b",
      offerId: "o",
      revenue: 7,
      payout: 2,
      status: "sale",
      createdAt: "2026-11-15T09:00:00.000Z",
    });
    const rows = await queryTrendDimensionConversions(
      db,
      "campaignId",
      "day",
      SINCE,
      undefined,
      { campaignId: "a" },
      undefined,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dimValue: "a", conversions: 1, revenue: 30, payout: 10 });
    // bucket 与 AE 日桶同格式
    expect(rows[0].bucket).toMatch(/^\d{4}-\d{2}-\d{2} 00:00:00$/);
  });
});

describe("GET /api/report/over with bucket+dim (dimension-grouped trends)", () => {
  function mockAnalytics(rowsByQuery: (sql: string) => Array<Record<string, unknown>>) {
    const query = vi.fn((input: { query: string }) => ({ data: rowsByQuery(input.query) }));
    return { ANALYTICS_SQL: { query }, ...withEdgeCache({}) };
  }

  function dimensionMock(): ReturnType<typeof mockAnalytics> {
    return mockAnalytics((sql) => {
      if (sql.includes("bucket,")) {
        return [
          { index1: "1", bucket: "2026-11-01 00:00:00", clicks: 10, uniques: 7, cost: 0.1 },
          { index1: "2", bucket: "2026-11-01 00:00:00", clicks: 5, uniques: 4, cost: 0.05 },
          { index1: "2", bucket: "2026-11-02 00:00:00", clicks: 3, uniques: 2, cost: 0.02 },
        ];
      }
      return [
        { index1: "1", clicks: 10 },
        { index1: "2", clicks: 5 },
      ];
    });
  }

  it("returns per-(dimValue, bucket) rows ordered by top-N clicks then bucket", async () => {
    const env = dimensionMock();
    const response = await adminRequest(
      `/api/report/over?bucket=day&dim=campaignId&metrics=1&since_iso=${SINCE}&limit=3`,
      {},
      { ...env, DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      dim: string;
      bucket: string;
      limit: number;
      conversion_metrics_available: boolean;
      rows: TrendDimensionRow[];
      labels: Record<string, Record<string, string>>;
    };
    expect(body.dim).toBe("campaignId");
    expect(body.bucket).toBe("day");
    expect(body.limit).toBe(3);
    expect(body.conversion_metrics_available).toBe(true);
    expect(body.rows).toHaveLength(3);
    expect(body.rows.map((r) => [r.dimValue, r.bucket])).toEqual([
      ["1", "2026-11-01 00:00:00"],
      ["2", "2026-11-01 00:00:00"],
      ["2", "2026-11-02 00:00:00"],
    ]);
    expect(body.rows[0]).toMatchObject({ clicks: 10, uniques: 7, cost: 0.1, conversions: 0 });
  });

  it("attaches entity labels for the grouping dimension", async () => {
    const db = await createTestD1();
    db.exec("INSERT INTO campaigns(id, name) VALUES ('1', 'Alpha'), ('2', 'Beta')");
    const env = dimensionMock();
    const response = await adminRequest(
      `/api/report/over?bucket=day&dim=campaignId&since_iso=${SINCE}`,
      {},
      { ...env, DB: db },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { labels: Record<string, Record<string, string>> };
    expect(body.labels).toEqual({ campaignId: { "1": "Alpha", "2": "Beta" } });
  });

  it("flags conversion metrics unavailable for click-only dimensions and skips D1", async () => {
    const query = vi.fn().mockResolvedValue({ data: [{ dim_value: "s1", clicks: 3 }] });
    const db = { prepare: vi.fn() };
    const response = await adminRequest(
      `/api/report/over?bucket=day&dim=subId&metrics=1&since_iso=${SINCE}`,
      {},
      { ANALYTICS_SQL: { query }, ...withEdgeCache({}), DB: db },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversion_metrics_available: boolean };
    expect(body.conversion_metrics_available).toBe(false);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("rejects invalid dims, limits and conflicting campaign filters with 400", async () => {
    const query = vi.fn();
    const base = { ANALYTICS_SQL: { query }, ...withEdgeCache({}) };
    const badDim = await adminRequest(`/api/report/over?bucket=day&dim=notADim&since_iso=${SINCE}`, {}, base);
    expect(badDim.status).toBe(400);
    const badLimit = await adminRequest(
      `/api/report/over?bucket=day&dim=campaignId&limit=21&since_iso=${SINCE}`,
      {},
      base,
    );
    expect(badLimit.status).toBe(400);
    const conflict = await adminRequest(
      `/api/report/over?bucket=day&dim=campaignId&campaign_id=1&filter_campaignId=2&since_iso=${SINCE}`,
      {},
      base,
    );
    expect(conflict.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("returns empty rows and labels for an empty population", async () => {
    const env = mockAnalytics(() => []);
    const response = await adminRequest(
      `/api/report/over?bucket=day&dim=offerId&metrics=1&since_iso=${SINCE}`,
      {},
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { rows: unknown[]; labels: unknown; conversion_metrics_available: boolean };
    expect(body.rows).toEqual([]);
    expect(body.labels).toEqual({});
    // 未绑定 DB → 转化面不可用（既有 /over 契约同界）
    expect(body.conversion_metrics_available).toBe(false);
  });

  it("keeps dimension-trend cache keys distinct from plain time series", async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const query = vi.fn().mockResolvedValue({ data: [] });
    const env = { ANALYTICS_SQL: { query }, ...withEdgeCache({ get: vi.fn().mockResolvedValue(null), put }) };
    for (const endpoint of ["over?bucket=day", "over?bucket=day&dim=campaignId", "over?bucket=day&dim=country"]) {
      expect((await adminRequest(`/api/report/${endpoint}&since_iso=${SINCE}`, {}, env)).status).toBe(200);
    }
    expect(put.mock.calls.length).toBeGreaterThanOrEqual(3);
    const keys = put.mock.calls.map((call) => call[0]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[1]).not.toBe(keys[2]);
  });

  it("P1-e: aligns Trends D1 conversion dimensions with CONVERSION_DIM_COL and shared CONVERSION_DIMENSIONS", () => {
    const convKeys = Object.keys(CONVERSION_DIM_COL).sort();
    expect(convKeys).toEqual([...CONVERSION_DIMENSIONS].sort());
    for (const dim of CONVERSION_DIMENSIONS) {
      const q = trendDimensionConversionQuery(dim as Dim, "day", SINCE, undefined, undefined, undefined);
      expect(q, `trendDimensionConversionQuery should support ${dim}`).not.toBeNull();
      expect(q!.sql).toContain(CONVERSION_DIM_COL[dim as Dim]!);
    }
  });

  it("P1-e: returns non-zero D1 conversions and revenue for country/device/subId1 trends with metrics=1", async () => {
    const db = await createTestD1();
    await writeConversion(db, {
      conversionId: "c-geo",
      clickId: "ck-geo",
      campaignId: "1",
      offerId: "o1",
      revenue: 25,
      payout: 10,
      status: "sale",
      createdAt: "2026-11-01T10:00:00.000Z",
    });
    await db
      .prepare(
        "UPDATE conversions SET country = 'US', device = 'mobile', sub_id_1 = 's1a' WHERE conversion_id = 'c-geo'",
      )
      .run();
    const colMap: Record<string, string> = { country: "blob6", device: "blob7", subId1: "blob14" };
    const valMap: Record<string, string> = { country: "US", device: "mobile", subId1: "s1a" };
    for (const dim of ["country", "device", "subId1"] as const) {
      const aeCol = colMap[dim];
      const val = valMap[dim];
      const env = mockAnalytics((sql) =>
        sql.includes("bucket,")
          ? [{ [aeCol]: val, bucket: "2026-11-01 00:00:00", clicks: 5, uniques: 4, cost: 2 }]
          : [{ [aeCol]: val, clicks: 5 }],
      );
      const response = await adminRequest(
        `/api/report/over?bucket=day&dim=${dim}&metrics=1&since_iso=${SINCE}`,
        {},
        { ...env, DB: db },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        conversion_metrics_available: boolean;
        rows: TrendDimensionRow[];
      };
      expect(body.conversion_metrics_available).toBe(true);
      expect(body.rows).toHaveLength(1);
      expect(body.rows[0]).toMatchObject({ dimValue: val, conversions: 1, revenue: 25, payout: 10 });
    }
  });
});
