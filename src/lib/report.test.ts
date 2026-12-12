// report.test.ts —— #49 / #48 报表口径与条件格式纯函数矩阵。
import { describe, it, expect } from "vitest";

import {
  conversionsSummarySql,
  dimensionReportQuery,
  groupedDimensionQuery,
  shiftedBucketExpr,
  timeSeriesReportQuery,
} from "./report";
import { isLegalTransition, type ConversionType } from "./settings";
import { highlightTone, type HighlightRule } from "../../shared/custom-metrics";

describe("dimensionReportQuery", () => {
  it("uses the AE blob column for source dimensions", () => {
    const query = dimensionReportQuery("sourceId", "2026-11-08T00:00:00.000Z");
    expect(query.sql).toContain("blob5,");
    expect(query.sql).not.toContain("AS sourceId");
    expect(query.sql).toContain("GROUP BY blob5");
    expect(query.sql).not.toContain("AS sourceId");
  });

  it("excludes blocked-click rows from cross-campaign queries but not from per-campaign queries", () => {
    const all = dimensionReportQuery("campaignId", "2026-11-08T00:00:00.000Z");
    expect(all.sql).toContain("index1 NOT LIKE '%:blocked'");
    const campaign = dimensionReportQuery("campaignId", "2026-11-08T00:00:00.000Z", "1");
    expect(campaign.sql).not.toContain(":blocked");
  });

  it("#491 dimension 查询投影 bots / UC stream·global（blob10 / d5 / d6）", () => {
    const q = dimensionReportQuery("sourceId", "2026-11-08T00:00:00.000Z");
    expect(q.sql).toContain("SUM(double5)          AS streamUniques");
    expect(q.sql).toContain("SUM(double6)          AS globalUniques");
    expect(q.sql).toContain("SUM(CASE WHEN blob10 = '1' THEN 1 ELSE 0 END) AS bots");
  });
});

// —— #49 conversionsSummarySql 口径矩阵 ——

describe("conversionsSummarySql (#49)", () => {
  const types = (over: Array<Partial<ConversionType> & { id: string }>): ConversionType[] =>
    over.map((t) => ({
      name: t.id,
      values: [],
      includeInConversions: true,
      includeInRevenue: true,
      sendPostback: false,
      nextStatuses: [],
      ...t,
    }));

  it("includeInConversions=true 的类型进入 conversions 口径", () => {
    const sql = conversionsSummarySql(types([{ id: "sale" }, { id: "lead", includeInConversions: false }]));
    expect(sql).toContain("conversion_type IN ('sale')");
    // lead 只出现在 revenue / payout / unconverted_count CASE（includeInRevenue=true），conversions CASE 不含。
    expect(sql.match(/'lead'/g)?.length).toBe(3);
  });

  it("includeInRevenue 独立于 conversions 口径", () => {
    const sql = conversionsSummarySql(
      types([
        { id: "sale", includeInRevenue: false },
        { id: "lead", includeInConversions: false, includeInRevenue: true },
      ]),
    );
    // conversions CASE 只含 sale；revenue CASE 只含 lead。
    expect(sql).toContain("conversion_type IN ('sale')");
  });

  it("explicit all-off conversion types produce zero metrics", () => {
    const sql = conversionsSummarySql(
      types([
        { id: "sale", includeInConversions: false, includeInRevenue: false },
        { id: "lead", includeInConversions: false, includeInRevenue: false },
      ]),
    );
    // conversions + revenue 两处回落（rejected 列本就是 status='rejected'，不计数）。
    expect(sql).toContain("CASE WHEN 0 = 1 THEN 1 ELSE 0 END");
    expect(sql).toContain("CASE WHEN 0 = 1 THEN COALESCE(revenue_account, revenue) ELSE 0 END");
  });

  it("单引号转义：类型 id 含 ' 时 SQL 注入被中和", () => {
    const sql = conversionsSummarySql(types([{ id: "o'brien" }]));
    expect(sql).toContain("'o''brien'");
  });

  it("输出列与统计桶齐全（total/conversions/rejected/revenue/payout）", () => {
    const sql = conversionsSummarySql(types([{ id: "sale" }]));
    for (const col of ["AS total", "AS conversions", "AS rejected", "AS revenue", "AS payout"]) {
      expect(sql).toContain(col);
    }
    expect(sql).toContain("FROM conversions");
    expect(sql).toContain("WHERE created_at >= ?");
  });

  // #1189 P0-2：rebill 曾有枚举无指标 → 续费收入在所有报表恒为 0。汇总口径必须自带 rebills 计数与
  // revenue_rebill 分桶（硬编码 status='approved' AND conversion_type='rebill'，不依赖设置是否启用）。
  it("rebill 续费口径：rebills 计数与 revenue_rebill 分桶始终可用", () => {
    const sql = conversionsSummarySql(types([{ id: "sale" }, { id: "rebill" }]));
    expect(sql).toContain("AS rebills");
    expect(sql).toContain("AS revenue_rebill");
    expect(sql.match(/status = 'approved' AND conversion_type = 'rebill'/g)?.length).toBe(2);
  });
});

