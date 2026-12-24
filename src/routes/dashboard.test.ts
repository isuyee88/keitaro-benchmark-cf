import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { adminRequest } from "../lib/testing/admin-request";
import { edgeCacheDouble, resetEdgeCache } from "../lib/testing/edge-cache-double";

vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

function mockDb(options: { campaignRows?: Array<{ id: string; name: string }> } = {}) {
  const campaignRows = options.campaignRows ?? [{ id: "22", name: "Campaign A" }];
  const prepare = vi.fn((sql: string) => {
    const exec = {
      first: vi
        .fn()
        .mockResolvedValue(
          sql.includes("FROM conversions") ? { conversions: 2, rejected: 0, revenue: 12, payout: 4 } : null,
        ),
      all: vi.fn().mockResolvedValue({
        results: sql.includes("FROM campaigns WHERE archived_at IS NULL") ? campaignRows : [],
      }),
    };
    return {
      ...exec,
      bind: vi.fn().mockReturnValue(exec),
    };
  });
  return { prepare };
}

describe("GET /api/dashboard/bootstrap", () => {
  it("rejects anonymous requests with 401 and no-store", async () => {
    const res = await app.request("/api/dashboard/bootstrap", {}, { ADMIN_JWT_SECRET: "a".repeat(32) } as never);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("enforces reports read permission and scopes campaigns option by campaigns read permission", async () => {
    const secret = "a".repeat(32);
    const { token: noReportsToken } = await signJwt("member-a", secret, Date.now(), {
      role: "member",
      permissions: { reports: [] },
    });
    const denied = await app.request(
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z",
      { headers: { authorization: `Bearer ${noReportsToken}` } },
      { ADMIN_JWT_SECRET: secret } as never,
    );
    expect(denied.status).toBe(403);

    const { token: reportsOnlyToken } = await signJwt("member-b", secret, Date.now(), {
      role: "member",
      permissions: { reports: ["read"] },
    });
    const db = mockDb();
    const query = vi.fn().mockResolvedValue({ data: [] });
    const res = await app.request(
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&dims=&include_campaigns=1",
      { headers: { authorization: `Bearer ${reportsOnlyToken}` } },
      { ADMIN_JWT_SECRET: secret, DB: db, ANALYTICS_SQL: { query } } as never,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; campaigns?: { ok: boolean; error?: string } };
    expect(body.ok).toBe(true);
    expect(body.campaigns).toEqual({ ok: false, error: "forbidden" });
    expect(
      db.prepare.mock.calls.some(([sql]) => String(sql).includes("FROM campaigns WHERE archived_at IS NULL")),
    ).toBe(false);
  });

  it("rejects invalid query parameters with 400", async () => {
    const cases = [
      "/api/dashboard/bootstrap?since_iso=bad",
      "/api/dashboard/bootstrap?since_iso=2026-11-02T00:00:00Z&until_iso=2026-11-01T00:00:00Z",
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&compare_since_iso=2026-11-02T00:00:00Z",
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&bucket=year",
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&dims=campaignId,badDim",
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&include_summary=2",
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&include_series=2",
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&recent_limit=999",
    ];
    for (const url of cases) {
      const res = await adminRequest(url, {}, {});
      expect(res.status, url).toBe(400);
    }
  });

  it("aggregates summary, series, panels, recent clicks, campaigns, and compare windows in one call", async () => {
    const db = mockDb({ campaignRows: [{ id: "22", name: "Campaign A" }] });
    const kvGet = vi.fn().mockResolvedValue(null);
    const query = vi.fn().mockImplementation(async (stmt: { query: string }) => {
      if (stmt.query.includes("AS clicks") && stmt.query.includes("GROUP BY")) {
        return {
          data: [
            {
              bucket: "2026-11-01T00:00:00Z",
              dim: "US",
              country: "US",
              campaignId: "22",
              clicks: 5,
              uniques: 4,
              cost: 1,
            },
          ],
        };
      }
      if (stmt.query.includes("AS clicks")) {
        return { data: [{ clicks: 5, uniques: 4, cost: 1 }] };
      }
      return { data: [] };
    });

    const params = new URLSearchParams({
      since_iso: "2026-11-01T00:00:00.000Z",
      until_iso: "2026-11-02T00:00:00.000Z",
      campaign_id: "22",
      bucket: "hour",
      dims: "campaignId,country",
      include_summary: "1",
      include_recent: "1",
      recent_limit: "10",
      include_campaigns: "1",
      compare_since_iso: "2026-10-31T00:00:00.000Z",
    });

    const res = await adminRequest(
      `/api/dashboard/bootstrap?${params.toString()}`,
      {},
      { ANALYTICS_SQL: { query }, DB: db, DOMAIN_CONFIG_CACHE: { get: kvGet } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      timezone: string;
      summary: { ok: boolean; data: { clicks: number; revenue: number } };
      series: { ok: boolean; data: { rows: unknown[] } };
      panels: Record<string, { ok: boolean; data: { rows: unknown[] } }>;
      recent: { ok: boolean; data: { rows: unknown[] } };
      campaigns: { ok: boolean; data: { rows: Array<{ id: string; name: string }>; truncated: boolean } };
      compareSummary: { ok: boolean; data: { clicks: number } };
      compareSeries: { ok: boolean; data: { rows: unknown[] } };
    };
    expect(body.ok).toBe(true);
    expect(body.timezone).toBe("Asia/Shanghai");
    expect(body.summary.ok).toBe(true);
    expect(body.summary.data.clicks).toBe(5);
    expect(body.summary.data.revenue).toBe(12);
    expect(body.series.ok).toBe(true);
    expect(body.panels.campaignId?.ok).toBe(true);
    expect(body.panels.country?.ok).toBe(true);
    expect(body.recent.ok).toBe(true);
    expect(body.campaigns.ok).toBe(true);
    expect(body.campaigns.data.rows).toEqual([{ id: "22", name: "Campaign A" }]);
    expect(body.campaigns.data.truncated).toBe(false);
    expect(body.compareSummary.ok).toBe(true);
    expect(body.compareSeries.ok).toBe(true);
    // Runtime settings are loaded once across all sections.
    const settingsCalls = kvGet.mock.calls.filter(([key]) => String(key).startsWith("settings:runtime:"));
    expect(settingsCalls).toHaveLength(1);
  });

  it("isolates per-section failures without leaking internal errors", async () => {
    const db = mockDb();
    const query = vi.fn().mockImplementation(async (stmt: { query: string }) => {
      if (stmt.query.includes("blob6")) {
        throw new Error("SECRET_AE_DIAGNOSTIC");
      }
      return { data: [] };
    });
    const res = await adminRequest(
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&dims=country,campaignId&include_recent=0",
      {},
      { ANALYTICS_SQL: { query }, DB: db },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      timezone: string;
      summary: { ok: boolean };
      panels: {
        country: { ok: boolean; error?: string };
        campaignId: { ok: boolean };
      };
      recent?: unknown;
    };
    expect(body.ok).toBe(true);
    expect(body.timezone).toBe("Asia/Shanghai");
    expect(body.summary.ok).toBe(true);
    expect(body.panels.country.ok).toBe(false);
    expect(body.panels.country.error).not.toContain("SECRET_AE_DIAGNOSTIC");
    expect(body.panels.campaignId.ok).toBe(true);
    expect(body.recent).toBeUndefined();
  });

  it("times out a single stalled section without blocking healthy sections (#1872)", async () => {
    vi.useFakeTimers();
    try {
      const db = mockDb();
      let markHungStarted!: () => void;
      const hungStarted = new Promise<void>((resolve) => {
        markHungStarted = resolve;
      });
      const query = vi.fn().mockImplementation((stmt: { query: string }) => {
        if (stmt.query.includes("blob6")) {
          // Never resolves — simulates a hung AE dimension query
          markHungStarted();
          return new Promise(() => {});
        }
        return Promise.resolve({ data: [] });
      });
      const pending = adminRequest(
        "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&dims=country,campaignId&include_recent=0",
        {},
        { ANALYTICS_SQL: { query }, DB: db },
      );
      await hungStarted;
      await vi.advanceTimersByTimeAsync(12_500);
      const res = await pending;
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        summary: { ok: boolean };
        panels: { country: { ok: boolean }; campaignId: { ok: boolean } };
      };
      expect(body.ok).toBe(true);
      expect(body.summary.ok).toBe(true);
      expect(body.panels.campaignId.ok).toBe(true);
      expect(body.panels.country.ok).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports include_series=0 to fetch panels/recent without running time-series queries (#1872)", async () => {
    const db = mockDb();
    const query = vi.fn().mockResolvedValue({ data: [] });
    const res = await adminRequest(
      "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z&dims=country&include_summary=0&include_series=0&include_recent=1",
      {},
      { ANALYTICS_SQL: { query }, DB: db },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      summary?: unknown;
      series?: unknown;
      panels: { country?: { ok: boolean } };
      recent?: { ok: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.summary).toBeUndefined();
    expect(body.series).toBeUndefined();
    expect(body.panels.country?.ok).toBe(true);
    expect(body.recent?.ok).toBe(true);
  });
});
