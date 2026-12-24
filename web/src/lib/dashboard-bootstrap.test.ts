import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchDashboardBootstrap } from "./dashboard-bootstrap";

describe("fetchDashboardBootstrap", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns { supported: false } on 404 or 501 for legacy fallback", async () => {
    for (const status of [404, 501]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, error: "not found" }), { status })),
      );
      const result = await fetchDashboardBootstrap({
        sinceIso: "2026-11-01T00:00:00Z",
        bucket: "hour",
        dims: ["campaignId"],
        includeSummary: true,
        includeRecent: true,
        includeCampaigns: true,
      });
      expect(result).toEqual({ supported: false });
    }
  });

  it("normalizes aggregated summary, series, panels, recent clicks, campaigns, and compare windows", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          since: "2026-11-01T00:00:00Z",
          bucket: "hour",
          summary: {
            ok: true,
            data: {
              ok: true,
              since: "2026-11-01T00:00:00Z",
              clicks: 10,
              uniques: 8,
              conversions: 2,
              rejected: 0,
              cost: 1,
              revenue: 5,
              payout: 2,
              profit: 4,
              roi: 4,
              conversionRate: 0.2,
            },
          },
          series: {
            ok: true,
            data: {
              ok: true,
              since: "2026-11-01T00:00:00Z",
              rows: [{ bucket: "2026-11-01T00:00:00Z", clicks: 10, uniques: 8, cost: 1, revenue: 5, conversions: 2 }],
            },
          },
          panels: {
            country: {
              ok: true,
              data: {
                ok: true,
                dim: "country",
                since: "2026-11-01T00:00:00Z",
                rows: [{ country: "US", clicks: 10, uniques: 8 }],
              },
            },
            campaignId: { ok: false, error: "panel unavailable" },
          },
          recent: {
            ok: true,
            data: {
              ok: true,
              since: "2026-11-01T00:00:00Z",
              limit: 10,
              rows: [{ clickId: "c1", ts: "2026-11-01T00:00:00Z" }],
              has_more: false,
              next_before: null,
            },
          },
          campaigns: {
            ok: true,
            data: { rows: [{ id: "22", name: "Campaign A" }], truncated: false },
          },
          compareSummary: { ok: false, error: "compare failed" },
          compareSeries: {
            ok: true,
            data: { ok: true, since: "2026-10-31T00:00:00Z", rows: [] },
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchDashboardBootstrap({
      sinceIso: "2026-11-01T00:00:00Z",
      untilIso: "2026-11-02T00:00:00Z",
      campaignId: "22",
      bucket: "hour",
      dims: ["country", "campaignId"],
      includeSummary: true,
      includeRecent: true,
      includeCampaigns: true,
      compareSinceIso: "2026-10-31T00:00:00Z",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const reqUrl = new URL(String(fetchMock.mock.calls[0][0]), "https://example.com");
    expect(reqUrl.pathname).toBe("/api/dashboard/bootstrap");
    expect(reqUrl.searchParams.get("dims")).toBe("country,campaignId");
    expect(reqUrl.searchParams.get("compare_since_iso")).toBe("2026-10-31T00:00:00Z");

    expect(res.supported).toBe(true);
    if (!res.supported) return;
    expect(res.summary).toEqual({ ok: true, data: expect.objectContaining({ clicks: 10, profit: 4 }) });
    expect(res.series?.ok).toBe(true);
    expect(res.panels.country).toEqual({
      ok: true,
      data: [expect.objectContaining({ name: "US", clicks: 10, uniques: 8 })],
    });
    expect(res.panels.campaignId).toEqual({ ok: false, error: "panel unavailable" });
    expect(res.recent).toEqual({
      ok: true,
      data: expect.objectContaining({ rows: [expect.objectContaining({ clickId: "c1" })], hasMore: false }),
    });
    expect(res.campaigns).toEqual({
      ok: true,
      data: { rows: [{ id: "22", name: "Campaign A" }], truncated: false },
    });
    expect(res.compareSummary).toEqual({ ok: false, error: "compare failed" });
    expect(res.compareSeries?.ok).toBe(true);
  });

  it("omits series when includeSeries is false (#1872)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          since: "2026-11-01T00:00:00Z",
          bucket: "hour",
          panels: {},
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchDashboardBootstrap({
      sinceIso: "2026-11-01T00:00:00Z",
      bucket: "hour",
      dims: [],
      includeSummary: false,
      includeSeries: false,
      includeRecent: false,
      includeCampaigns: false,
    });
    const reqUrl = new URL(String(fetchMock.mock.calls[0][0]), "https://example.com");
    expect(reqUrl.searchParams.get("include_series")).toBe("0");
    expect(res.supported).toBe(true);
    if (!res.supported) return;
    expect(res.series).toBeUndefined();
  });
});
