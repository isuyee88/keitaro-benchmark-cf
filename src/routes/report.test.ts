// report.test.ts —— M3.3 报表读引擎：SQL 模板 + 维度白名单 + 路由。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import {
  campaignReportQuery,
  dimensionReportQuery,
  groupedDimensionQuery,
  timeSeriesReportQuery,
  mapRows,
  mapGroupRows,
  DIMS,
} from "../lib/report";
import { CLICK_AE_DATASETS } from "../lib/ae-dataset";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

const ENV = {
  ANALYTICS_SQL: {},
  ...withEdgeCache({}),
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

  it("can target the simulated-production preview dataset explicitly", () => {
    const query = dimensionReportQuery(
      "sourceId",
      "2026-11-08T00:00:00.000Z",
      undefined,
      undefined,
      CLICK_AE_DATASETS.preview,
    );
    expect(query.sql).toContain('FROM events.analyticsEngine."keitaro_click_events_preview"');
  });

  it("G7b timeSeriesReportQuery → toStartOfInterval 时间桶（白名单 interval）", () => {
    const hour = timeSeriesReportQuery("2026-11-01T00:00:00Z", "hour");
    expect(hour.sql).toContain("toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS bucket");
    expect(hour.sql).toContain("GROUP BY bucket");
    expect(hour.sql).toContain("ORDER BY bucket ASC");
    expect(hour.sql).toContain("COUNT()");
    expect(hour.sql).toContain("SUM(double1)");
    expect(hour.sql).not.toContain("accountTag");
    const day = timeSeriesReportQuery("2026-11-01T00:00:00Z", "day");
    expect(day.sql).toContain("INTERVAL '1' DAY");
    // Trends：Months / Weekdays
    expect(timeSeriesReportQuery("2026-11-01T00:00:00Z", "month").sql).toContain("toStartOfMonth(timestamp) AS bucket");
    expect(timeSeriesReportQuery("2026-11-01T00:00:00Z", "weekday").sql).toContain("toDayOfWeek(timestamp) AS bucket");
  });

  it("dimensionReportQuery 可选 campaign 过滤（Dashboard 面板按 campaign 下钻）", () => {
    const noFilter = dimensionReportQuery("offerId", "2026-11-01T00:00:00Z");
    expect(noFilter.sql).not.toContain("index1 = $campaign");
    expect(noFilter.params).toEqual({ since: "2026-11-01T00:00:00Z" });
    const filtered = dimensionReportQuery("offerId", "2026-11-01T00:00:00Z", "camp-1");
    expect(filtered.sql).toContain("index1 = $campaign");
    expect(filtered.params).toEqual({ since: "2026-11-01T00:00:00Z", campaign: "camp-1" });
  });

  it("mapRows 归一化数值", () => {
    const out = mapRows([{ campaignId: "c", offerId: "o", clicks: "42", uniques: "7" }]);
    expect(out[0].clicks).toBe(42);
    expect(out[0].uniques).toBe(7);
  });

  it("#36 groupedDimensionQuery 分页：默认 LIMIT 501 探测、无 OFFSET；显式参数为字面量", () => {
    const def = groupedDimensionQuery(["offerId"], "2026-11-01T00:00:00Z");
    expect(def.sql).toContain("LIMIT 501"); // +1 探测 has_more
    expect(def.sql).not.toContain("OFFSET");

    const paged = groupedDimensionQuery(["country", "offerId"], "2026-11-01T00:00:00Z", undefined, {
      limit: 2000,
      offset: 2000,
    });
    expect(paged.sql).toContain("LIMIT 2001");
    expect(paged.sql).toContain("OFFSET 2000");
    // 物理列保持原名（AE SQL 不支持物理列 AS d0 后在 GROUP BY 中引用别名）。
    expect(paged.sql).toContain("GROUP BY blob6, blob2");
    expect(paged.sql).toContain("blob6,\n  blob2");
  });

  it("#105 groupedDimensionQuery 含 bots 聚合（blob10=is_bot 加权 CASE SUM）；mapGroupRows 归一", () => {
    const q = groupedDimensionQuery(["flowId"], "2026-11-01T00:00:00Z");
    expect(q.sql).toContain("blob3,");
    expect(q.sql).not.toContain("AS d0");
    expect(q.sql).not.toContain("OFFSET");
    expect(q.sql).toContain("SUM(CASE WHEN blob10 = '1' THEN 1 ELSE 0 END) AS bots");
    const rows = mapGroupRows(
      [
        { d0: "f1", clicks: 10, uniques: 8, cost: 1, bots: 3 },
        // 旧未别名行（d0 缺失）→ DIM_COL 回退取值，保持兼容。
        { blob3: "f2", clicks: 5, uniques: 5, cost: 0 }, // bots 缺失 → 0 兜底
      ],
      ["flowId"],
    );
    expect(rows[0]).toMatchObject({ values: ["f1"], clicks: 10, uniques: 8, bots: 3 });
    expect(rows[1]).toMatchObject({ values: ["f2"], bots: 0 });
  });

  it("#492 时间分组维度输出日历桶表达式（AE 方言白名单）", () => {
    const exprs: Record<string, string> = {
      year: "toYear(timestamp) AS d0",
      month: "toStartOfMonth(timestamp) AS d0",
      week: "toStartOfWeek(timestamp) AS d0",
      weekday: "toDayOfWeek(timestamp) AS d0",
      day: "toStartOfInterval(timestamp, INTERVAL '1' DAY) AS d0",
      hour: "toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS d0",
    };
    for (const [dim, expr] of Object.entries(exprs)) {
      const q = groupedDimensionQuery([dim as never], "2026-11-01T00:00:00Z");
      expect(q.sql).toContain(expr);
      expect(q.sql).toContain("GROUP BY d0");
    }
    // 时间维度与实体维度可混排，行值按 dims 顺序由 d0..dN 映射。
    const mixed = mapGroupRows([{ d0: "2026", d1: "US", clicks: 3 }], ["year", "country"]);
    expect(mixed[0].values).toEqual(["2026", "US"]);
  });
});

