// report-metrics.test.ts —— F4 转化/收入合并：SQL 口径 + 派生指标 + 维度/桶对齐。
import { describe, it, expect } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";

import type { ReportRow } from "./report";
import {
  CONVERSION_DIM_COL,
  applyCostCorrections,
  conversionBucketQuery,
  conversionCurrencyQuery,
  conversionDimensionQuery,
  conversionTimeExpr,
  groupedConversionQuery,
  mergeBucketMetrics,
  mergeDimensionMetrics,
  queryConversionCurrencies,
  queryConversionDimension,
  withDerivedMetrics,
} from "./report-metrics";

const baseRow = (over: Partial<ReportRow>): ReportRow => ({
  campaignId: "c1",
  offerId: "o1",
  flowId: null,
  landingId: null,
  sourceId: null,
  subId: null,
  country: null,
  device: null,
  os: null,
  browser: null,
  clicks: 0,
  uniques: 0,
  ...over,
});

describe("conversionDimensionQuery", () => {
  it("映射 D1 归因列与 0077 扩展点击维度；未知维度返回 null", () => {
    expect(Object.keys(CONVERSION_DIM_COL).sort()).toEqual([
      "browser",
      "campaignId",
      "country",
      "device",
      "flowId",
      "landingId",
      "offerId",
      "os",
      "sourceId",
      "subId1",
      "subId2",
      "subId3",
      "subId4",
      "subId5",
    ]);
    expect(conversionDimensionQuery("country", "2026-11-01T00:00:00Z")?.sql).toContain("GROUP BY country");
    expect(conversionDimensionQuery("subId1", "2026-11-01T00:00:00Z")?.sql).toContain("GROUP BY sub_id_1");
    expect(conversionDimensionQuery("subId", "2026-11-01T00:00:00Z")).toBeNull();
  });

  it("approved 过滤 + since 下界 + 可选 until 上界（左闭右开）", () => {
    const q = conversionDimensionQuery("offerId", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z")!;
    expect(q.sql).toContain("status = 'approved'");
    expect(q.sql).toContain("created_at >= ?");
    expect(q.sql).toContain("created_at < ?");
    expect(q.sql).toContain("GROUP BY offer_id");
    expect(q.params).toEqual(["2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"]);
  });

  it("列名来自白名单，不含用户输入", () => {
    for (const dim of Object.keys(CONVERSION_DIM_COL) as Array<keyof typeof CONVERSION_DIM_COL>) {
      const q = conversionDimensionQuery(dim, "2026-11-01T00:00:00Z")!;
      expect(q.sql).toContain(`GROUP BY ${CONVERSION_DIM_COL[dim]}`);
    }
  });
});

describe("conversionBucketQuery", () => {
  it("hour/day/month 用 strftime 桶，weekday 归一到 1=Mon..7=Sun", () => {
    expect(conversionBucketQuery("hour", "x").sql).toContain("strftime('%Y-%m-%d %H:00:00', created_at)");
    expect(conversionBucketQuery("day", "x").sql).toContain("strftime('%Y-%m-%d 00:00:00', created_at)");
    expect(conversionBucketQuery("month", "x").sql).toContain("strftime('%Y-%m-01 00:00:00', created_at)");
    const wd = conversionBucketQuery("weekday", "x").sql;
    expect(wd).toContain("WHEN '0' THEN 7");
    expect(wd).toContain("ORDER BY bucket ASC");
  });

  it("#53 可选 until 上界（左闭右开）：无 until = 旧行为，有 until 拼第二参数", () => {
    const q = conversionBucketQuery("day", "2026-11-01T00:00:00.000Z", "2026-11-03T00:00:00.000Z");
    expect(q.sql).toContain("created_at >= ?");
    expect(q.sql).toContain("created_at < ?");
    expect(q.params).toEqual(["2026-11-01T00:00:00.000Z", "2026-11-03T00:00:00.000Z"]);
    const noUntil = conversionBucketQuery("day", "2026-11-01T00:00:00.000Z");
    expect(noUntil.sql).not.toContain("created_at < ?");
    expect(noUntil.params).toEqual(["2026-11-01T00:00:00.000Z"]);
  });
});

describe("#53 groupedConversionQuery", () => {
  it("D1 归因列内分组：since 下界 + approved，无 until 不拼上界", () => {
    const q = groupedConversionQuery(["offerId", "campaignId"], "2026-11-01T00:00:00Z")!;
    expect(q.sql).toContain("created_at >= ?");
    expect(q.sql).toContain("status = 'approved'");
    expect(q.sql).toContain("offer_id AS d0");
    expect(q.sql).toContain("GROUP BY d0, d1");
    expect(q.params).toEqual(["2026-11-01T00:00:00Z"]);
  });

  it("有 until 拼左闭右开上界；非 D1 归因维度 → null（不伪造）", () => {
    const q = groupedConversionQuery(["offerId"], "2026-11-01T00:00:00Z", undefined, "2026-11-03T00:00:00Z")!;
    expect(q.sql).toContain("created_at < ?");
    expect(q.params).toEqual(["2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z"]);
    expect(groupedConversionQuery(["subId"], "2026-11-01T00:00:00Z")).toBeNull();
    expect(groupedConversionQuery(["country"], "2026-11-01T00:00:00Z")?.sql).toContain("country AS d0");
  });

  it("#492 时间分组维度走 D1 时间桶表达式（与 AE 侧同格式，视图按 values 合并）", () => {
    const day = groupedConversionQuery(["day"], "2026-11-01T00:00:00Z")!;
    expect(day.sql).toContain("strftime('%Y-%m-%d 00:00:00', created_at) AS d0");
    expect(day.sql).toContain("GROUP BY d0");
    const weekday = groupedConversionQuery(["weekday"], "2026-11-01T00:00:00Z")!;
    expect(weekday.sql).toContain("CASE strftime('%w', created_at) WHEN '0' THEN 7 ELSE");
    const week = groupedConversionQuery(["week"], "2026-11-01T00:00:00Z")!;
    expect(week.sql).toContain("strftime('%w', created_at)");
    const year = groupedConversionQuery(["year"], "2026-11-01T00:00:00Z")!;
    expect(year.sql).toContain("strftime('%Y', created_at)");
    // 时间 × 归因混排可用；时间桶维度不参与「非归因维度」拒绝。
    expect(groupedConversionQuery(["hour", "offerId"], "2026-11-01T00:00:00Z")).not.toBeNull();
  });
});

describe("withDerivedMetrics / merge", () => {
  it("profit = revenue - cost；cr/epc 按 clicks；roi 在 cost=0 时为 0", () => {
    const out = withDerivedMetrics(baseRow({ clicks: 200, cost: 10, conversions: 4, revenue: 30, payout: 8 }));
    expect(out.profit).toBe(20);
    expect(out.cr).toBeCloseTo(0.02);
    expect(out.epc).toBeCloseTo(0.15);
    expect(out.roi).toBeCloseTo(2);
    expect(withDerivedMetrics(baseRow({ clicks: 0, cost: 0 })).roi).toBe(0);
    expect(withDerivedMetrics(baseRow({ clicks: 0 })).cr).toBe(0);
  });

  it("#135 costOverride：修正成本在共享边界参与 profit/cpc/roi，且标记 costAdjusted", () => {
    const out = withDerivedMetrics(baseRow({ clicks: 200, cost: 10, conversions: 4, revenue: 30, payout: 8 }), {
      costOverride: 5,
    });
    expect(out.cost).toBe(5); // 修正后的成本覆盖原值（绝对设值，非累加）
    expect(out.costAdjusted).toBe(true);
    expect(out.profit).toBe(25);
    expect(out.cpc).toBeCloseTo(0.025);
    expect(out.roi).toBeCloseTo(5);
    // 未提供 costOverride → 行为与旧版一致且标记 false
    const base = withDerivedMetrics(baseRow({ clicks: 200, cost: 10, conversions: 4, revenue: 30, payout: 8 }));
    expect(base.cost).toBe(10);
    expect(base.costAdjusted).toBe(false);
  });

  it("#135 applyCostCorrections：按维度键覆盖成本，未命中键不改（应用一次）", () => {
    const rows = [
      baseRow({ sourceId: "A", clicks: 10, cost: 50 }),
      baseRow({ sourceId: "B", clicks: 10, cost: 50 }),
      baseRow({ sourceId: "C", clicks: 10, cost: 50 }),
    ];
    const out = applyCostCorrections(rows, { A: 5, B: 0 }, (r) => r.sourceId ?? "");
    expect(out[0]).toMatchObject({ sourceId: "A", cost: 5, costAdjusted: true });
    expect(out[1]).toMatchObject({ sourceId: "B", cost: 0, costAdjusted: true });
    expect(out[2]).toMatchObject({ sourceId: "C", cost: 50, costAdjusted: false });
  });

  it("#347 uc 三率：分母=clicks；stream/global 未判定时不输出对应率（不伪造 0）", () => {
    const campaignOnly = withDerivedMetrics({ clicks: 200, uniques: 100 });
    expect(campaignOnly.ucCampaignRate).toBeCloseTo(0.5);
    expect("ucStreamRate" in campaignOnly).toBe(false);
    expect("ucGlobalRate" in campaignOnly).toBe(false);
    const three = withDerivedMetrics({ clicks: 200, uniques: 100, streamUniques: 50, globalUniques: 20 });
    expect(three.ucCampaignRate).toBeCloseTo(0.5);
    expect(three.ucStreamRate).toBeCloseTo(0.25);
    expect(three.ucGlobalRate).toBeCloseTo(0.1);
    expect(withDerivedMetrics({ clicks: 0, uniques: 0 }).ucCampaignRate).toBe(0);
  });

  it("mergeDimensionMetrics 按维度值对齐；未命中补 0", () => {
    const rows = [baseRow({ offerId: "o1", clicks: 10 }), baseRow({ offerId: "o2", clicks: 5 })];
    const out = mergeDimensionMetrics(rows, [{ value: "o1", conversions: 2, revenue: 9, payout: 3 }], "offerId");
    expect(out[0].conversions).toBe(2);
    expect(out[0].revenue).toBe(9);
    expect(out[0].profit).toBe(9);
    expect(out[0].cr).toBeCloseTo(0.2);
    expect(out[1].conversions).toBe(0);
    expect(out[1].profit).toBe(0);
  });

  it("mergeDimensionMetrics 用空的维度值匹配 ''（NULL 归并）", () => {
    const rows = [baseRow({ sourceId: null, clicks: 2 })];
    const out = mergeDimensionMetrics(rows, [{ value: "", conversions: 1, revenue: 4, payout: 1 }], "sourceId");
    expect(out[0].conversions).toBe(1);
    expect(out[0].epc).toBe(2);
  });

  it("mergeBucketMetrics 按 bucket 字符串对齐", () => {
    const rows = [
      baseRow({ bucket: "2026-11-01 00:00:00", clicks: 10, cost: 2 }),
      baseRow({ bucket: "2026-11-01 01:00:00", clicks: 3 }),
    ];
    const out = mergeBucketMetrics(rows, [{ bucket: "2026-11-01 00:00:00", conversions: 1, revenue: 5, payout: 2 }]);
    expect(out[0].revenue).toBe(5);
    expect(out[0].profit).toBe(3);
    expect(out[0].roi).toBeCloseTo(1.5);
    expect(out[1].conversions).toBe(0);
    expect(out[1].profit).toBe(0);
  });
});

describe("#346 payout 负值对冲与币种分桶", () => {
  it("approved 负值行在 revenue/payout SUM 中正确扣减（rejected 扣回）", async () => {
    const { createTestD1 } = await import("./testing/sqlite-d1");
    const db = await createTestD1();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id,click_id,campaign_id,status,conversion_type,revenue,payout,created_at) VALUES " +
          "('neg-1','c1','camp','approved','sale',10,5,'2026-11-02T00:00:00Z')," +
          "('neg-2','c2','camp','approved','sale',-4,0,'2026-11-02T01:00:00Z')",
      )
      .run();
    const q = conversionDimensionQuery("campaignId", "2026-11-01T00:00:00Z")!;
    // SUM 天然支持负值：10 + (-4) = 6，扣减不丢符号。
    expect(
      await db
        .prepare(q.sql)
        .bind(...q.params)
        .first(),
    ).toMatchObject({ conversions: 2, revenue: 6, payout: 5 });
  });

  it("conversionCurrencyQuery 按 currency 分桶（可选维度，同 CASE 口径，支持 until/campaign）", async () => {
    const { createTestD1 } = await import("./testing/sqlite-d1");
    const db = await createTestD1();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id,click_id,campaign_id,status,conversion_type,revenue,payout,currency,created_at) VALUES " +
          "('cur-1','c1','camp','approved','sale',10,2,'EUR','2026-11-02T00:00:00Z')," +
          "('cur-2','c2','camp','approved','sale',-4,0,'EUR','2026-11-02T01:00:00Z')," +
          "('cur-3','c3','camp','approved','sale',2.5,1,'USD','2026-11-02T02:00:00Z')," +
          "('cur-4','c4','camp','rejected','rejected',9,9,'USD','2026-11-02T03:00:00Z')",
      )
      .run();
    const rows = await queryConversionCurrencies(db, "2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z", "camp");
    // 多币种窗口不混算：EUR = 10-4=6，USD approved = 2.5（rejected 行不计 revenue）。
    expect(rows).toEqual([
      { currency: "EUR", conversions: 2, sales: 2, leads: 0, rejected: 0, rebills: 0, revenue: 6, payout: 2 },
      { currency: "USD", conversions: 1, sales: 1, leads: 0, rejected: 1, rebills: 0, revenue: 2.5, payout: 1 },
    ]);
    const q = conversionCurrencyQuery("2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z", "camp");
    expect(q.sql).toContain("GROUP BY currency");
    expect(q.sql).toContain("ORDER BY currency ASC");
    expect(q.sql).toContain("campaign_id = ?");
    expect(q.params).toEqual(["2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z", "camp"]);
  });
});

