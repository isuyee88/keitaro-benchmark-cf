// csv.ts —— CSV 解析/转义（RFC 4180）+ 公式注入防护。
// Excel/Sheets 会把 = + - @ 开头的单元格当公式执行；导出用户可控字段时必须加前导单引号。
import { EXPORT_MAX_CONTENT_BYTES } from "../../../shared/export-limits";

export const CSV_BOM = "\uFEFF";
/** Stored content, including its UTF-8 BOM, must fit the history API limit (kept under the D1 row size, #667). */
export const CSV_EXPORT_MAX_BYTES = EXPORT_MAX_CONTENT_BYTES;
export const CSV_EXPORT_MAX_ROWS = 5000;

/** Keep the longest prefix of complete rows; never split an escaped cell or UTF-8 character. */
export function fitCsvToByteLimit<T>(
  rows: T[],
  build: (rows: T[]) => string,
  maxBytes = CSV_EXPORT_MAX_BYTES,
): { rows: T[]; csv: string; trimmed: boolean } {
  const bytes = (csv: string) => new TextEncoder().encode(CSV_BOM + csv).byteLength;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 3) throw new Error("Invalid CSV byte limit.");
  const full = build(rows);
  if (bytes(full) <= maxBytes) return { rows, csv: full, trimmed: false };
  if (bytes(build([])) > maxBytes) throw new Error("CSV header exceeds the export byte limit.");
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bytes(build(rows.slice(0, mid))) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const fitted = rows.slice(0, lo);
  return { rows: fitted, csv: build(fitted), trimmed: true };
}

export function csvExportNote(rowCount: number, limited: boolean): string {
  if (limited) {
    return `Exported ${rowCount.toLocaleString()} matching rows; an export limit was reached (5,000 rows or 2 MiB). Narrow the date range or filters for a smaller export.`;
  }
  return `Exported ${rowCount.toLocaleString()} matching row(s).`;
}

export function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** 解析 CSV 文本（去 BOM，支持引号内逗号/换行、"" 转义、CRLF）；丢弃全空行。 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (quoted) throw new Error("unbalanced quotes in CSV");
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}