// —— 路由（mock binding）——
describe("GET /api/report 路由", () => {
  it("缺 campaign → 400", async () => {
    const r = await adminRequest("/api/report", {}, ENV);
    expect(r.status).toBe(400);
  });

  it("campaign 超长 / since_iso 非法 → 400（防超长缓存键）", async () => {
    expect((await adminRequest(`/api/report?campaign=${"x".repeat(129)}`, {}, ENV)).status).toBe(400);
    expect((await adminRequest("/api/report?campaign=c&since_iso=not-a-date", {}, ENV)).status).toBe(400);
    expect((await adminRequest("/api/report/over?dim=offerId&since_iso=not-a-date", {}, ENV)).status).toBe(400);
  });

  it("campaign 路径 mock 数据 → 200 加权报告", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ campaignId: "camp-1", offerId: "offer-1", clicks: "120", uniques: "30" }],
    });
    const env = { ANALYTICS_SQL: { query: mockQuery } };
    const r = await adminRequest("/api/report?campaign=camp-1", {}, env);
    expect(r.status).toBe(200);
    // #230：管理聚合读只保留内部 KV 缓存，HTTP 不缓存。
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body: { ok: boolean; rows: Array<{ offerId: string; clicks: number }> } = await r.json();
    expect(body.ok).toBe(true);
    expect(body.rows[0].offerId).toBe("offer-1");
    expect(body.rows[0].clicks).toBe(120);
    expect(mockQuery).toHaveBeenCalled();
    // 查询参数带时间下界与 $campaign
    const call = mockQuery.mock.calls[0][0];
    expect(call.params.campaign).toBe("camp-1");
  });

  it("#36 /report/group 分页：limit+1 截断 + has_more，非法 limit/offset → 400", async () => {
    const row = (i: number) => ({ blob2: `offer-${i}`, clicks: String(100 - i), uniques: "1", cost: "0" });
    // AE 返回 limit+1 = 3 行 → has_more=true，rows 截到 2
    const mockQuery = vi.fn().mockResolvedValue({ data: [row(1), row(2), row(3)] });
    const env = { ANALYTICS_SQL: { query: mockQuery } };
    const r = await adminRequest(
      "/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&limit=2&offset=100",
      {},
      env,
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.rows).toHaveLength(2);
    expect(body.has_more).toBe(true);
    expect(body.limit).toBe(2);
    expect(body.offset).toBe(100);
    const sent = mockQuery.mock.calls[0][0].query as string;
    expect(sent).toContain("LIMIT 3");
    expect(sent).toContain("OFFSET 100");

    // 恰好不足一页 → has_more=false
    const q2 = vi.fn().mockResolvedValue({ data: [row(1)] });
    const r2 = await adminRequest(
      "/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&limit=2",
      {},
      {
        ANALYTICS_SQL: { query: q2 },
      },
    );
    const b2: any = await r2.json();
    expect(b2.has_more).toBe(false);
    expect(b2.rows).toHaveLength(1);

    // 非法分页参数
    const bad = { ANALYTICS_SQL: { query: vi.fn() } };
    expect(
      (await adminRequest("/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&limit=0", {}, bad)).status,
    ).toBe(400);
    expect(
      (await adminRequest("/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&limit=2001", {}, bad)).status,
    ).toBe(400);
    expect(
      (await adminRequest("/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&offset=-1", {}, bad)).status,
    ).toBe(400);
    expect(
      (await adminRequest("/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&offset=abc", {}, bad)).status,
    ).toBe(400);
  });

  it("returns entity labels from the matching table for each grouped dimension", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ index1: "campaign-1", blob2: "offer-1", clicks: "5", uniques: "1", cost: "0" }],
    });
    const tables: Record<string, string> = { campaigns: "Campaign One", offers: "Offer One" };
    const db = {
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => {
            const table = Object.keys(tables).find((name) => sql.includes(`FROM ${name}`));
            return {
              results: table ? [{ id: `${table === "campaigns" ? "campaign" : "offer"}-1`, name: tables[table] }] : [],
            };
          },
        }),
      }),
    };
    const r = await adminRequest(
      "/api/report/group?dims=campaignId,offerId&since_iso=2026-11-01T00:00:00Z",
      {},
      { ANALYTICS_SQL: { query: mockQuery }, DB: db },
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.labels.campaignId["campaign-1"]).toBe("Campaign One");
    expect(body.labels.offerId["offer-1"]).toBe("Offer One");
  });

  it("campaign 报表走 KV 缓存：同 since 第二次不查 AE，TTL=120", async () => {
    const mockQuery = vi.fn().mockResolvedValue({ data: [{ offerId: "offer-1", clicks: "5" }] });
    let store: unknown = null;
    const kv = {
      get: vi.fn(async () => store),
      put: vi.fn(async (_key: string, value: string) => {
        store = JSON.parse(value);
      }),
    };
    const env = { ANALYTICS_SQL: { query: mockQuery }, ...withEdgeCache(kv) };
    const url = "/api/report?campaign=camp-1&since_iso=2026-11-01T00:00:00Z";

    const first = await adminRequest(url, {}, env);
    const second = await adminRequest(url, {}, env);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // 上线核验信号（#665 M1 终审）：Cache API 是否真命中必须能从响应观测。
    expect(first.headers.get("server-timing")).toContain("rc;desc=miss");
    expect(second.headers.get("server-timing")).toContain("rc;desc=hit");
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/^stats:v6:campaign:[a-f0-9]{64}$/), expect.any(String), {
      expirationTtl: 120,
    });
  });

  it("/over 未知 dim → 400", async () => {
    const r = await adminRequest("/api/report/over?dim=nope", {}, ENV);
    expect(r.status).toBe(400);
    // 错误响应不缓存（/api/* 兜底 no-store）
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("/over 非法 bucket → 400（白名单）", async () => {
    const r = await adminRequest("/api/report/over?bucket=minute", {}, ENV);
    expect(r.status).toBe(400);
    const body: { error: string } = await r.json();
    expect(body.error).toContain("bucket");
  });

  it("/over bucket=day → 全局时间序列，缓存键含 bucket", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [
        { bucket: "2026-11-01 00:00:00", clicks: "7", uniques: "3" },
        { bucket: "2026-11-02 00:00:00", clicks: "9", uniques: "4" },
      ],
    });
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) };
    const env = { ANALYTICS_SQL: { query: mockQuery }, ...withEdgeCache(kv) };
    const r = await adminRequest("/api/report/over?bucket=day", {}, env);
    expect(r.status).toBe(200);
    const body: { bucket: string; rows: Array<{ bucket?: string; clicks: number }> } = await r.json();
    expect(body.bucket).toBe("day");
    expect(body.rows.map((x) => x.clicks)).toEqual([7, 9]);
    expect(body.rows[0].bucket).toBe("2026-11-01 00:00:00");
    expect(mockQuery.mock.calls[0][0].query).toContain("INTERVAL '1' DAY");
    // Encoded keys still separate buckets; changing only the bucket must cause a different write.
    await adminRequest("/api/report/over?bucket=hour", {}, env);
    expect(kv.put.mock.calls[0][0]).not.toBe(kv.put.mock.calls[1][0]);
    expect(mockQuery.mock.calls[1][0].query).toContain("INTERVAL '1' HOUR");
  });

  it("/over 合法 dim → 200（miss 实时查并回填缓存）", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ offerId: "offer-1", clicks: "5", uniques: "2" }],
    });
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) };
    const env = { ANALYTICS_SQL: { query: mockQuery }, ...withEdgeCache(kv) };
    const r = await adminRequest("/api/report/over?dim=offerId", {}, env);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(mockQuery).toHaveBeenCalled();
    expect(kv.put).toHaveBeenCalled(); // miss → 回填 ae-stats-cache
  });

  it("/over 缓存命中 → 不查 AE，走陈旧缓存", async () => {
    const mockQuery = vi.fn();
    const cachedRows = [{ offerId: "offer-1", clicks: 5, uniques: 2 }];
    const kv = { get: vi.fn().mockResolvedValue(cachedRows), put: vi.fn() };
    const env = { ANALYTICS_SQL: { query: mockQuery }, ...withEdgeCache(kv) };
    const r = await adminRequest("/api/report/over?dim=offerId", {}, env);
    expect(r.status).toBe(200);
    expect(mockQuery).not.toHaveBeenCalled(); // 命中即回，不查 AE
    const body: { rows: Array<{ offerId: string }> } = await r.json();
    expect(body.rows[0].offerId).toBe("offer-1");
  });

  it("后端查询抛错 → 502", async () => {
    const env = { ANALYTICS_SQL: { query: vi.fn().mockRejectedValue(new Error("ae down")) }, ...withEdgeCache({}) };
    const r = await adminRequest("/api/report?campaign=camp-1", {}, env);
    expect(r.status).toBe(502);
  });

  it("/over metrics=1 → AE 点击 + D1 approved 转化合并，缓存键带 :m1", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ offerId: "offer-1", clicks: "100", uniques: "40", cost: "5" }],
    });
    const all = vi.fn().mockResolvedValue({
      results: [{ dim_value: "offer-1", conversions: 3, revenue: 30, payout: 9 }],
    });
    const db = { prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ all }) }) };
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) };
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db, ...withEdgeCache(kv) };
    const r = await adminRequest("/api/report/over?dim=offerId&metrics=1", {}, env);
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.metrics).toBe(true);
    expect(body.rows[0]).toMatchObject({
      offerId: "offer-1",
      clicks: 100,
      cost: 5,
      conversions: 3,
      revenue: 30,
      payout: 9,
      profit: 25,
      cr: 0.03,
      epc: 0.3,
      roi: 5,
    });
    await adminRequest("/api/report/over?dim=offerId&metrics=0", {}, env);
    expect(kv.put.mock.calls[0][0]).not.toBe(kv.put.mock.calls[1][0]);
  });

  it("/over bucket metrics=1 → 时间桶合并 D1 转化", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ bucket: "2026-11-01 00:00:00", clicks: "10", uniques: "4", cost: "0" }],
    });
    const all = vi.fn().mockResolvedValue({
      results: [{ bucket: "2026-11-01 00:00:00", conversions: 2, revenue: 12, payout: 4 }],
    });
    const db = { prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ all }) }) };
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db };
    const r = await adminRequest("/api/report/over?bucket=hour&metrics=1", {}, env);
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.metrics).toBe(true);
    expect(body.rows[0]).toMatchObject({ bucket: "2026-11-01 00:00:00", conversions: 2, revenue: 12, profit: 12 });
  });

  it("/over metrics=1 但维度无 D1 归因列（country）→ 不查 D1，指标为 0", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [{ country: "US", clicks: "3", uniques: "1", cost: "0" }],
    });
    const db = { prepare: vi.fn() };
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db };
    const r = await adminRequest("/api/report/over?dim=country&metrics=1", {}, env);
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.rows[0]).toMatchObject({ country: "US", conversions: 0, revenue: 0, roi: 0 });
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("/over campaign_id 过滤透传到 AE 查询", async () => {
    const mockQuery = vi.fn().mockResolvedValue({ data: [] });
    const env = { ANALYTICS_SQL: { query: mockQuery } };
    const r = await adminRequest("/api/report/over?dim=offerId&campaign_id=camp-1", {}, env);
    expect(r.status).toBe(200);
    expect(mockQuery.mock.calls[0][0].params.campaign).toBe("camp-1");
  });

  it("/over 带 until_iso → 只查 AE 的固定窗口（对账口径）", async () => {
    const mockQuery = vi.fn().mockResolvedValue({ data: [{ country: "US", clicks: "3", uniques: "1" }] });
    const env = { ANALYTICS_SQL: { query: mockQuery } };
    const r = await adminRequest(
      "/api/report/over?dim=country&since_iso=2026-11-03T00:00:00Z&until_iso=2026-11-04T00:00:00Z",
      {},
      env,
    );
    expect(r.status).toBe(200);
    expect(mockQuery.mock.calls[0][0].params).toEqual({ from: "2026-11-03T00:00:00Z", until: "2026-11-04T00:00:00Z" });
    const body: any = await r.json();
    expect(body).toMatchObject({ ok: true, dim: "country", until: "2026-11-04T00:00:00Z" });
  });
});

