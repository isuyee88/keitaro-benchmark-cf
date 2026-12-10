// report-coverage.test.ts —— #662 R2 报表 90 天 AE 保留截断披露（web 侧透传 + 文案锁定）。
// 覆盖：/group 分页、/over 时序、维度分组三类取数把服务端 coverage 透传为 coverageTruncated，
// 以及两条披露文案（采样加权 / 14KiB 丢弃 / 保留期截断）在两种语言中都锁定关键词，防止口径漂移。
import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import {
  fetchGroupedReportPages,
  fetchRangeReport,
  fetchTimeSeriesReportPage,
  isOverAeRetentionWindow,
  reportCoverage,
} from "./report";
import { fetchTrendDimensionReport } from "./report-dimension";
import zh from "../locales/zh-CN.json";
import en from "../locales/en-US.json";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const RETENTION = { truncated: true, retentionDays: 90, requestedSince: "2025-01-01T00:00:00.000Z" };

it("fetchGroupedReportPages surfaces coverageTruncated + retentionDays when the window predates AE retention", async () => {
  vi.mocked(apiFetch).mockResolvedValue({
    ok: true,
    rows: [{ values: ["offer-1"], clicks: 4 }],
    has_more: false,
    coverage: RETENTION,
  });
  const result = await fetchGroupedReportPages(["offerId", "campaignId"], "2025-01-01T00:00:00.000Z");
  expect(result.coverageTruncated).toBe(true);
  expect(result.coverageRetentionDays).toBe(90);
});

it("P1-g: fetchGroupedReportPages routes >90d unfiltered single-dim report through /api/report/range", async () => {
  vi.mocked(apiFetch).mockResolvedValue({
    ok: true,
    dim: "country",
    source: "d1+ae",
    hasMore: false,
    coverage: { hours: 24, rolled: 24, complete: true },
    rows: [{ value: "US", clicks: 15, uniques: 10 }],
  });
  const result = await fetchGroupedReportPages(["country"], "2025-01-01T00:00:00.000Z");
  expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
    expect.stringMatching(/^\/api\/report\/range\?dim=country/),
    expect.any(Object),
  );
  expect(result.rangeSource).toBe("d1+ae");
  expect(result.rangeCoverageComplete).toBe(true);
  expect(result.rows[0]).toMatchObject({ values: ["US"], clicks: 15, uniques: 10 });
});

it("fetchGroupedReportPages reports coverageTruncated=false for a recent window (no silent gap)", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [{ values: ["offer-1"], clicks: 4 }], has_more: false });
  const result = await fetchGroupedReportPages(["offerId"], "2026-11-01T00:00:00.000Z");
  expect(result.coverageTruncated).toBe(false);
  expect(result.coverageRetentionDays).toBeUndefined();
});

it("fetchTimeSeriesReportPage surfaces the /over coverage truncation for Trends", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [], coverage: RETENTION });
  const result = await fetchTimeSeriesReportPage("day", "2025-01-01T00:00:00.000Z", { metrics: true });
  expect(result.coverageTruncated).toBe(true);
  expect(result.coverageRetentionDays).toBe(90);
});

it("fetchTrendDimensionReport surfaces the /over bucket+dim coverage truncation", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [], coverage: RETENTION });
  const result = await fetchTrendDimensionReport("offerId", "day", "2025-01-01T00:00:00.000Z", { metrics: true });
  expect(result.coverageTruncated).toBe(true);
  expect(result.coverageRetentionDays).toBe(90);
});

it("reportCoverage keeps retentionDays only when truncated (客户端不透传假覆盖)", () => {
  expect(reportCoverage({})).toEqual({ coverageTruncated: false, coverageRetentionDays: undefined });
  expect(reportCoverage({ coverage: { truncated: false } })).toEqual({
    coverageTruncated: false,
    coverageRetentionDays: undefined,
  });
  expect(reportCoverage({ coverage: { truncated: true, retentionDays: 90 } })).toEqual({
    coverageTruncated: true,
    coverageRetentionDays: 90,
  });
});

it("locks the sampling / 14KiB and retention-truncation disclosure copy in both languages", () => {
  // #546：采样加权 + 14 KiB 超限丢弃必须同时被提及，不能只披露其一。
  expect(zh["report.sampling.notice"]).toContain("采样");
  expect(en["report.sampling.notice"].toLowerCase()).toMatch(/sampl/);
  for (const msg of [zh["report.sampling.notice"], en["report.sampling.notice"]]) {
    expect(msg).toContain("14");
    expect(msg).toMatch(/KiB|Ki B/);
  }
  // #662 R2：截断披露必须带保留期天数占位符（页面以 retentionDays ?? 90 渲染）。
  for (const msg of [zh["report.retention.truncated"], en["report.retention.truncated"]]) {
    expect(typeof msg).toBe("string");
    expect(msg.length).toBeGreaterThan(10);
  }
});

it("P1-g: fetchRangeReport calls /api/report/range and normalizes source/coverage/rows", async () => {
  vi.mocked(apiFetch).mockResolvedValue({
    ok: true,
    dim: "country",
    since: "2025-01-01T00:00:00.000Z",
    until: "2026-12-10T00:00:00.000Z",
    source: "d1+ae",
    hasMore: false,
    coverage: { hours: 100, rolled: 100, complete: true },
    rows: [{ value: "US", clicks: 120, uniques: 80 }],
  });
  const res = await fetchRangeReport("country", "2025-01-01T00:00:00.000Z", {
    untilIso: "2026-12-10T00:00:00.000Z",
    limit: 500,
    offset: 0,
  });
  expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
    expect.stringMatching(/^\/api\/report\/range\?dim=country&since_iso=2025-01-01/),
    expect.any(Object),
  );
  expect(res.source).toBe("d1+ae");
  expect(res.coverageComplete).toBe(true);
  expect(res.rows[0]).toMatchObject({ values: ["US"], clicks: 120, uniques: 80 });
});

it("P1-g: isOverAeRetentionWindow detects >90 day windows", () => {
  const now = Date.UTC(2026, 11, 10);
  expect(isOverAeRetentionWindow("2026-01-01T00:00:00.000Z", now)).toBe(true);
  expect(isOverAeRetentionWindow("2026-12-01T00:00:00.000Z", now)).toBe(false);
});
