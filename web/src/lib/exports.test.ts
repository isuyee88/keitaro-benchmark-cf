import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { CSV_EXPORT_MAX_BYTES } from "./csv";
import { queryClient } from "./query";
import {
  csvBlob,
  beginCsvExport,
  deleteExport,
  downloadCsvAndRecord,
  downloadRowsCsvAndRecord,
  fetchExportContent,
  formatBytes,
  listExports,
  listExportsPage,
  recordExport,
} from "./exports";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));

afterEach(() => {
  queryClient.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockDownload() {
  const anchor = { href: "", download: "", click: vi.fn() };
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:export");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("document", { createElement: vi.fn().mockReturnValue(anchor) });
  return { anchor, create };
}

it("fits complete quoted CSV rows including the BOM and records exactly the downloaded bytes", async () => {
  const { create } = mockDownload();
  const onNotice = vi.fn();
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, row: { id: "1" } });
  const first = '"报告\r\n' + "x".repeat(1024 * 1024) + '"';
  downloadRowsCsvAndRecord("wide.csv", [first, first], (rows) => ["name", ...rows].join("\r\n"), { onNotice });
  const bytes = new Uint8Array(await (create.mock.calls[0][0] as Blob).arrayBuffer());
  const content = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body)).content;
  expect(bytes.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
  expect(content).toBe(`\uFEFFname\r\n${first}`);
  expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe(content);
  expect(onNotice).toHaveBeenCalledWith(expect.stringMatching(/Exported 1 matching rows;.*limit/));
});

it("accepts exactly the export byte limit including the BOM without discarding the last row", () => {
  mockDownload();
  const onNotice = vi.fn();
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, row: { id: "1" } });
  const row = "x".repeat(CSV_EXPORT_MAX_BYTES - 6);
  downloadRowsCsvAndRecord("boundary.csv", [row], (rows) => ["h", ...rows].join("\r\n"), { onNotice });
  const { content } = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body));
  expect(new TextEncoder().encode(content).byteLength).toBe(CSV_EXPORT_MAX_BYTES);
  expect(onNotice).toHaveBeenCalledWith("Exported 1 matching row(s).");
});

it("keeps the local download and explicitly reports a failed history record without exposing the response", async () => {
  const { anchor } = mockDownload();
  const onNotice = vi.fn();
  vi.mocked(apiFetch).mockRejectedValue(new Error("private upstream body"));
  downloadRowsCsvAndRecord("report.csv", ["a"], (rows) => ["name", ...rows].join("\r\n"), { onNotice });
  expect(anchor.click).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(onNotice).toHaveBeenLastCalledWith(
      "Exported 1 matching row(s). Export history record could not be confirmed. The file was downloaded; check export history before exporting again.",
    ),
  );
});

it("reports an oversized header without downloading or attempting history insertion", () => {
  const { anchor } = mockDownload();
  const onNotice = vi.fn();
  downloadRowsCsvAndRecord("report.csv", [], () => "h".repeat(2 * 1024 * 1024), { onNotice });
  expect(anchor.click).not.toHaveBeenCalled();
  expect(apiFetch).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith(expect.stringMatching(/^Export failed:/));
});

it("does not download a header-only file when no data row can fit", () => {
  const { anchor } = mockDownload();
  const onNotice = vi.fn();
  downloadRowsCsvAndRecord("report.csv", ["x".repeat(2 * 1024 * 1024)], (rows) => ["id", ...rows].join("\r\n"), {
    onNotice,
  });
  expect(anchor.click).not.toHaveBeenCalled();
  expect(apiFetch).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith(expect.stringMatching(/^Export failed:/));
});

it("does not let an earlier history failure replace a newer export's notice", async () => {
  mockDownload();
  const onNotice = vi.fn();
  let rejectFirst!: (error: Error) => void;
  vi.mocked(apiFetch)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject;
        }),
    )
    .mockResolvedValue({ ok: true, row: { id: "2" } });
  const build = (rows: string[]) => ["id", ...rows].join("\r\n");
  downloadRowsCsvAndRecord("first.csv", ["a"], build, { onNotice });
  downloadRowsCsvAndRecord("second.csv", ["a", "b"], build, { onNotice });
  rejectFirst(new Error("late failure"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onNotice).toHaveBeenLastCalledWith("Exported 2 matching row(s).");
});

it("invalidates earlier history results before a new asynchronous collection can fail", async () => {
  mockDownload();
  const onNotice = vi.fn();
  let rejectHistory!: (error: Error) => void;
  vi.mocked(apiFetch).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectHistory = reject;
      }),
  );
  downloadRowsCsvAndRecord("first.csv", ["a"], (rows) => ["id", ...rows].join("\r\n"), { onNotice });
  const notifySecond = beginCsvExport(onNotice);
  notifySecond("Export failed: collection unavailable. No file was downloaded.");
  rejectHistory(new Error("old history failed"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onNotice).toHaveBeenLastCalledWith("Export failed: collection unavailable. No file was downloaded.");
});

