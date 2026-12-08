import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markAdminWrite, resetFreshReadForTest } from "./admin-fresh-read";
import { apiFetch } from "./api";
import {
  DIMS,
  fetchDimensionReport,
  fetchNetworkReport,
  fetchTimeSeriesReport,
  fetchTimeSeriesReportPage,
  fetchGroupedReport,
  reportFiltersToRules,
  reportRulesToFilters,
} from "./report";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));

beforeEach(() => vi.mocked(apiFetch).mockReset());

afterEach(resetFreshReadForTest);

it("uses the same write-after-read window for scoped Sources and Networks reports as for lists", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ rows: [] });
  const since = "2026-11-01T00:00:00Z";
  const filter = { state: "paused" };
  const read = () =>
    Promise.all([
      fetchDimensionReport("sourceId", since, { entityScope: "sources", entityFilter: filter }),
      fetchNetworkReport(since, undefined, filter),
    ]);
  await read();
  markAdminWrite();
  await read();
  await fetchDimensionReport("campaignId", since);
  await fetchNetworkReport(since);
  const params = vi.mocked(apiFetch).mock.calls.map(([path]) => new URL(path, "https://example.test").searchParams);
  expect(params.map((query) => query.get("fresh"))).toEqual([null, null, "1", "1", null, null]);
  expect(params.slice(2, 4).map((query) => query.get("state"))).toEqual(["paused", "paused"]);
});

describe("report filter UI contract", () => {
  it("retains unavailable capability metadata even when the time series is empty", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, conversion_metrics_available: false, rows: [] });
    expect(await fetchTimeSeriesReportPage("day", "2026-11-01T00:00:00Z", { metrics: true })).toEqual({
      rows: [],
      conversionMetricsAvailable: false,
      currencies: undefined,
      coverageTruncated: false,
      coverageRetentionDays: undefined,
    });
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [] });
    expect(
      (await fetchTimeSeriesReportPage("day", "2026-11-01T00:00:00Z", { metrics: true })).conversionMetricsAvailable,
    ).toBe(true);
  });

  it("round-trips every report dimension through the common dialog", () => {
    const filters = Object.fromEntries(DIMS.map((dim) => [dim, `value-${dim}`]));
    const rules = reportFiltersToRules(filters);
    expect(rules).toHaveLength(DIMS.length);
    expect(rules.every((rule) => rule.operator === "EQUALS")).toBe(true);
    expect(reportRulesToFilters(rules)).toEqual(filters);
    expect(reportRulesToFilters([])).toEqual({});
  });

  it("rejects duplicate fields rather than silently losing an AND condition", () => {
    expect(() =>
      reportRulesToFilters([
        { field: "country", operator: "EQUALS", values: ["US"] },
        { field: "country", operator: "EQUALS", values: ["JP"] },
      ]),
    ).toThrow();
  });

  it("sends all selected filters in a time-series request", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [] });
    await fetchTimeSeriesReport("day", "2026-11-01T00:00:00Z", { filters: { country: "US", os: "iOS" } });
    const url = new URL(vi.mocked(apiFetch).mock.calls[0][0], "https://example.test");
    expect(url.searchParams.get("filter_country")).toBe("US");
    expect(url.searchParams.get("filter_os")).toBe("iOS");
  });

  it("honors explicit capability metadata and handles older report responses", async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      ok: true,
      conversion_metrics_available: false,
      rows: [{ bucket: "2026-11-01", clicks: 5, cost: 2 }],
    });
    const unavailable = await fetchTimeSeriesReport("day", "2026-11-01T00:00:00Z", { metrics: true });
    expect(unavailable[0].conversionMetricsAvailable).toBe(false);
    expect(unavailable[0].clicks).toBe(5);
    expect(unavailable[0].cost).toBe(2);
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [{ bucket: "2026-11-01" }] });
    expect(
      (await fetchTimeSeriesReport("day", "2026-11-01T00:00:00Z", { metrics: true, filters: { subId: "s1" } }))[0]
        .conversionMetricsAvailable,
    ).toBe(false);
    expect(
      (await fetchGroupedReport(["subId"], "2026-11-01T00:00:00Z", { metrics: true })).conversionMetricsAvailable,
    ).toBe(false);
    expect(
      (await fetchGroupedReport(["country"], "2026-11-01T00:00:00Z", { metrics: true })).conversionMetricsAvailable,
    ).toBe(true);
    expect(
      (await fetchGroupedReport(["campaignId"], "2026-11-01T00:00:00Z", { metrics: true })).conversionMetricsAvailable,
    ).toBe(true);
  });
});