describe("E03 #618 未知查询 502 安全映射", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  function queryErrorLog() {
    const record = warn.mock.calls
      .map((call: unknown[]) => call[0] as Record<string, unknown>)
      .find((entry: Record<string, unknown>) => entry.event === "query_error");
    expect(record).toBeDefined();
    return record as Record<string, unknown>;
  }

  async function expectSafe502(r: Response, marker: string, requestId: string, route: string) {
    expect(r.status).toBe(502);
    const text = await r.text();
    expect(text).not.toContain(marker);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: false,
      code: "query_failed",
      error: "query failed",
      request_id: requestId,
    });
    const record = queryErrorLog();
    expect(record).toMatchObject({ event: "query_error", code: "query_failed", requestId, method: "GET", route });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(marker);
  }

  it("/api/report campaign 分支（catch 126）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_REPORT_CAMPAIGN"));
    const r = await adminRequest(
      "/api/report?campaign=camp-1&since_iso=2026-11-01T00:00:00Z",
      { headers: { "cf-ray": "1a2b3c4d5e6f7a8b-HKG" } },
      { ANALYTICS_SQL: { query }, ...withEdgeCache({}) },
    );
    await expectSafe502(r, "MARKER_E03_REPORT_CAMPAIGN", "1a2b3c4d5e6f7a8b-HKG", "/api/report");
  });

  it("/api/report/over bucket 分支（catch 200）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_OVER_BUCKET"));
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const r = await adminRequest(
      "/api/report/over?bucket=day",
      { headers: { "cf-ray": "2b3c4d5e6f7a8b9c-SIN" } },
      { ANALYTICS_SQL: { query }, ...withEdgeCache(kv) },
    );
    await expectSafe502(r, "MARKER_E03_OVER_BUCKET", "2b3c4d5e6f7a8b9c-SIN", "/api/report/over");
  });

  it("/api/report/over until 分支（catch 268）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_OVER_UNTIL"));
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const r = await adminRequest(
      "/api/report/over?dim=offerId&since_iso=2026-11-01T00:00:00Z&until_iso=2026-11-02T00:00:00Z",
      { headers: { "cf-ray": "3c4d5e6f7a8b9c0d-FRA" } },
      { ANALYTICS_SQL: { query }, ...withEdgeCache(kv) },
    );
    await expectSafe502(r, "MARKER_E03_OVER_UNTIL", "3c4d5e6f7a8b9c0d-FRA", "/api/report/over");
  });

  it("/api/report/over 默认 dim 分支（catch 304）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_OVER_DIM"));
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const r = await adminRequest(
      "/api/report/over?dim=offerId",
      { headers: { "cf-ray": "4d5e6f7a8b9c0d1e-NRT" } },
      { ANALYTICS_SQL: { query }, ...withEdgeCache(kv) },
    );
    await expectSafe502(r, "MARKER_E03_OVER_DIM", "4d5e6f7a8b9c0d1e-NRT", "/api/report/over");
  });

  it("/api/report/group（catch 440）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_GROUP"));
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const r = await adminRequest(
      "/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z",
      { headers: { "cf-ray": "5e6f7a8b9c0d1e2f-LHR" } },
      { ANALYTICS_SQL: { query }, ...withEdgeCache(kv) },
    );
    await expectSafe502(r, "MARKER_E03_GROUP", "5e6f7a8b9c0d1e2f-LHR", "/api/report/group");
  });

  it("/api/report/networks 普通路径（catch 498）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_NETWORKS_AE"));
    const db = {
      prepare: () => ({
        bind: () => ({ all: vi.fn().mockRejectedValue(new Error("MARKER_E03_NETWORKS_D1")) }),
      }),
    };
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const r = await adminRequest(
      "/api/report/networks?since_iso=2026-11-01T00:00:00Z&until_iso=2026-11-02T00:00:00Z",
      { headers: { "cf-ray": "6f7a8b9c0d1e2f30-ORD" } },
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache(kv) },
    );
    await expectSafe502(r, "MARKER_E03_NETWORKS", "6f7a8b9c0d1e2f30-ORD", "/api/report/networks");
  });

  it("/api/report/range（catch 559）", async () => {
    const now = Date.now();
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_RANGE_AE"));
    const db = {
      prepare: () => ({
        bind: () => ({ all: vi.fn().mockRejectedValue(new Error("MARKER_E03_RANGE_D1")) }),
      }),
    };
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const r = await adminRequest(
      `/api/report/range?dim=offerId&since_iso=${new Date(now - 3_600_000).toISOString()}&until_iso=${new Date(now - 60_000).toISOString()}`,
      { headers: { "cf-ray": "7a8b9c0d1e2f3041-JFK" } },
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache(kv) },
    );
    await expectSafe502(r, "MARKER_E03_RANGE", "7a8b9c0d1e2f3041-JFK", "/api/report/range");
  });
});

