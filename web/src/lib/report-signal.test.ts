// report-signal.test.ts —— E06 交接：Trends 分页查询（fetchTimeSeriesReportPage）必须把 opts.signal
// 透传给 apiFetch；已取消的 signal 视为取消并向上抛出（不吞成空报表）。E 的 api.ts 只读，不改。
import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "./api";
import { fetchDimensionReport, fetchTimeSeriesReportPage } from "./report";

const mockedFetch = vi.mocked(apiFetch);

describe("#E06 report 取消信号透传", () => {
  it("fetchTimeSeriesReportPage 把 opts.signal 透传给 apiFetch", async () => {
    const controller = new AbortController();
    mockedFetch.mockResolvedValueOnce({ rows: [] } as never);
    await fetchTimeSeriesReportPage("day", "2026-11-01T00:00:00Z", { signal: controller.signal });
    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/report/over?"), {
      signal: controller.signal,
    });
  });

  it("fetchDimensionReport 同样透传 signal（同文件一致性）", async () => {
    const controller = new AbortController();
    mockedFetch.mockResolvedValueOnce({ rows: [] } as never);
    await fetchDimensionReport("campaignId", "2026-11-01T00:00:00Z", {
      signal: controller.signal,
      metrics: true,
      entityScope: "campaigns",
      entityFilter: { search: "c1" },
    });
    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/report/over?"), {
      signal: controller.signal,
    });
  });

  it("取消负控：已 abort 的请求以 AbortError 拒绝，不返回空报表", async () => {
    const controller = new AbortController();
    controller.abort();
    mockedFetch.mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    await expect(
      fetchTimeSeriesReportPage("day", "2026-11-01T00:00:00Z", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
