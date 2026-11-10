import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { fetchGroupedReportPages } from "./report";
vi.mock("./api", () => ({ apiFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it("stops a no-progress page with has_more instead of looping forever", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ rows: [], has_more: true });
  await expect(fetchGroupedReportPages(["country"], "2026-11-01T00:00:00Z")).rejects.toThrow(/incomplete/i);
  expect(apiFetch).toHaveBeenCalledTimes(1);
});
it("returns explicit partial status at the limit and keeps the abort signal", async () => {
  const controller = new AbortController();
  vi.mocked(apiFetch).mockResolvedValue({ rows: [{ values: ["US"], clicks: 1 }], has_more: true });
  const result = await fetchGroupedReportPages(["country"], "2026-11-01T00:00:00Z", {
    signal: controller.signal,
    maxRows: 2,
    pageSize: 1,
  });
  expect(result.rows).toHaveLength(2);
  expect(result.truncated).toBe(true);
  expect(apiFetch).toHaveBeenLastCalledWith(expect.stringContaining("offset=1"), { signal: controller.signal });
});
it("never converts a later page error to a successful partial result", async () => {
  vi.mocked(apiFetch)
    .mockResolvedValueOnce({ rows: [{ values: ["US"] }], has_more: true })
    .mockRejectedValueOnce(new Error("unavailable"));
  await expect(fetchGroupedReportPages(["country"], "2026-11-01T00:00:00Z", { pageSize: 1 })).rejects.toThrow(
    "unavailable",
  );
});
it("does not fetch another page after cancellation", async () => {
  const controller = new AbortController();
  vi.mocked(apiFetch).mockImplementation(async () => {
    controller.abort();
    return { rows: [{ values: ["US"] }], has_more: true };
  });
  await expect(
    fetchGroupedReportPages(["country"], "2026-11-01T00:00:00Z", { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(apiFetch).toHaveBeenCalledTimes(1);
});
