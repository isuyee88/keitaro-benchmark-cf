import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { fetchTrendDimensionReport, normalizeTrendDimensionPoint, trendDimensionLabel } from "./report-dimension";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

describe("#498 trend dimension report client", () => {
  it("normalizes dimension-trend rows without inventing metrics", () => {
    const row = normalizeTrendDimensionPoint({
      dimValue: "41",
      bucket: "2026-11-01 00:00:00",
      clicks: "12",
      uniques: "8",
      cost: 0.1,
      conversions: 2,
      revenue: 20,
    });
    expect(row).toMatchObject({
      dimValue: "41",
      bucket: "2026-11-01 00:00:00",
      clicks: 12,
      uniques: 8,
      cost: 0.1,
      conversions: 2,
      revenue: 20,
      profit: 0,
      roi: 0,
    });
  });

  it("labels entity dimension values and falls back to the raw value", () => {
    const labels = { campaignId: { "41": "Alpha" } };
    expect(trendDimensionLabel("campaignId", "41", labels)).toBe("Alpha");
    expect(trendDimensionLabel("campaignId", "99", labels)).toBe("99");
    expect(trendDimensionLabel("country", "US", labels)).toBe("US");
  });

  it("queries /api/report/over with bucket+dim, filters, limit and signal", async () => {
    const controller = new AbortController();
    vi.mocked(apiFetch).mockResolvedValue({
      rows: [{ dimValue: "a", bucket: "2026-11-01 00:00:00", clicks: 5 }],
      labels: { campaignId: { a: "Alpha" } },
      conversion_metrics_available: true,
      limit: 10,
    });
    const page = await fetchTrendDimensionReport("campaignId", "day", "2026-11-01T00:00:00Z", {
      metrics: true,
      untilIso: "2026-11-08T00:00:00Z",
      filters: { country: "US" },
      limit: 5,
      signal: controller.signal,
    });
    const url = vi.mocked(apiFetch).mock.calls[0][0] as string;
    expect(url).toContain("/api/report/over?");
    expect(url).toContain("bucket=day");
    expect(url).toContain("dim=campaignId");
    expect(url).toContain("since_iso=2026-11-01T00%3A00%3A00Z");
    expect(url).toContain("until_iso=2026-11-08T00%3A00%3A00Z");
    expect(url).toContain("metrics=1");
    expect(url).toContain("filter_country=US");
    expect(url).toContain("limit=5");
    expect(vi.mocked(apiFetch).mock.calls[0][1]).toEqual({ signal: controller.signal });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]).toMatchObject({ dimValue: "a", bucket: "2026-11-01 00:00:00", clicks: 5 });
    expect(page.labels).toEqual({ campaignId: { a: "Alpha" } });
    expect(page.conversionMetricsAvailable).toBe(true);
    expect(page.limit).toBe(10);
  });

  it("falls back conversion availability to the shared capability rule", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ rows: [] });
    const clickOnly = await fetchTrendDimensionReport("country", "day", "2026-11-01T00:00:00Z", { metrics: true });
    expect(clickOnly.conversionMetricsAvailable).toBe(false);
    const attribution = await fetchTrendDimensionReport("campaignId", "day", "2026-11-01T00:00:00Z", {
      metrics: true,
    });
    expect(attribution.conversionMetricsAvailable).toBe(true);
  });

  it("defaults the limit to 10 when omitted", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ rows: [] });
    const page = await fetchTrendDimensionReport("offerId", "day", "2026-11-01T00:00:00Z");
    expect(vi.mocked(apiFetch).mock.calls[0][0] as string).not.toContain("limit=");
    expect(page.limit).toBe(10);
  });
});
