// report.test.ts —— M3.3 报表读引擎：SQL 模板 + 维度白名单 + 路由。
import { describe, it, expect, vi } from "vitest";
import { app } from "../app";
import { campaignReportQuery, dimensionReportQuery, mapRows, DIMS } from "../lib/report";

const ENV = {
  ANALYTICS_SQL: {},
  AE_STATS_CACHE: {},
};

// —— SQL 模板断言 ——
describe("report.ts SQL 模板（加权口径）", () => {
  it("campaignReportQuery 带去哪条件 + Analytics SQL 自动加权（COUNT()/SUM(double1)）", () => {
    const { sql, params } = campaignReportQuery("camp-1", "2026-11-01T00:00:00Z");
    expect(params.campaign).toBe("camp-1");
    expect(params.since).toBe("2026-11-01T00:00:00Z");
    expect(sql).toContain('FROM events.analyticsEngine."keitaro_click_events"');
    expect(sql).toContain("WHERE index1 = $campaign");
    expect(sql).toContain("timestamp >= $since");
    expect(sql).toContain("COUNT()"); // 0 参 COUNT，自动套采样权重
    expect(sql).toContain("SUM(double1)"); // 唯一访客（自动加权）
    expect(sql).not.toContain("_sample_interval"); // Analytics SQL 方言无此列
    expect(sql).not.toContain("accountTag"); // binding 自带 scope
  });

  it("dimensionReportQuery 走白名单列（禁拼接注入）", () => {
    for (const dim of DIMS) {
      const { sql } = dimensionReportQuery(dim, "2026-11-01T00:00:00Z");
      expect(sql).toContain("GROUP BY"); // 出现即可;具体列由 DIM_COL 白名单
    }
    // 未知维度应被类型系统/校验拒绝（路由层 400）
  });

  it("mapRows 归一化数值", () => {
    const out = mapRows([{ campaignId: "c", offerId: "o", clicks: "42", uniques: "7" }]);
    expect(out[0].clicks).toBe(42);
    expect(out[0].uniques).toBe(7);
  });
});

// —— 路由（mock binding）——
describe("GET /api/report 路由", () => {
  it("缺 campaign → 400", async () => {
    const r = await app.request("/api/report", {}, ENV);
    expect(r.status).toBe(400);
  });

  it("campaign 路径 mock 数据 → 200 加权报告", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ campaignId: "camp-1", offerId: "offer-1", clicks: "120", uniques: "30" }],
    });
    const env = { ANALYTICS_SQL: { query: mockQuery } };
    const r = await app.request("/api/report?campaign=camp-1", {}, env);
    expect(r.status).toBe(200);
    const body: { ok: boolean; rows: Array<{ offerId: string; clicks: number }> } = await r.json();
    expect(body.ok).toBe(true);
    expect(body.rows[0].offerId).toBe("offer-1");
    expect(body.rows[0].clicks).toBe(120);
    expect(mockQuery).toHaveBeenCalled();
    // 查询参数带时间下界与 $campaign
    const call = mockQuery.mock.calls[0][0];
    expect(call.params.campaign).toBe("camp-1");
  });

  it("/over 未知 dim → 400", async () => {
    const r = await app.request("/api/report/over?dim=nope", {}, ENV);
    expect(r.status).toBe(400);
  });

  it("/over 合法 dim → 200（miss 实时查并回填缓存）", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ offerId: "offer-1", clicks: "5", uniques: "2" }],
    });
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) };
    const env = { ANALYTICS_SQL: { query: mockQuery }, AE_STATS_CACHE: kv };
    const r = await app.request("/api/report/over?dim=offerId", {}, env);
    expect(r.status).toBe(200);
    expect(mockQuery).toHaveBeenCalled();
    expect(kv.put).toHaveBeenCalled(); // miss → 回填 ae-stats-cache
  });

  it("/over 缓存命中 → 不查 AE，走陈旧缓存", async () => {
    const mockQuery = vi.fn();
    const cachedRows = [{ offerId: "offer-1", clicks: 5, uniques: 2 }];
    const kv = { get: vi.fn().mockResolvedValue(cachedRows), put: vi.fn() };
    const env = { ANALYTICS_SQL: { query: mockQuery }, AE_STATS_CACHE: kv };
    const r = await app.request("/api/report/over?dim=offerId", {}, env);
    expect(r.status).toBe(200);
    expect(mockQuery).not.toHaveBeenCalled(); // 命中即回，不查 AE
    const body: { rows: Array<{ offerId: string }> } = await r.json();
    expect(body.rows[0].offerId).toBe("offer-1");
  });

  it("后端查询抛错 → 502", async () => {
    const env = { ANALYTICS_SQL: { query: vi.fn().mockRejectedValue(new Error("ae down")) }, AE_STATS_CACHE: {} };
    const r = await app.request("/api/report?campaign=camp-1", {}, env);
    expect(r.status).toBe(502);
  });
});