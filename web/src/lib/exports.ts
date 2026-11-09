// exports.ts —— 导出共享助手：前端把 CSV 落本地下载 + 记录到 D1（/api/admin/exports）。
// BOM + CRLF 在此统一：Excel 打开中文不乱码、跨平台换行稳定；记录条目供 Exported reports 页重下载/删除。
import { apiFetch } from "./api";
import { queryClient } from "./query";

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
}

/** RFC 4180 + BOM：供所有导出点复用，避免各自 Blob/BOM。 */
export function csvBlob(csv: string): Blob {
  return new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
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

/** 导出即记录：文件落本地下载 + 写进导出历史（记录失败不阻断下载）。 */
export function downloadCsvAndRecord(filename: string, csv: string): void {
  downloadText(filename, `﻿${csv}`);
  void recordExport(filename, `﻿${csv}`);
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

export async function deleteExport(id: string): Promise<void> {
  await apiFetch(`/api/admin/exports/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** 从服务器重下载一条历史导出（返回 CSV 文本）。 */
export async function fetchExportContent(id: string): Promise<string> {
  const token = localStorage.getItem("admin.token");
  const res = await fetch(`/api/admin/exports/${encodeURIComponent(id)}/download`, {
    headers: { accept: "text/csv", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    const outcome = await res.text();
    throw new Error(outcome ?? `HTTP ${res.status}`);
  }
  return res.text();
}

/** 文件大小人性化：B/KB/MB（content 存 UTF-8 字节，此处直接复用 size_bytes）。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
