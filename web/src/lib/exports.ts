// exports.ts —— 导出共享助手：前端把 CSV 落本地下载 + 记录到 D1（/api/admin/exports）。
// BOM + CRLF 在此统一：Excel 打开中文不乱码、跨平台换行稳定；记录条目供 Exported reports 页重下载/删除。
import { notifications } from "@mantine/notifications";
import { apiFetch } from "./api";
import { getToken } from "./auth";
import { queryClient } from "./query";
import { CSV_BOM, csvExportNote, fitCsvToByteLimit } from "./csv";
import { currentFormatLocale } from "./display-format";

export interface ExportRecord {
  id: string;
  file_name: string;
  format: string;
  size_bytes: number;
  created_at: string;
}

export interface ExportListResponse {
  ok: true;
  limit: number;
  rows: ExportRecord[];
  offset?: number;
  total?: number;
  has_more?: boolean;
  snapshot_id?: number;
}

export interface ExportPage {
  rows: ExportRecord[];
  total: number;
  hasMore: boolean;
  snapshotId?: number;
}

/** RFC 4180 + BOM：供所有导出点复用，避免各自 Blob/BOM。 */
export function csvBlob(csv: string): Blob {
  return new Blob([CSV_BOM + csv], { type: "text/csv;charset=utf-8" });
}

/** 触发浏览器下载一个文本文件。 */
export function downloadText(filename: string, text: string, type = "text/csv"): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 导出即记录：文件落本地下载 + 写进导出历史（记录失败不阻断下载，但可通过回调告知调用方）。 */
export function downloadCsvAndRecord(
  filename: string,
  csv: string,
  opts?: { onRecordError?: (error: Error) => void },
): void {
  const content = CSV_BOM + csv;
  downloadText(filename, content);
  // 记录失败（如内容超过服务端 2 MB → 413）不能被静默吞掉：文件已下载，但历史里没有这条。
  recordExport(filename, content).catch((error: unknown) => opts?.onRecordError?.(error as Error));
}

/** All page exports share the stored-byte limit and an explicit history outcome. */
const currentExportNotices = new WeakMap<(message: string) => void, object>();
export function beginCsvExport(onNotice: (message: string) => void): (message: string) => void {
  const request = {};
  currentExportNotices.set(onNotice, request);
  return (message: string) => {
    if (currentExportNotices.get(onNotice) === request) {
      onNotice(message);
      if (typeof document !== "undefined" && message) {
        const failed = /failed|could not|error/i.test(message);
        notifications.show({
          message,
          color: failed ? "red" : "green",
          autoClose: failed ? 6000 : 3500,
        });
      }
    }
  };
}

export function downloadRowsCsvAndRecord<T>(
  filename: string,
  rows: T[],
  build: (rows: T[]) => string,
  opts: { onNotice: (message: string) => void; rowLimitReached?: boolean },
): void {
  const notify = beginCsvExport(opts.onNotice);
  try {
    const fitted = fitCsvToByteLimit(rows, build);
    if (rows.length && !fitted.rows.length) throw new Error("No complete data row fits.");
    const note = csvExportNote(
      fitted.rows.length,
      fitted.trimmed || Boolean(opts.rowLimitReached),
      currentFormatLocale(),
    );
    downloadCsvAndRecord(filename, fitted.csv, {
      onRecordError: () =>
        notify(
          `${note} Export history record could not be confirmed. The file was downloaded; check export history before exporting again.`,
        ),
    });
    notify(note);
  } catch {
    notify("Export failed: the CSV could not be prepared or downloaded. No history record was saved.");
  }
}

export async function recordExport(fileName: string, content: string): Promise<ExportRecord> {
  const data = await apiFetch<{ ok: true; row: ExportRecord }>("/api/admin/exports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileName, format: "csv", content }),
  });
  await queryClient.invalidateQueries({ queryKey: ["exports"] });
  return data.row;
}

export async function listExports(limit = 100): Promise<ExportRecord[]> {
  const data = await apiFetch<ExportListResponse>(`/api/admin/exports?limit=${limit}`);
  return data.rows ?? [];
}

/** Keep the full paging envelope; legacy callers can continue requesting just the first rows. */
export async function listExportsPage({
  limit = 25,
  offset = 0,
  search = "",
  snapshotId,
  signal,
}: {
  limit?: number;
  offset?: number;
  search?: string;
  snapshotId?: number;
  signal?: AbortSignal;
} = {}): Promise<ExportPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (search) params.set("q", search);
  if (snapshotId !== undefined) params.set("snapshot_id", String(snapshotId));
  const data = await apiFetch<ExportListResponse>(`/api/admin/exports?${params}`, { signal });
  const rows = data.rows ?? [];
  return { rows, total: data.total ?? rows.length, hasMore: data.has_more ?? false, snapshotId: data.snapshot_id };
}

export async function deleteExport(id: string): Promise<void> {
  await apiFetch(`/api/admin/exports/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** 从服务器重下载一条历史导出（返回 CSV 文本）。 */
export async function fetchExportContent(id: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`/api/admin/exports/${encodeURIComponent(id)}/download`, {
    headers: { accept: "text/csv", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    const outcome = await res.text();
    throw new Error(outcome ?? `HTTP ${res.status}`);
  }
  // Response.text() consumes UTF-8 BOM; keep it as data so re-downloads preserve the stored CSV bytes.
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
}

/** 文件大小人性化：B/KB/MB（content 存 UTF-8 字节，此处直接复用 size_bytes）。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
