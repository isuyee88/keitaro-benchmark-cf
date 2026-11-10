// report-metrics.test.ts —— F4 转化/收入合并：SQL 口径 + 派生指标 + 维度/桶对齐。
import { describe, it, expect } from "vitest";

import type { ReportRow } from "./report";
import {
  CONVERSION_DIM_COL,
  conversionBucketQuery,
  conversionDimensionQuery,
  groupedConversionQuery,
  mergeBucketMetrics,
  mergeDimensionMetrics,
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
  it("只映射 D1 拥有的归因列；其他维度返回 null（不伪造数据）", () => {
    expect(Object.keys(CONVERSION_DIM_COL).sort()).toEqual([
      "campaignId",
      "flowId",
      "landingId",
      "offerId",
      "sourceId",
    ]);
    expect(conversionDimensionQuery("country", "2026-11-01T00:00:00Z")).toBeNull();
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
    expect(q.sql).toContain("GROUP BY offer_id, campaign_id");
    expect(q.params).toEqual(["2026-11-01T00:00:00Z"]);
  });

  it("有 until 拼左闭右开上界；非 D1 归因维度 → null（不伪造）", () => {
    const q = groupedConversionQuery(["offerId"], "2026-11-01T00:00:00Z", undefined, "2026-11-03T00:00:00Z")!;
    expect(q.sql).toContain("created_at < ?");
    expect(q.params).toEqual(["2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z"]);
    expect(groupedConversionQuery(["country"], "2026-11-01T00:00:00Z")).toBeNull();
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
