// stats.test.ts —— G7 汇总读端点：AE 点击 + D1 转化/收入合并口径。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRequest } from "../lib/testing/admin-request";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

function mockDb(row: unknown, rows: unknown[] = []) {
  const first = vi.fn().mockResolvedValue(row);
  const all = vi.fn().mockResolvedValue({ results: rows });
  const bind = vi.fn().mockReturnValue({ first, all });
  const prepare = vi.fn().mockReturnValue({ bind });
  return { prepare, bind, first, all };
}

describe("GET /api/stats/summary", () => {
  it("normalizes equivalent timezone bounds for AE and D1", async () => {
    const db = mockDb({});
    const query = vi.fn().mockResolvedValue({ data: [] });
    const params = new URLSearchParams({
      since_iso: "2026-11-01T08:00:00+08:00",
      until_iso: "2026-11-02T08:00:00+08:00",
    });
    const r = await adminRequest(`/api/stats/summary?${params}`, {}, { ANALYTICS_SQL: { query }, DB: db });
    expect(r.status).toBe(200);
    expect(query.mock.calls[0][0].params).toEqual({
      since: "2026-11-01T00:00:00.000Z",
      until: "2026-11-02T00:00:00.000Z",
    });
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z");
  });

  it("supports campaign-only summaries with bound parameters", async () => {
    const db = mockDb({});
    const query = vi.fn().mockResolvedValue({ data: [] });
    const campaign = "legacy'campaign";
    const params = new URLSearchParams({ since_iso: "2026-11-01T00:00:00Z", campaign_id: campaign });
    const r = await adminRequest(`/api/stats/summary?${params}`, {}, { ANALYTICS_SQL: { query }, DB: db });
    expect(r.status).toBe(200);
    expect(query.mock.calls[0][0].query).not.toContain(campaign);
    expect(db.prepare.mock.calls[0][0]).not.toContain(campaign);
    expect(query.mock.calls[0][0].params).toEqual({ since: "2026-11-01T00:00:00.000Z", campaign });
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00.000Z", campaign);
  });

  it.each([false, true])("bounds both stores and filters campaign (runtime settings: %s)", async (withSettings) => {
    const db = mockDb({ conversions: 1 });
    const query = vi.fn().mockResolvedValue({ data: [] });
    const r = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00.000Z&until_iso=2026-11-02T00:00:00.000Z&campaign_id=42",
      {},
      {
        ANALYTICS_SQL: { query },
        DB: db,
        ...(withSettings ? { DOMAIN_CONFIG_CACHE: { get: vi.fn().mockResolvedValue(null) } } : {}),
      },
    );
    expect(r.status).toBe(200);
    expect(query.mock.calls[0][0].query).toContain("timestamp < $until");
    expect(query.mock.calls[0][0].query).toContain("index1 = $campaign");
    expect(query.mock.calls[0][0].params).toMatchObject({
      since: "2026-11-01T00:00:00.000Z",
      until: "2026-11-02T00:00:00.000Z",
      campaign: "42",
    });
    expect(db.prepare.mock.calls[0][0]).toContain("created_at < ?");
    expect(db.prepare.mock.calls[0][0]).toContain("campaign_id = ?");
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z", "42");
  });

  it.each([
    "until_iso=not-a-date",
    "until_iso=2026-11-01T00:00:00Z",
    "until_iso=2026-10-31T00:00:00Z",
    "until_iso=",
    "until_iso=2026-11-02",
    "until_iso=2026-02-30T00:00:00Z",
    `campaign_id=${"a".repeat(129)}`,
    "campaign_id=",
    "campaign_id=%20",
  ])("rejects invalid upper bounds and campaign IDs: %s", async (extra) => {
    const r = await adminRequest(`/api/stats/summary?since_iso=2026-11-01T00:00:00Z&${extra}`, {}, {});
    expect(r.status).toBe(400);
  });

  it.each(["", "2026-02-30T00:00:00Z", "2026-11-01", "November 1, 2026"])(
    "rejects invalid since ISO: %s",
    async (since) => {
      const r = await adminRequest(`/api/stats/summary?since_iso=${encodeURIComponent(since)}`, {}, {});
      expect(r.status).toBe(400);
    },
  );

  it("isolates cached summaries by time upper bound and campaign", async () => {
    const values = new Map<string, unknown>();
    const kv = {
      get: vi.fn(async (key: string) => values.get(key) ?? null),
      put: vi.fn(async (key: string, value: string) => {
        values.set(key, JSON.parse(value));
      }),
    };
    const query = vi.fn().mockResolvedValue({ data: [] });
    const db = mockDb({});
    const base = "/api/stats/summary?since_iso=2026-11-01T00:00:00Z";
    const variants = [
      "",
      "&until_iso=2026-11-02T00:00:00Z",
      "&campaign_id=1",
      "&campaign_id=2",
      "&campaign_id=1&until_iso=2026-11-02T00:00:00Z",
    ];
    for (const variant of variants) {
      expect(
        (await adminRequest(base + variant, {}, { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache(kv) })).status,
      ).toBe(200);
    }
    expect(query).toHaveBeenCalledTimes(variants.length);
    expect(values.size).toBe(variants.length);
    await adminRequest(base + variants[4], {}, { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache(kv) });
    expect(query).toHaveBeenCalledTimes(variants.length);
  });

  it("合并 AE 点击与 D1 转化，计算 conversionRate 与 cost/profit/roi", async () => {
    const db = mockDb({ total: 6, conversions: 5, rejected: 1, revenue: 12.5, payout: 3 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "100", uniques: "50", cost: "5" }] });
    const env = { ANALYTICS_SQL: { query }, DB: db };

    const r = await adminRequest("/api/stats/summary?since_iso=2026-11-01T00:00:00Z", {}, env);
    expect(r.status).toBe(200);
    // #230：财务汇总 HTTP 不缓存，内部 KV TTL 保留。
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = await r.json();
    expect(body).toMatchObject({
      ok: true,
      since: "2026-11-01T00:00:00.000Z",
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
    expect(query.mock.calls[0][0].params.since).toBe("2026-11-01T00:00:00.000Z");
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00.000Z");
  });

  it("无点击时 conversionRate=0、roi=0（不除零）", async () => {
    const db = mockDb({ conversions: 0, rejected: 0, revenue: 0, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [] });
    const env = { ANALYTICS_SQL: { query }, DB: db };
    const r = await adminRequest("/api/stats/summary", {}, env);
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
    const r = await adminRequest("/api/stats/summary?since_iso=not-a-date", {}, {});
    expect(r.status).toBe(400);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("D1 查询失败 → 502", async () => {
    const first = vi.fn().mockRejectedValue(new Error("d1 down"));
    const db = { prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ first }) }) };
    const query = vi.fn().mockResolvedValue({ data: [] });
    const r = await adminRequest("/api/stats/summary", {}, { ANALYTICS_SQL: { query }, DB: db });
    expect(r.status).toBe(502);
  });

  it("AE 查询失败 → 502", async () => {
    const db = mockDb({});
    const query = vi.fn().mockRejectedValue(new Error("ae down"));
    const r = await adminRequest("/api/stats/summary", {}, { ANALYTICS_SQL: { query }, DB: db });
    expect(r.status).toBe(502);
  });

  it("bounds Dashboard summary in both AE and D1 for a custom interval", async () => {
    const since = "2026-11-09T01:30:00.000Z";
    const until = "2026-11-09T04:45:00.000Z";
    const db = mockDb({ conversions: 1, rejected: 0, revenue: 2, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "10", uniques: "4", cost: "1" }] });
    const r = await adminRequest(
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
    const r = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-09T04%3A45%3A00.000Z&until_iso=2026-11-09T01%3A30%3A00.000Z",
      {},
      {},
    );
    expect(r.status).toBe(400);
  });

  it("#346 多币种窗口透出 currencies 与逐币种 breakdown（不做静默换汇）", async () => {
    const breakdown = [
      { currency: "EUR", conversions: 1, sales: 1, leads: 0, rejected: 0, rebills: 0, revenue: 5, payout: 0 },
      { currency: "USD", conversions: 1, sales: 1, leads: 0, rejected: 0, rebills: 0, revenue: 2.5, payout: 0 },
    ];
    const db = mockDb({ conversions: 2, rejected: 0, revenue: 7.5, payout: 0 }, breakdown);
    const query = vi.fn().mockResolvedValue({ data: [] });
    const r = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00Z&until_iso=2026-11-02T00:00:00Z",
      {},
      { ANALYTICS_SQL: { query }, DB: db },
    );
    expect(r.status).toBe(200);
    const body = (await r.json()) as { currencies?: string[]; currencyBreakdown?: unknown[] };
    expect(body.currencies).toEqual(["EUR", "USD"]);
    expect(body.currencyBreakdown).toEqual(breakdown);
    // 币种查询与汇总共用同一组绑定（同窗口/同 campaign）。
    expect(db.bind).toHaveBeenCalledWith("2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z");
  });

  it("KV 命中 → 不查 AE/D1，不重复回填", async () => {
    const cached = { ok: true, since: "2026-11-01T00:00:00Z", clicks: 9, conversionRate: 0.1 };
    const kv = { get: vi.fn().mockResolvedValue(cached), put: vi.fn() };
    const query = vi.fn();
    const r = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00Z",
      {},
      { ANALYTICS_SQL: { query }, DB: mockDb({}), ...withEdgeCache(kv) },
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(cached);
    expect(query).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("KV miss → 回填完整筛选条件的缓存键，TTL=60", async () => {
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn() };
    const db = mockDb({ conversions: 1, rejected: 0, revenue: 2, payout: 0 });
    const query = vi.fn().mockResolvedValue({ data: [{ clicks: "10", uniques: "4" }] });
    const r = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00Z",
      {},
      { ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache(kv) },
    );
    expect(r.status).toBe(200);
    expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/^stats:v7:summary:[a-f0-9]{64}$/), expect.any(String), {
      expirationTtl: 60,
    });
  });
});