describe("#662 R2 AE >90-day retention coverage disclosure", () => {
  it("marks truncated=true and retentionDays=90 when since_iso is >90 days ago, and truncated=false for recent windows", async () => {
    const now = Date.now();
    const oldSince = new Date(now - 120 * 86_400_000).toISOString();
    const recentSince = new Date(now - 7 * 86_400_000).toISOString();

    const makeEnv = () => ({
      ANALYTICS_SQL: { query: vi.fn().mockResolvedValue({ data: [] }) },
      ...withEdgeCache({}),
    });

    // 1. GET /api/report?campaign=...
    const oldCampEnv = makeEnv();
    const oldCampRes = await adminRequest(
      `/api/report?campaign=camp-1&since_iso=${encodeURIComponent(oldSince)}`,
      {},
      oldCampEnv,
    );
    expect(oldCampRes.status).toBe(200);
    const oldCampBody: any = await oldCampRes.json();
    expect(oldCampBody.coverage).toMatchObject({
      retentionDays: 90,
      truncated: true,
      requestedSince: oldSince,
    });
    expect(Date.parse(oldCampBody.coverage.effectiveSince)).toBeGreaterThan(Date.parse(oldSince));
    expect(oldCampEnv.ANALYTICS_SQL.query.mock.calls[0][0].params.since).toBe(oldCampBody.coverage.effectiveSince);

    const recentCampRes = await adminRequest(
      `/api/report?campaign=camp-1&since_iso=${encodeURIComponent(recentSince)}`,
      {},
      makeEnv(),
    );
    const recentCampBody: any = await recentCampRes.json();
    expect(recentCampBody.coverage).toEqual({
      retentionDays: 90,
      truncated: false,
      requestedSince: recentSince,
      effectiveSince: recentSince,
    });

    // 2. GET /api/report/over (dim mode, time-series mode, group-trend mode)
    const oldDimRes = await adminRequest(
      `/api/report/over?dim=offerId&since_iso=${encodeURIComponent(oldSince)}`,
      {},
      makeEnv(),
    );
    const oldDimBody: any = await oldDimRes.json();
    expect(oldDimBody.coverage.truncated).toBe(true);
    expect(oldDimBody.coverage.retentionDays).toBe(90);

    const recentTsRes = await adminRequest(
      `/api/report/over?bucket=day&since_iso=${encodeURIComponent(recentSince)}`,
      {},
      makeEnv(),
    );
    const recentTsBody: any = await recentTsRes.json();
    expect(recentTsBody.coverage.truncated).toBe(false);
    expect(recentTsBody.coverage.retentionDays).toBe(90);

    const oldGroupTrendRes = await adminRequest(
      `/api/report/over?bucket=day&dim=offerId&since_iso=${encodeURIComponent(oldSince)}`,
      {},
      makeEnv(),
    );
    const oldGroupTrendBody: any = await oldGroupTrendRes.json();
    expect(oldGroupTrendBody.coverage.truncated).toBe(true);
    expect(oldGroupTrendBody.coverage.retentionDays).toBe(90);

    // 3. GET /api/report/group
    const oldGroupRes = await adminRequest(
      `/api/report/group?dims=offerId&since_iso=${encodeURIComponent(oldSince)}`,
      {},
      makeEnv(),
    );
    const oldGroupBody: any = await oldGroupRes.json();
    expect(oldGroupBody.coverage.truncated).toBe(true);
    expect(oldGroupBody.coverage.retentionDays).toBe(90);

    const recentGroupRes = await adminRequest(
      `/api/report/group?dims=offerId&since_iso=${encodeURIComponent(recentSince)}`,
      {},
      makeEnv(),
    );
    const recentGroupBody: any = await recentGroupRes.json();
    expect(recentGroupBody.coverage.truncated).toBe(false);
    expect(recentGroupBody.coverage.retentionDays).toBe(90);
  });

  it("#662 R5/R6: supports ?time_basis=click|conversion, rejects invalid time_basis, and exposes currencies", async () => {
    const sqlQueries: string[] = [];
    const mockDb = {
      prepare: (sql: string) => ({
        bind: (..._args: unknown[]) => ({
          all: async () => {
            sqlQueries.push(sql);
            if (sql.includes("GROUP BY currency")) {
              return {
                results: [
                  { currency: "EUR", conversions: 1, sales: 1, leads: 0, rejected: 0, revenue: 10, payout: 5 },
                  { currency: "USD", conversions: 1, sales: 1, leads: 0, rejected: 0, revenue: 20, payout: 10 },
                ],
              };
            }
            return { results: [] };
          },
          first: async () => null,
        }),
      }),
    };
    const makeEnv = () => ({
      ...ENV,
      DB: mockDb,
      ANALYTICS_SQL: { query: vi.fn(async () => ({ data: [] })) },
    });

    const badRes = await adminRequest(
      "/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&time_basis=bad",
      {},
      makeEnv(),
    );
    expect(badRes.status).toBe(400);

    const groupRes = await adminRequest(
      "/api/report/group?dims=offerId&since_iso=2026-11-01T00:00:00Z&metrics=1&time_basis=click",
      {},
      makeEnv(),
    );
    expect(groupRes.status).toBe(200);
    const groupBody: any = await groupRes.json();
    expect(groupBody.timeBasis).toBe("click");
    expect(groupBody.currencies).toEqual(["EUR", "USD"]);
    expect(sqlQueries.some((q) => q.includes("COALESCE(click_datetime, created_at)"))).toBe(true);

    const overRes = await adminRequest(
      "/api/report/over?bucket=day&since_iso=2026-11-01T00:00:00Z&metrics=1&time_basis=click",
      {},
      makeEnv(),
    );
    expect(overRes.status).toBe(200);
    const overBody: any = await overRes.json();
    expect(overBody.timeBasis).toBe("click");
    expect(overBody.currencies).toEqual(["EUR", "USD"]);
  });

  it("persists, lists, and deletes saved report presets via /api/report/saved (#492)", async () => {
    const db = await createTestD1();
    try {
      const env = { DB: db as any } as any;
      const emptyRes = await adminRequest("/api/report/saved", {}, env);
      expect(emptyRes.status).toBe(200);
      expect(await emptyRes.json()).toEqual({ ok: true, reports: [] });

      const saveRes = await adminRequest(
        "/api/report/saved",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Daily US",
            dims: ["campaignId"],
            filters: { country: "US" },
            range: "24h",
            since: null,
            until: null,
            timeBasis: "conversion",
          }),
        },
        env,
      );
      expect(saveRes.status).toBe(201);
      const savedBody = (await saveRes.json()) as {
        ok: boolean;
        report: { id: string; name: string };
        reports: unknown[];
      };
      expect(savedBody.ok).toBe(true);
      expect(savedBody.report.name).toBe("Daily US");
      expect(savedBody.reports).toHaveLength(1);

      const delRes = await adminRequest(`/api/report/saved/${savedBody.report.id}`, { method: "DELETE" }, env);
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toEqual({ ok: true, reports: [] });
    } finally {
      await db.close();
    }
  });
});
