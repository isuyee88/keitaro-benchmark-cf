// stats.test.ts —— G7 汇总读端点：AE 点击 + D1 转化/收入合并口径。
import { describe, it, expect, vi } from "vitest";

import { app } from "../app";

function mockDb(row: unknown) {
  const first = vi.fn().mockResolvedValue(row);
  const bind = vi.fn().mockReturnValue({ first });
  const prepare = vi.fn().mockReturnValue({ bind });
  return { prepare, bind, first };
}

describe("GET /api/stats/summary", () => {
  it("合并 AE 点击与 D1 转化，计算 conversionRate 与 cost/profit/roi", async () => {
    const db = mockDb({ total: 6, conversions: 5, rejected: 1, revenue: 12.5, payout: 3 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "100", uniques: "50", cost: "5" }] });
    const env = { ANALYTICS_SQL: { query }, DB: db };

    const r = await app.request("/api/stats/summary?since_iso=2026-11-01T00:00:00Z", {}, env);
    expect(r.status).toBe(200);
    // PERF1：汇总卡浏览器 15s / 边缘 30s（比报表更短）
    expect(r.headers.get("cache-control")).toBe("public, max-age=15, s-maxage=30, stale-while-revalidate=15");
    const body = await r.json();
    expect(body).toMatchObject({
      ok: true,
      since: "2026-11-01T00:00:00Z",
      clicks: 100,
      uniques: 50,
      conversions: 5,
      rejected: 1,
      cost: 5,
      revenue: 12.5,
      payout: 3,
      profit: 7.5,
      roi: 1.5,
      conversionRate: 0.05,
    });

    // AE 查询带时间下界；D1 绑定同一 since
    expect(query.mock.calls[0][0].params.since).toBe("2026-11-01T00:00:00Z");
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00Z");
  });

  it("无点击时 conversionRate=0、roi=0（不除零）", async () => {
    const db = mockDb({ conversions: 0, rejected: 0, revenue: 0, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [] });
    const env = { ANALYTICS_SQL: { query }, DB: db };
    const r = await app.request("/api/stats/summary", {}, env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as {
      clicks: number;
      conversionRate: number;
      roi: number;
      profit: number;
      since: string;
    };
    expect(body.clicks).toBe(0);
    expect(body.conversionRate).toBe(0);
    expect(body.roi).toBe(0);
    expect(body.profit).toBe(0);
    // 缺省 since_iso → 近 24h（ISO 字符串）
    expect(body.since).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("since_iso 非法 → 400", async () => {
    const r = await app.request("/api/stats/summary?since_iso=not-a-date", {}, {});
    expect(r.status).toBe(400);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("D1 查询失败 → 502", async () => {
    const first = vi.fn().mockRejectedValue(new Error("d1 down"));
    const db = { prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ first }) }) };
    const query = vi.fn().mockResolvedValue({ data: [] });
    const r = await app.request("/api/stats/summary", {}, { ANALYTICS_SQL: { query }, DB: db });
    expect(r.status).toBe(502);
  });

  it("AE 查询失败 → 502", async () => {
    const db = mockDb({});
    const query = vi.fn().mockRejectedValue(new Error("ae down"));
    const r = await app.request("/api/stats/summary", {}, { ANALYTICS_SQL: { query }, DB: db });
    expect(r.status).toBe(502);
  });

  it("bounds Dashboard summary in both AE and D1 for a custom interval", async () => {
    const since = "2026-11-09T01:30:00.000Z";
    const until = "2026-11-09T04:45:00.000Z";
    const db = mockDb({ conversions: 1, rejected: 0, revenue: 2, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "10", uniques: "4", cost: "1" }] });
    const r = await app.request(
      `/api/stats/summary?since_iso=${encodeURIComponent(since)}&until_iso=${encodeURIComponent(until)}`,
      {},
      { ANALYTICS_SQL: { query }, DB: db },
    );
    expect(r.status).toBe(200);
    expect(query.mock.calls[0][0].params).toEqual({ since, until });
    expect(db.bind).toHaveBeenCalledWith(since, until);
    expect(await r.json()).toMatchObject({ since, until });
  });

  it("rejects an end time that is not after the start", async () => {
    const r = await app.request(
      "/api/stats/summary?since_iso=2026-11-09T04%3A45%3A00.000Z&until_iso=2026-11-09T01%3A30%3A00.000Z",
      {},
      {},
    );
    expect(r.status).toBe(400);
  });

  it("KV 命中 → 不查 AE/D1，不重复回填", async () => {
    const cached = { ok: true, since: "2026-11-01T00:00:00Z", clicks: 9, conversionRate: 0.1 };
    const kv = { get: vi.fn().mockResolvedValue(cached), put: vi.fn() };
    const query = vi.fn();
    const r = await app.request(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00Z",
      {},
      { ANALYTICS_SQL: { query }, DB: mockDb({}), AE_STATS_CACHE: kv },
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(cached);
    expect(query).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("KV miss → 回填 stats:summary:<since>，TTL=60", async () => {
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const db = mockDb({ conversions: 1, rejected: 0, revenue: 2, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "10", uniques: "4" }] });
    const r = await app.request(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00Z",
      {},
      { ANALYTICS_SQL: { query }, DB: db, AE_STATS_CACHE: kv },
    );
    expect(r.status).toBe(200);
    expect(kv.put).toHaveBeenCalledWith("stats:summary:2026-11-01T00:00:00Z", expect.any(String), {
      expirationTtl: 60,
    });
  });
});