// —— #49 isLegalTransition 流转矩阵 ——

describe("isLegalTransition (#49)", () => {
  const items: ConversionType[] = [
    {
      id: "sale",
      name: "Sale",
      values: [],
      includeInConversions: true,
      includeInRevenue: true,
      sendPostback: false,
      nextStatuses: ["lead", "rejected"],
    },
    {
      id: "trash",
      name: "Trash",
      values: [],
      includeInConversions: true,
      includeInRevenue: true,
      sendPostback: false,
      nextStatuses: [],
    },
  ];

  it("sale → rejected 合法；sale → sale 合法（同类型重复回传幂等豁免）", () => {
    expect(isLegalTransition(items, "sale", "rejected")).toBe(true);
    expect(isLegalTransition(items, "sale", "sale")).toBe(true);
  });

  it("sale → trash 非法（trash ∉ sale.nextStatuses）；trash → sale 非法（nextStatuses 空）", () => {
    expect(isLegalTransition(items, "sale", "trash")).toBe(false);
    expect(isLegalTransition(items, "trash", "sale")).toBe(false);
  });

  it("既有行类型未配置/为 null → 合法（存量数据兼容）", () => {
    expect(isLegalTransition(items, "legacy-type", "sale")).toBe(true);
    expect(isLegalTransition(items, null, "sale")).toBe(true);
    expect(isLegalTransition(items, undefined, "sale")).toBe(true);
  });
});

// —— #48 highlightTone 条件格式矩阵 ——

describe("highlightTone (#48)", () => {
  const rule = (over: Partial<HighlightRule>): HighlightRule => ({ op: "<", threshold: 0, tone: "neg", ...over });

  it("op 四操作符边界：阈值命中点（<= 含等值，< 不含）", () => {
    expect(highlightTone(rule({ op: "<", threshold: 0 }), -1)).toBe("neg");
    expect(highlightTone(rule({ op: "<", threshold: 0 }), 0)).toBeNull();
    expect(highlightTone(rule({ op: "<=", threshold: 0 }), 0)).toBe("neg");
    expect(highlightTone(rule({ op: ">", threshold: 0.3 }), 0.3)).toBeNull();
    expect(highlightTone(rule({ op: ">=", threshold: 0.3 }), 0.3)).toBe("neg");
    expect(highlightTone(rule({ op: ">", threshold: 0.3 }), 0.31)).toBe("neg");
  });

  it("tone=green：命中返回 pos", () => {
    expect(highlightTone(rule({ op: ">=", threshold: 0.3, tone: "pos" }), 0.5)).toBe("pos");
    expect(highlightTone(rule({ op: ">=", threshold: 0.3, tone: "pos" }), 0.2)).toBeNull();
  });

  it("未命中/null/NaN/Infinity → null（中性渲染，保持 ▲▼ 双通道回落）", () => {
    expect(highlightTone(rule({ op: ">", threshold: 0 }), -5)).toBeNull();
    expect(highlightTone(undefined, 1)).toBeNull();
    expect(highlightTone(rule({ op: ">", threshold: 0 }), null as unknown as number)).toBeNull();
    expect(highlightTone(rule({ op: ">", threshold: 0 }), NaN)).toBeNull();
    expect(highlightTone(rule({ op: ">", threshold: 0 }), Infinity as unknown as number)).toBeNull();
  });
});

describe("P1-f shiftedBucketExpr & reportTimezone bucketing", () => {
  it("keeps UTC unshifted when tz is UTC or omitted", () => {
    expect(shiftedBucketExpr("day", "UTC")).toBe("toStartOfInterval(timestamp, INTERVAL '1' DAY)");
    expect(shiftedBucketExpr("day")).toBe("toStartOfInterval(timestamp, INTERVAL '1' DAY)");
  });

  it("shifts AE bucket expressions by valid IANA offset and rejects SQL injection in tz", () => {
    const shanghaiDay = shiftedBucketExpr("day", "Asia/Shanghai");
    expect(shanghaiDay).toContain("INTERVAL '8' HOUR");
    const nyDay = shiftedBucketExpr("day", "America/New_York", Date.UTC(2026, 10, 15));
    expect(nyDay).toContain("INTERVAL '-5' HOUR");

    // SQL injection attempt falls back safely without interpolating raw input
    const injected = shiftedBucketExpr("day", "UTC'; DROP TABLE clicks;--");
    expect(injected).not.toContain("DROP TABLE");
    expect(injected).toBe("toStartOfInterval(timestamp, INTERVAL '1' DAY)");
  });

  it("propagates reportTimezone into timeSeriesReportQuery and groupedDimensionQuery", () => {
    const ts = timeSeriesReportQuery("2026-11-01T00:00:00Z", "day", undefined, undefined, undefined, "Asia/Shanghai");
    expect(ts.sql).toContain("INTERVAL '8' HOUR");
    const grp = groupedDimensionQuery(
      ["day"],
      "2026-11-01T00:00:00Z",
      undefined,
      undefined,
      undefined,
      undefined,
      "Asia/Shanghai",
    );
    expect(grp.sql).toContain("INTERVAL '8' HOUR");
  });
});