it("honors disabled count/revenue settings in dimension, bucket and grouped report queries", async () => {
  const { createTestD1 } = await import("./testing/sqlite-d1");
  const db = await createTestD1();
  await db
    .prepare(
      "INSERT INTO conversions(conversion_id,click_id,campaign_id,status,conversion_type,revenue,payout,created_at) VALUES ('1','c','camp','approved','sale',9,2,'2026-11-02T00:00:00Z')",
    )
    .run();
  const disabled = [{ id: "sale", includeInConversions: false, includeInRevenue: false }];
  for (const types of [disabled, []]) {
    const queries = [
      conversionDimensionQuery("campaignId", "2026-11-01T00:00:00Z", undefined, undefined, types)!,
      conversionBucketQuery("day", "2026-11-01T00:00:00Z", undefined, undefined, types),
      groupedConversionQuery(["campaignId"], "2026-11-01T00:00:00Z", undefined, undefined, types)!,
    ];
    for (const query of queries)
      expect(
        await db
          .prepare(query.sql)
          .bind(...query.params)
          .first(),
      ).toMatchObject({ conversions: 0, revenue: 0, payout: 0 });
  }
});

describe("#662 R5 conversion timeBasis (click vs conversion)", () => {
  it("conversionTimeExpr 默认/conversion 返回 created_at，click 返回 COALESCE(click_datetime, created_at)", () => {
    expect(conversionTimeExpr()).toBe("created_at");
    expect(conversionTimeExpr("conversion")).toBe("created_at");
    expect(conversionTimeExpr("click")).toBe("COALESCE(click_datetime, created_at)");
  });

  it("默认 timeBasis='conversion' 保持 created_at SQL 不变", () => {
    const dimDef = conversionDimensionQuery("offerId", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z")!;
    const dimExp = conversionDimensionQuery(
      "offerId",
      "2026-11-01T00:00:00Z",
      "2026-11-02T00:00:00Z",
      undefined,
      undefined,
      "conversion",
    )!;
    expect(dimExp).toEqual(dimDef);
    expect(dimDef.sql).toContain("created_at >= ?");
    expect(dimDef.sql).not.toContain("click_datetime");

    const bucketDef = conversionBucketQuery("day", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z");
    const bucketExp = conversionBucketQuery(
      "day",
      "2026-11-01T00:00:00Z",
      "2026-11-02T00:00:00Z",
      undefined,
      undefined,
      "conversion",
    );
    expect(bucketExp).toEqual(bucketDef);
    expect(bucketDef.sql).toContain("strftime('%Y-%m-%d 00:00:00', created_at)");
    expect(bucketDef.sql).not.toContain("click_datetime");

    const grpDef = groupedConversionQuery(
      ["hour", "offerId"],
      "2026-11-01T00:00:00Z",
      undefined,
      "2026-11-02T00:00:00Z",
    )!;
    const grpExp = groupedConversionQuery(
      ["hour", "offerId"],
      "2026-11-01T00:00:00Z",
      undefined,
      "2026-11-02T00:00:00Z",
      undefined,
      "conversion",
    )!;
    expect(grpExp).toEqual(grpDef);
    expect(grpDef.sql).toContain("strftime('%Y-%m-%d %H:00:00', created_at) AS d0");
    expect(grpDef.sql).not.toContain("click_datetime");

    const curDef = conversionCurrencyQuery("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "camp");
    const curExp = conversionCurrencyQuery(
      "2026-11-01T00:00:00Z",
      "2026-11-02T00:00:00Z",
      "camp",
      undefined,
      "conversion",
    );
    expect(curExp).toEqual(curDef);
    expect(curDef.sql).toContain("created_at >= ?");
    expect(curDef.sql).not.toContain("click_datetime");
  });

  it("timeBasis='click' 在 4 个查询构造器的 WHERE 与 GROUP BY 桶中均使用 COALESCE(click_datetime, created_at)", () => {
    const expr = "COALESCE(click_datetime, created_at)";

    const dim = conversionDimensionQuery(
      "offerId",
      "2026-11-01T00:00:00Z",
      "2026-11-02T00:00:00Z",
      "camp",
      undefined,
      "click",
    )!;
    expect(dim.sql).toContain(`${expr} >= ?`);
    expect(dim.sql).toContain(`${expr} < ?`);

    const bucketDay = conversionBucketQuery(
      "day",
      "2026-11-01T00:00:00Z",
      "2026-11-02T00:00:00Z",
      undefined,
      undefined,
      "click",
    );
    expect(bucketDay.sql).toContain(`strftime('%Y-%m-%d 00:00:00', ${expr}) AS bucket`);
    expect(bucketDay.sql).toContain(`${expr} >= ?`);
    expect(bucketDay.sql).toContain(`${expr} < ?`);

    const bucketWd = conversionBucketQuery("weekday", "2026-11-01T00:00:00Z", undefined, undefined, undefined, "click");
    expect(bucketWd.sql).toContain(
      `CASE strftime('%w', ${expr}) WHEN '0' THEN 7 ELSE CAST(strftime('%w', ${expr}) AS INTEGER) END AS bucket`,
    );

    const grp = groupedConversionQuery(
      ["day", "week", "weekday", "offerId"],
      "2026-11-01T00:00:00Z",
      undefined,
      "2026-11-02T00:00:00Z",
      undefined,
      "click",
    )!;
    expect(grp.sql).toContain(`strftime('%Y-%m-%d 00:00:00', ${expr}) AS d0`);
    expect(grp.sql).toContain(
      `date(${expr}, '-' || CAST(strftime('%w', ${expr}) AS TEXT) || ' days') || ' 00:00:00' AS d1`,
    );
    expect(grp.sql).toContain(
      `CASE strftime('%w', ${expr}) WHEN '0' THEN 7 ELSE CAST(strftime('%w', ${expr}) AS INTEGER) END AS d2`,
    );
    expect(grp.sql).toContain(`${expr} >= ?`);
    expect(grp.sql).toContain(`${expr} < ?`);

    const cur = conversionCurrencyQuery("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "camp", undefined, "click");
    expect(cur.sql).toContain(`${expr} >= ?`);
    expect(cur.sql).toContain(`${expr} < ?`);
  });
});

describe("#491 per-status revenue (sources list)", () => {
  it("conversionDimensionQuery 输出 per-status 收入列（status × conversion_type 口径）", () => {
    const q = conversionDimensionQuery("sourceId", "2026-11-01T00:00:00Z")!;
    expect(q.sql).toContain("revenue_sale");
    expect(q.sql).toContain("revenue_lead");
    expect(q.sql).toContain("revenue_rejected");
    expect(q.sql).toContain("revenue_trash");
    expect(q.sql).toContain("status = 'approved' AND conversion_type = 'sale' THEN COALESCE(revenue_account, revenue)");
    expect(q.sql).toContain(
      "status = 'rejected' AND conversion_type = 'trash' THEN COALESCE(revenue_account, revenue)",
    );
  });

  it("queryConversionDimension 把 per-status 收入列映射为数字字段", async () => {
    const rows = [
      {
        dim_value: "1",
        conversions: 1,
        sales: 1,
        leads: 0,
        rejected: 0,
        revenue: 10,
        payout: 5,
        revenue_sale: "10",
        revenue_lead: "0",
        revenue_rejected: "0",
        revenue_trash: "0",
      },
      {
        dim_value: "2",
        conversions: 1,
        sales: 0,
        leads: 0,
        rejected: 1,
        revenue: -2,
        payout: 0,
        revenue_sale: "0",
        revenue_lead: "0",
        revenue_rejected: "-2",
        revenue_trash: "0",
      },
    ];
    const db = {
      prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }),
    } as unknown as D1Database;
    const out = await queryConversionDimension(db, "sourceId", "2026-11-01T00:00:00Z");
    expect(out[0]).toMatchObject({ value: "1", revenueSale: 10, revenueLead: 0 });
    expect(out[1]).toMatchObject({ value: "2", revenueRejected: -2, revenueTrash: 0 });
  });

  it("mergeDimensionMetrics 把 per-status 收入并入行（含 only-conversion 行补 0）", () => {
    const clicks = [baseRow({ sourceId: "1", clicks: 4, uniques: 2, bots: 1, streamUniques: 2, globalUniques: 1 })];
    const metrics = [
      {
        value: "1",
        conversions: 1,
        sales: 1,
        leads: 0,
        rejected: 0,
        revenue: 10,
        payout: 5,
        revenueSale: 10,
        revenueLead: 0,
        revenueRejected: 0,
        revenueTrash: 0,
      },
      {
        value: "2",
        conversions: 0,
        sales: 0,
        leads: 0,
        rejected: 0,
        revenue: 0,
        payout: 0,
        revenueSale: 0,
        revenueLead: 0,
        revenueRejected: 0,
        revenueTrash: 0,
      },
    ];
    const out = mergeDimensionMetrics(clicks, metrics, "sourceId");
    const one = out.find((r) => String(r.sourceId) === "1")!;
    expect(one).toMatchObject({ bots: 1, streamUniques: 2, globalUniques: 1, revenueSale: 10 });
    const two = out.find((r) => String(r.sourceId) === "2")!;
    expect(two).toMatchObject({ revenueSale: 0, revenueLead: 0, revenueRejected: 0, revenueTrash: 0 });
  });
});

describe("P1-f D1 conversionBucketQuery & groupedConversionQuery timezone", () => {
  it("shifts day/weekday/month/week buckets by reportTimezone in D1 SQL", async () => {
    const shanghai = conversionBucketQuery(
      "day",
      "2026-11-01T00:00:00Z",
      undefined,
      undefined,
      undefined,
      "conversion",
      "Asia/Shanghai",
    );
    expect(shanghai.sql).toContain("'+480 minutes'");

    const ny = conversionBucketQuery(
      "day",
      "2026-11-01T00:00:00Z",
      undefined,
      undefined,
      undefined,
      "conversion",
      "America/New_York",
    );
    expect(ny.sql).toContain("'-300 minutes'");

    const grp = groupedConversionQuery(
      ["day"],
      "2026-11-01T00:00:00Z",
      undefined,
      undefined,
      undefined,
      "conversion",
      "Asia/Shanghai",
    )!;
    expect(grp.sql).toContain("'+480 minutes'");
  });

  it("changes day bucket boundaries across timezones on real SQLite D1", async () => {
    const { createTestD1 } = await import("./testing/sqlite-d1");
    const { writeConversion } = await import("./conversions");
    const { queryConversionBuckets } = await import("./report-metrics");
    const db = await createTestD1();
    // 2026-11-15T18:00:00Z -> Asia/Shanghai (UTC+8) is 2026-11-16 02:00; America/New_York (UTC-5) is 2026-11-15 13:00
    await writeConversion(db, {
      conversionId: "tz-1",
      clickId: "tz-1",
      campaignId: "c1",
      offerId: "o1",
      revenue: 10,
      payout: 5,
      status: "sale",
      createdAt: "2026-11-15T18:00:00.000Z",
    });
    const shanghaiRows = await queryConversionBuckets(
      db,
      "day",
      "2026-11-15T00:00:00Z",
      "2026-11-17T00:00:00Z",
      undefined,
      undefined,
      "conversion",
      "Asia/Shanghai",
    );
    const nyRows = await queryConversionBuckets(
      db,
      "day",
      "2026-11-15T00:00:00Z",
      "2026-11-17T00:00:00Z",
      undefined,
      undefined,
      "conversion",
      "America/New_York",
    );
    expect(shanghaiRows[0]?.bucket).toBe("2026-11-16 00:00:00");
    expect(nyRows[0]?.bucket).toBe("2026-11-15 00:00:00");
  });
});

describe("#1188 F3 / #1189 报表消费账户币种换算值 (revenue_account / payout_account)", () => {
  it("EUR + USD 混合转化写入后按 revenue_account/payout_account 聚合，缺失汇率时回落原币并保留 rejected 负值扣回", async () => {
    const { createTestD1 } = await import("./testing/sqlite-d1");
    const { upsertFxRates, convertAmount, loadFxRates, resetFxRatesCache } = await import("./fx-rates");
    const { writeConversion } = await import("./conversions");
    const { queryConversionBuckets, queryGroupedConversions } = await import("./report-metrics");

    resetFxRatesCache();
    const db = await createTestD1();
    await upsertFxRates(db, [{ baseCurrency: "EUR", quoteCurrency: "USD", rate: 1.1, source: "test" }]);
    const { rates } = await loadFxRates({ DB: db } as never);

    // 1. EUR 转化：100 EUR -> 110 USD（payout 20 EUR -> 22 USD）
    const eurRev = convertAmount(100, "EUR", "USD", rates);
    const eurPay = convertAmount(20, "EUR", "USD", rates);
    expect(eurRev).toMatchObject({ ok: true, amount: 110 });
    expect(eurPay).toMatchObject({ ok: true, amount: 22 });
    await writeConversion(db, {
      conversionId: "fx-eur-1",
      clickId: "fx-eur-1",
      campaignId: "camp-fx",
      offerId: "o1",
      revenue: 100,
      payout: 20,
      currency: "EUR",
      accountCurrency: "USD",
      revenueAccount: eurRev.ok ? eurRev.amount : null,
      payoutAccount: eurPay.ok ? eurPay.amount : null,
      status: "sale",
      createdAt: "2026-11-10T01:00:00.000Z",
    });

    // 2. USD 转化：50 USD（同币种，revenue_account = 50, payout_account = 10）
    await writeConversion(db, {
      conversionId: "fx-usd-1",
      clickId: "fx-usd-1",
      campaignId: "camp-fx",
      offerId: "o1",
      revenue: 50,
      payout: 10,
      currency: "USD",
      accountCurrency: "USD",
      revenueAccount: 50,
      payoutAccount: 10,
      status: "sale",
      createdAt: "2026-11-10T02:00:00.000Z",
    });

    // 3. EUR rejected 负值扣回：-10 EUR -> -11 USD（payout -2 EUR -> -2.2 USD）
    const rejRev = convertAmount(-10, "EUR", "USD", rates);
    const rejPay = convertAmount(-2, "EUR", "USD", rates);
    await writeConversion(db, {
      conversionId: "fx-eur-rej",
      clickId: "fx-eur-rej",
      campaignId: "camp-fx",
      offerId: "o1",
      revenue: -10,
      payout: -2,
      currency: "EUR",
      accountCurrency: "USD",
      revenueAccount: rejRev.ok ? rejRev.amount : null,
      payoutAccount: rejPay.ok ? rejPay.amount : null,
      status: "rejected",
      createdAt: "2026-11-10T03:00:00.000Z",
    });

    // 4. 缺失汇率（GBP -> USD 未配置，revenue_account 为 null）：COALESCE 回落原币 15 / 3
    await writeConversion(db, {
      conversionId: "fx-gbp-missing",
      clickId: "fx-gbp-missing",
      campaignId: "camp-fx",
      offerId: "o1",
      revenue: 15,
      payout: 3,
      currency: "GBP",
      accountCurrency: "USD",
      revenueAccount: null,
      payoutAccount: null,
      status: "sale",
      createdAt: "2026-11-10T04:00:00.000Z",
    });

    // 含 rejected 扣回的 types（默认口径：sale 与 rejected 均 includeInRevenue=true）
    const types = [
      { id: "sale", includeInConversions: true, includeInRevenue: true },
      { id: "rejected", includeInConversions: false, includeInRevenue: true },
    ];
    // 预期总账户收入 = 110 + 50 - 11 + 15 = 164；总账户 payout = 22 + 10 - 2.2 + 3 = 32.8
    const dimRows = await queryConversionDimension(
      db,
      "campaignId",
      "2026-11-10T00:00:00.000Z",
      "2026-11-11T00:00:00.000Z",
      "camp-fx",
      types,
    );
    expect(dimRows).toHaveLength(1);
    expect(dimRows[0].conversions).toBe(3);
    expect(dimRows[0].sales).toBe(3);
    expect(dimRows[0].rejected).toBe(1);
    expect(dimRows[0].revenue).toBeCloseTo(164);
    expect(dimRows[0].payout).toBeCloseTo(32.8);
    expect(dimRows[0].revenueSale).toBeCloseTo(175); // 110 + 50 + 15
    expect(dimRows[0].revenueRejected).toBeCloseTo(-11);

    const bucketRows = await queryConversionBuckets(
      db,
      "day",
      "2026-11-10T00:00:00.000Z",
      "2026-11-11T00:00:00.000Z",
      { campaignId: "camp-fx" },
      types,
    );
    expect(bucketRows).toHaveLength(1);
    expect(bucketRows[0].revenue).toBeCloseTo(164);
    expect(bucketRows[0].payout).toBeCloseTo(32.8);

    const groupedRows = await queryGroupedConversions(
      db,
      ["campaignId"],
      "2026-11-10T00:00:00.000Z",
      { campaignId: "camp-fx" },
      "2026-11-11T00:00:00.000Z",
      types,
    );
    expect(groupedRows).toHaveLength(1);
    expect(groupedRows![0].revenue).toBeCloseTo(164);
    expect(groupedRows![0].payout).toBeCloseTo(32.8);

    // currencyBreakdown 仍按原币分组核对（EUR: 100 - 10 = 90, USD: 50, GBP: 15）
    const currencies = await queryConversionCurrencies(
      db,
      "2026-11-10T00:00:00.000Z",
      "2026-11-11T00:00:00.000Z",
      "camp-fx",
      types,
    );
    expect(currencies.map((c) => [c.currency, c.revenue])).toEqual([
      ["EUR", 90],
      ["GBP", 15],
      ["USD", 50],
    ]);
  });
});
