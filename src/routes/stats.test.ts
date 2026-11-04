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
  it("合并 AE 点击与 D1 转化，计算 conversionRate", async () => {
    const db = mockDb({ total: 6, conversions: 5, rejected: 1, revenue: 12.5, payout: 3 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "100", uniques: "50" }] });
    const env = { ANALYTICS_SQL: { query }, DB: db };

    const r = await app.request("/api/stats/summary?since_iso=2026-11-01T00:00:00Z", {}, env);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({
      ok: true,
      since: "2026-11-01T00:00:00Z",
      clicks: 100,
      uniques: 50,
      conversions: 5,
      rejected: 1,
      revenue: 12.5,
      payout: 3,
      conversionRate: 0.05,
    });

    // AE 查询带时间下界；D1 绑定同一 since
    expect(query.mock.calls[0][0].params.since).toBe("2026-11-01T00:00:00Z");
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00Z");
  });

  it("无点击时 conversionRate=0（不除零）", async () => {
    const db = mockDb({ conversions: 0, rejected: 0, revenue: 0, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [] });
    const env = { ANALYTICS_SQL: { query }, DB: db };
    const r = await app.request("/api/stats/summary", {}, env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { clicks: number; conversionRate: number; since: string };
    expect(body.clicks).toBe(0);
    expect(body.conversionRate).toBe(0);
    // 缺省 since_iso → 近 24h（ISO 字符串）
    expect(body.since).toMatch(/^\d{4}-\d{2}-\d{2}T/);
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
});
