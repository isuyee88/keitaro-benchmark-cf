// log-export.ts —— 日志全量导出（#494）：按当前检索条件跨页取回匹配行，而不是只导出屏幕上的这一页。
// 行数上限与导出内容字节上限同时生效：后者与服务端 /api/admin/exports 的 2 MB 硬上限一致，
// 超出即截断并在 UI 如实标注（不再只按行数估算字节，宽列导出不会被服务端 413 打回）。
import type { FilterRule } from "../../../shared/table-filters";
import { fetchClicks, type ClickCursor, type ClickRow } from "./clicks";
import { fetchConversions, type ConversionCursor, type ConversionRow } from "./conversions";

/** 单次导出的行数上限（跨页累计）。 */
export const LOG_EXPORT_MAX_ROWS = 5000;
/** 与服务端 src/routes/exports.ts 的 MAX_CONTENT_BYTES 一致（2 MiB，按 UTF-8 字节）。 */
export const LOG_EXPORT_MAX_BYTES = 2 * 1024 * 1024;
const LOG_EXPORT_PAGE_SIZE = 200;

export interface LogExportResult<T> {
  rows: T[];
  /** 命中行数超过上限，只导出了前 N 行。 */
  truncated: boolean;
}

export interface LogExportArgs {
  sinceIso: string;
  untilIso?: string;
  contextSnapshotIso?: string;
  filters?: FilterRule[];
  /** 排序模式（服务端白名单键）：改用 OFFSET 分页，游标只对默认排序有效。 */
  sort?: string;
  order?: "asc" | "desc";
}

export async function collectClicksForExport(args: LogExportArgs): Promise<LogExportResult<ClickRow>> {
  const rows: ClickRow[] = [];
  let cursor: ClickCursor | undefined;
  for (;;) {
    const page = await fetchClicks({
      sinceIso: args.sinceIso,
      untilIso: args.untilIso,
      filters: args.filters,
      limit: LOG_EXPORT_PAGE_SIZE,
      ...(args.sort ? { sort: args.sort, order: args.order, offset: rows.length } : { cursor }),
    });
    rows.push(...page.rows);
    if (rows.length >= LOG_EXPORT_MAX_ROWS) {
      return { rows: rows.slice(0, LOG_EXPORT_MAX_ROWS), truncated: true };
    }
    if (args.sort) {
      if (!page.hasMore || page.rows.length === 0) return { rows, truncated: false };
      continue;
    }
    if (!page.nextBefore) return { rows, truncated: false };
    cursor = { before: page.nextBefore, beforeId: page.nextBeforeId ?? undefined };
  }
}

export async function collectConversionsForExport(args: LogExportArgs): Promise<LogExportResult<ConversionRow>> {
  const rows: ConversionRow[] = [];
  let cursor: ConversionCursor | undefined;
  // 第一页返回的快照时间贯穿后续页，避免导出过程中上下文快照漂移。
  let snapshot = args.contextSnapshotIso;
  for (;;) {
    const page = await fetchConversions({
      sinceIso: args.sinceIso,
      untilIso: args.untilIso,
      contextSnapshotIso: snapshot,
      filters: args.filters,
      limit: LOG_EXPORT_PAGE_SIZE,
      ...(args.sort ? { sort: args.sort, order: args.order, offset: rows.length } : { cursor }),
    });
    snapshot ??= page.contextSnapshotIso;
    rows.push(...page.rows);
    if (rows.length >= LOG_EXPORT_MAX_ROWS) {
      return { rows: rows.slice(0, LOG_EXPORT_MAX_ROWS), truncated: true };
    }
    if (args.sort) {
      if (page.rows.length < LOG_EXPORT_PAGE_SIZE) return { rows, truncated: false };
      continue;
    }
    if (!page.nextBefore) return { rows, truncated: false };
    cursor = { before: page.nextBefore, beforeId: page.nextBeforeId ?? undefined };
  }
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * 把已取回的行裁到服务端可接受的内容大小：按完整 CSV（含表头/引号转义）的 UTF-8 字节二分，
 * 保留能放下的最长前缀。返回与实际写盘内容一致的 rows 与 csv，避免"下载成功但历史记录 413"。
 */
export function fitCsvToByteLimit<T>(
  rows: T[],
  build: (rows: T[]) => string,
  maxBytes = LOG_EXPORT_MAX_BYTES,
): { rows: T[]; csv: string; trimmed: boolean } {
  const full = build(rows);
  if (utf8Bytes(full) <= maxBytes) return { rows, csv: full, trimmed: false };
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8Bytes(build(rows.slice(0, mid))) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return { rows: rows.slice(0, lo), csv: build(rows.slice(0, lo)), trimmed: true };
}

/** 导出结果的用户可见说明：截断必须说清楚（行数或字节上限），不能让人以为拿到了全部。 */
export function exportNote(result: LogExportResult<unknown>): string {
  if (result.truncated) {
    return `Exported ${result.rows.length.toLocaleString()} matching rows; the export stops at ${LOG_EXPORT_MAX_ROWS.toLocaleString()} rows or 2 MB. Narrow the date range or filters to export the rest.`;
  }
  return `Exported ${result.rows.length.toLocaleString()} matching row(s).`;
}
