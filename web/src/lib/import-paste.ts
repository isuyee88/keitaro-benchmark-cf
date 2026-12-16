// import-paste.ts —— 粘贴/文本 CSV·TSV 解析与可复制样板（Import conversions 页面）。
import { detectCsvDelimiter, parseCsv, type CsvDelimiter } from "./csv";
import { autoMap, type ImportMapping } from "./import-conversions";

export type ImportPasteResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function pasteMessage(t: ImportPasteResolver | undefined, key: string, fallback: string): string {
  return t ? t(`importPaste.${key}`, fallback) : fallback;
}

/** 无表头粘贴的默认列顺序（必填 Sub ID/Click ID 与收入在前，其余可选）。 */
export const PASTE_DEFAULT_HEADERS = ["click_id", "revenue", "status", "payout", "currency"] as const;

export const IMPORT_CSV_TEMPLATE = [
  "click_id,revenue,status,payout,currency,conversion_id",
  "click-abc,12.50,sale,9.00,USD,cv-1001",
  "click-def,25.00,sale,25.00,EUR,cv-1002",
  "click-ghi,-12.50,rejected,-9.00,USD,",
  "",
].join("\n");

/** 页面示例与“Load sample”按钮使用的可编辑样板（含正/负金额与币种）。 */
export const IMPORT_SAMPLE_TEXT = IMPORT_CSV_TEMPLATE.trim();

export interface ParsedImportText {
  headers: string[];
  data: string[][];
  delimiter: CsvDelimiter;
  headerless: boolean;
  mapping: ImportMapping;
}

/**
 * 解析粘贴文本：
 * - 自动识别 Tab（Excel 复制）、分号、逗号分隔；
 * - 首行包含已知列名（如 Click ID / Sub ID、Revenue）时视为表头；
 * - 否则按默认列顺序（click_id, revenue, status, payout, currency）当作数据行。
 */
export function parseImportText(text: string, t?: ImportPasteResolver): ParsedImportText {
  const source = text.replace(/^\uFEFF/, "");
  if (!source.trim()) throw new Error(pasteMessage(t, "empty", "Paste at least one row, or choose a CSV file."));
  const delimiter = detectCsvDelimiter(source);
  const rows = parseCsv(source, delimiter);
  if (rows.length === 0) throw new Error(pasteMessage(t, "noRows", "No rows found in pasted text."));
  const firstMapping = autoMap(rows[0]);
  const hasHeader = Object.keys(firstMapping).length > 0;
  if (hasHeader) {
    return {
      headers: rows[0],
      data: rows.slice(1),
      delimiter,
      headerless: false,
      mapping: firstMapping,
    };
  }
  const headers = [...PASTE_DEFAULT_HEADERS];
  return {
    headers,
    data: rows,
    delimiter,
    headerless: true,
    mapping: autoMap(headers),
  };
}

export function importTextNeedsHeaderError(parsed: ParsedImportText, t?: ImportPasteResolver): string | null {
  if (parsed.data.length === 0)
    return pasteMessage(t, "needsDataRow", "CSV needs a header row and at least one data row.");
  if (parsed.mapping.clickId == null || parsed.mapping.revenue == null) {
    return pasteMessage(
      t,
      "missingColumns",
      "Could not find Click ID (Sub ID) and Revenue columns. Use the header names from the sample.",
    );
  }
  return null;
}