it("isolates summaries across environments and bounds multibyte campaign cache keys", async () => {
  const values = new Map<string, unknown>();
  const kv = {
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      values.set(key, JSON.parse(value));
    }),
  };
  const query = vi.fn().mockResolvedValue({ data: [] });
  const db = mockDb({});
  const url = "/api/stats/summary?since_iso=2026-11-01T00:00:00Z&campaign_id=" + encodeURIComponent("界".repeat(128));
  for (const environment of ["production", "staging", "production"]) {
    expect(
      (
        await adminRequest(
          url,
          {},
          { ENVIRONMENT: environment, ANALYTICS_SQL: { query }, DB: db, ...withEdgeCache(kv) },
        )
      ).status,
    ).toBe(200);
  }
  expect(query).toHaveBeenCalledTimes(2);
  expect(values.size).toBe(2);
  for (const key of values.keys()) expect(new TextEncoder().encode(key).byteLength).toBeLessThan(512);
});

describe("E03 #618 未知查询 502 安全映射", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("/api/stats/summary（catch 149）", async () => {
    const db = mockDb({});
    const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_STATS"));
    const r = await adminRequest(
      "/api/stats/summary?since_iso=2026-11-01T00:00:00Z&until_iso=2026-11-02T00:00:00Z",
      { headers: { "cf-ray": "8b9c0d1e2f304152-DXB" } },
      { ANALYTICS_SQL: { query }, DB: db },
    );
    expect(r.status).toBe(502);
    const text = await r.text();
    expect(text).not.toContain("MARKER_E03_STATS");
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: false,
      code: "query_failed",
      error: "query failed",
      request_id: "8b9c0d1e2f304152-DXB",
    });
    const record = warn.mock.calls
      .map((call: unknown[]) => call[0] as Record<string, unknown>)
      .find((entry: Record<string, unknown>) => entry.event === "query_error");
    expect(record).toBeDefined();
    expect(record).toMatchObject({
      event: "query_error",
      code: "query_failed",
      requestId: "8b9c0d1e2f304152-DXB",
      method: "GET",
      route: "/api/stats/summary",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("MARKER_E03_STATS");
  });
});