it("does not claim unseen rows exist when collection stops at its row limit", () => {
  mockDownload();
  const onNotice = vi.fn();
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, row: { id: "1" } });
  downloadRowsCsvAndRecord("capped.csv", ["a"], (rows) => ["id", ...rows].join("\r\n"), {
    onNotice,
    rowLimitReached: true,
  });
  expect(onNotice).toHaveBeenCalledWith(expect.stringMatching(/limit.*smaller export/));
  expect(onNotice.mock.calls[0][0]).not.toMatch(/the rest|more rows|remaining/i);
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

it("passes paging, literal filename search, an empty snapshot and cancellation to the API", async () => {
  const row = { id: "12", file_name: "EUR_100%.csv", format: "csv", size_bytes: 1, created_at: "" };
  const controller = new AbortController();
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows: [row], total: 121, has_more: true, snapshot_id: 0 });
  await expect(
    listExportsPage({ limit: 25, offset: 100, search: "EUR_100% & old", snapshotId: 0, signal: controller.signal }),
  ).resolves.toEqual({ rows: [row], total: 121, hasMore: true, snapshotId: 0 });
  const [path, options] = vi.mocked(apiFetch).mock.calls[0];
  const params = new URL(path, "https://example.test").searchParams;
  expect(Object.fromEntries(params)).toEqual({ limit: "25", offset: "100", q: "EUR_100% & old", snapshot_id: "0" });
  expect(options?.signal).toBe(controller.signal);
});

it("uses the default first page and remains compatible with legacy list envelopes", async () => {
  const rows = [{ id: "old-report" }];
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows });
  await expect(listExportsPage()).resolves.toEqual({ rows, total: 1, hasMore: false, snapshotId: undefined });
  expect(apiFetch).toHaveBeenLastCalledWith("/api/admin/exports?limit=25&offset=0", { signal: undefined });
  vi.mocked(apiFetch).mockResolvedValue({ ok: true });
  await expect(listExportsPage()).resolves.toEqual({ rows: [], total: 0, hasMore: false, snapshotId: undefined });
  await expect(listExports()).resolves.toEqual([]);
  expect(apiFetch).toHaveBeenLastCalledWith("/api/admin/exports?limit=100");
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, rows });
  await expect(listExports(10)).resolves.toEqual(rows);
  expect(apiFetch).toHaveBeenLastCalledWith("/api/admin/exports?limit=10");
});

it("preserves paging failures for the selected page's retry control", async () => {
  const error = new Error("History unavailable");
  vi.mocked(apiFetch).mockRejectedValue(error);
  await expect(listExportsPage({ offset: 25, snapshotId: 121 })).rejects.toBe(error);
});

it("encodes an export identifier before deleting its history record", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ ok: true });
  await deleteExport("old/report?#");
  expect(apiFetch).toHaveBeenCalledWith("/api/admin/exports/old%2Freport%3F%23", { method: "DELETE" });
});

it("downloads the original CSV text with the current session and surfaces failed downloads", async () => {
  const original = "\uFEFFcurrency,date,name\r\nEUR,2026-11-10,报告\r\n";
  const fetchMock = vi.fn().mockResolvedValue(new Response(original));
  const storage = { getItem: vi.fn().mockReturnValue("session-token") };
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", storage);
  await expect(fetchExportContent("old/report")).resolves.toBe(original);
  expect(fetchMock).toHaveBeenCalledWith("/api/admin/exports/old%2Freport/download", {
    headers: { accept: "text/csv", authorization: "Bearer session-token" },
  });
  fetchMock.mockResolvedValue(new Response("currency\r\nEUR\r\n"));
  await expect(fetchExportContent("without-bom")).resolves.toBe("currency\r\nEUR\r\n");
  storage.getItem.mockReturnValue(null);
  fetchMock.mockResolvedValue(new Response("Download unavailable", { status: 503 }));
  await expect(fetchExportContent("1")).rejects.toThrow("Download unavailable");
  expect(fetchMock).toHaveBeenLastCalledWith("/api/admin/exports/1/download", { headers: { accept: "text/csv" } });
});

it("preserves UTF-8 CSV bytes and formats exported file sizes", async () => {
  const bytes = new Uint8Array(await csvBlob("name\r\n报告\r\n").arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
  expect(new TextDecoder().decode(bytes)).toBe("name\r\n报告\r\n");
  expect([100, 1024, 1024 * 1024].map(formatBytes)).toEqual(["100 B", "1.0 KB", "1.0 MB"]);
});

it("downloads and records the same BOM-prefixed CSV while releasing its temporary URL", async () => {
  const anchor = { href: "", download: "", click: vi.fn() };
  const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:export");
  const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("document", { createElement: vi.fn().mockReturnValue(anchor) });
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, row: { id: "1" } });
  downloadCsvAndRecord("report.csv", "currency\r\nEUR\r\n");
  expect(anchor).toMatchObject({ href: "blob:export", download: "report.csv" });
  expect(anchor.click).toHaveBeenCalledOnce();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:export");
  const downloaded = new Uint8Array(await (createObjectURL.mock.calls[0][0] as Blob).arrayBuffer());
  expect([...downloaded.slice(0, 3)]).toEqual([239, 187, 191]);
  expect(new TextDecoder().decode(downloaded)).toBe("currency\r\nEUR\r\n");
  expect(apiFetch).toHaveBeenCalledWith("/api/admin/exports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileName: "report.csv", format: "csv", content: "\uFEFFcurrency\r\nEUR\r\n" }),
  });
});
