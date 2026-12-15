// import-paste.ts —— 粘贴/文本 CSV·TSV 解析与可复制样板（Import conversions 页面）。
import { detectCsvDelimiter, parseCsv, type CsvDelimiter } from "./csv";
import { autoMap, type ImportMapping } from "./import-conversions";

/** 无表头粘贴的默认列顺序（行业常用：Conversion ID、Sub ID/Click ID、状态、收入、佣金、币种）。 */
export const PASTE_DEFAULT_HEADERS = ["conversion_id", "click_id", "status", "revenue", "payout", "currency"] as const;

export const IMPORT_CSV_TEMPLATE = [
  "conversion_id,click_id,status,revenue,payout,cost,currency",
  "cv-1001,click-abc,sale,12.50,9.00,0,USD",
  "cv-1002,click-def,sale,25.00,25.00,0,EUR",
  "cv-1003,click-ghi,rejected,-12.50,-9.00,0,USD",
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
 * - 首行能映射 Conversion ID + Click ID/Sub ID 时视为表头；
 * - 否则按默认列顺序（conversion_id, click_id, status, revenue, payout, currency）当作数据行。
 */
export function parseImportText(text: string): ParsedImportText {
  const source = text.replace(/^\uFEFF/, "");
  if (!source.trim()) throw new Error("Paste at least one row, or choose a CSV file.");
  const delimiter = detectCsvDelimiter(source);
  const rows = parseCsv(source, delimiter);
  if (rows.length === 0) throw new Error("No rows found in pasted text.");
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

export function importTextNeedsHeaderError(parsed: ParsedImportText): string | null {
  if (parsed.data.length === 0) return "CSV needs a header row and at least one data row.";
  if (parsed.mapping.conversionId == null || parsed.mapping.clickId == null) {
    return "Could not find Conversion ID and Click ID (Sub ID) columns. Use the header names from the sample.";
  }
  return null;
}
