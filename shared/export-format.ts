/**
 * @module shared/export-format
 * Shared CSV and HTML table cell escaping helpers with spreadsheet formula-injection neutralization.
 */
/** shared/export-format.ts —— CSV / HTML 导出转义单一真源（前后端共享，含公式注入防护）。 */
export const CSV_BOM = "\uFEFF";

/**
 * Formats and escapes a single CSV cell value, neutralizing spreadsheet formula prefixes.
 * @param v - Cell value.
 * @returns Escaped CSV cell string.
 */
export function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/**
 * Escapes HTML special characters in an export table cell value.
 * @param v - Cell value.
 * @returns HTML-escaped cell string.
 */
export function escapeHtmlCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  return String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
