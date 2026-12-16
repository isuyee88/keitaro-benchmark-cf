/**
 * @module web/src/pages/maintenance/import-conversions/types
 * Shared types and upload size limits for the Import Conversions workflow.
 */

/**
 * Parsed CSV/TSV file or pasted table payload.
 */
export interface CsvFile {
  name: string;
  headers: string[];
  data: string[][];
}

/**
 * Active async operation state for validation or chunked import.
 */
export type ImportBusyState = "validate" | "import" | null;

/**
 * Most recent user-initiated result view mode.
 */
export type ImportViewMode = "import" | "validate" | null;

/** 上传护栏：10 MB / 50,000 行；超限拒绝解析，避免浏览器长时间串行请求。 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Maximum number of data rows permitted per file or paste. */
export const MAX_DATA_ROWS = 50_000;
