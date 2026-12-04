// report-range.test.ts —— M5 分层范围报表路由（D1 历史 / AE 今天 / 合并）。
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { startOfReportDay } from "../lib/time";

function ae(data: unknown[]) {
  return { query: vi.fn().mockResolvedValue({ data }) };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-04T06:00:00.000Z"));
});
afterAll(() => vi.useRealTimers());

describe("GET /api/report/range", () => {
  it("dim 缺失/非法、since/until 非法、until<=since → 400", async () => {
    const env = { ANALYTICS_SQL: ae([]) } as any;
    expect((await adminRequest("/api/report/range", {}, env)).status).toBe(400);
    expect((await adminRequest("/api/report/range?dim=nope", {}, env)).status).toBe(400);
    expect((await adminRequest("/api/report/range?dim=country&since_iso=bad", {}, env)).status).toBe(400);
    expect(
      (await adminRequest("/api/report/range?dim=country&since_iso=2026-11-04T00:00:00Z&until_iso=bad", {}, env))
        .status,
    ).toBe(400);
    expect(
      (
        await adminRequest(
          "/api/report/range?dim=country&since_iso=2026-11-04T02:00:00Z&until_iso=2026-11-04T01:00:00Z",
          {},
          env,
        )
      ).status,
    ).toBe(400);
  });

  it("今天 → AE 实时段（200，source=ae，_no-store 不成立，公开短缓存）", async () => {
    const q = ae([{ country: "US", clicks: "9", uniques: "4" }]);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const r = await adminRequest(`/api/report/range?dim=country&since_iso=${encodeURIComponent(since)}`, {}, {
      ANALYTICS_SQL: q,
    } as any);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body: any = await r.json();
    expect(body).toMatchObject({ ok: true, dim: "country", source: "ae" });
    expect(body.rows).toEqual([{ value: "US", clicks: 9, uniques: 4 }]);
    expect(q.query).toHaveBeenCalled();
  });

  it("历史 → D1（200，source=d1，coverage 带缺口）", async () => {
    const db = await createTestD1();
    const now = Date.now();
    const dayStart = Date.parse(startOfReportDay(now));
    const from = new Date(dayStart - 3 * 3600_000).toISOString();
    const to = new Date(dayStart - 3600_000).toISOString();
    await db
      .prepare(
        `INSERT INTO click_stats_hourly
         (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at)
         VALUES (?, 'camp-1', 'offer-1', '', '', '', '', 'JP', 'mobile', 'ios', 'safari', 6, 2, ?)`,
      )
      .bind(from, from)
      .run();
    await db
      .prepare("INSERT INTO rollup_runs (hour_utc, rows, ok, updated_at) VALUES (?, 1, 1, ?)")
      .bind(from, from)
      .run();

    const r = await adminRequest(
      `/api/report/range?dim=country&since_iso=${encodeURIComponent(from)}&until_iso=${encodeURIComponent(to)}`,
      {},
      { DB: db, ANALYTICS_SQL: ae([]) } as any,
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body).toMatchObject({ ok: true, source: "d1" });
    expect(body.rows).toEqual([{ value: "JP", clicks: 6, uniques: 2 }]);
    expect(body.coverage).toEqual({ hours: 2, rolled: 1, complete: false });
  });

  it("跨天 → source=d1+ae（D1 段 + AE 段合并）", async () => {
    const db = await createTestD1();
    const now = Date.now();
    const dayStart = Date.parse(startOfReportDay(now));
    const from = new Date(dayStart - 2 * 3600_000).toISOString();
    const to = new Date(dayStart + 3600_000).toISOString();
    await db
      .prepare(
        `INSERT INTO click_stats_hourly
         (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at)
         VALUES (?, 'camp-1', 'offer-1', '', '', '', '', 'US', 'desktop', 'windows', 'chrome', 2, 1, ?)`,
      )
      .bind(from, from)
      .run();
    const q = ae([{ country: "US", clicks: "3", uniques: "1" }]);
    const r = await adminRequest(
      `/api/report/range?dim=country&since_iso=${encodeURIComponent(from)}&until_iso=${encodeURIComponent(to)}`,
      {},
      { DB: db, ANALYTICS_SQL: q } as any,
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.source).toBe("d1+ae");
    expect(body.rows).toEqual([{ value: "US", clicks: 5, uniques: 2 }]);
    // 跨天：AE 参数起点必须是今天起点
    expect(q.query.mock.calls[0][0].params.from).toBe(new Date(dayStart).toISOString());
  });

  it("默认 limit=200（Top200 上限）→ AE SQL 用 LIMIT 201 探测 hasMore（#662 R3）", async () => {
    const q = ae([{ country: "US", clicks: "9", uniques: "4" }]);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const r = await adminRequest(`/api/report/range?dim=country&since_iso=${encodeURIComponent(since)}`, {}, {
      ANALYTICS_SQL: q,
    } as any);
    expect(r.status).toBe(200);
    expect(q.query.mock.calls[0][0].query).toMatch(/LIMIT\s+201/);
  });

  it("sub_id 维度窗口早于 AE 90 天保留 → 返回 retention 截断披露（#662 R2）", async () => {
    const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const q = {
      query: vi.fn((req: any) => {
        expect(req.params.from).toBe(cutoff);
        return Promise.resolve({ data: [{ subId1: "zone-7", clicks: 3, uniques: 1 }] });
      }),
    };
    const r = await adminRequest(
      `/api/report/range?dim=subId1&since_iso=2026-06-01T00:00:00.000Z&until_iso=2026-11-02T00:00:00.000Z`,
      {},
      { ANALYTICS_SQL: q } as any,
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.retention).toEqual({ truncated: true, retentionDays: 90 });
    expect(body.coverage).toEqual({ hours: 0, rolled: 0, complete: false });
  });
});
