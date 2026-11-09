import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { queryClient } from "./query";
import { recordExport } from "./exports";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));

afterEach(() => {
  queryClient.clear();
  vi.resetAllMocks();
});

it("refreshes all export history pages only after a confirmed insertion", async () => {
  const row = { id: "new-export", file_name: "report.csv", format: "csv", size_bytes: 1, created_at: "" };
  for (const key of [["exports"], ["exports", 2], ["custom-metrics"]]) queryClient.setQueryData(key, []);
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, row });
  await expect(recordExport("report.csv", "x")).resolves.toEqual(row);
  expect(queryClient.getQueryState(["exports"])?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(["exports", 2])?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(["custom-metrics"])?.isInvalidated).toBe(false);
});

it("preserves cached history and the error when an export insertion fails", async () => {
  queryClient.setQueryData(["exports"], [{ id: "existing" }]);
  vi.mocked(apiFetch).mockRejectedValue(new Error("write failed"));
  await expect(recordExport("report.csv", "x")).rejects.toThrow("write failed");
  expect(queryClient.getQueryState(["exports"])?.isInvalidated).toBe(false);
  expect(queryClient.getQueryData(["exports"])).toEqual([{ id: "existing" }]);
});
