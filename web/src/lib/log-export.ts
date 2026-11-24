// log-export.ts —— 日志全量导出（#494）：按当前检索条件跨页取回匹配行，而不是只导出屏幕上的这一页。
// 上限与对象列表的 EXPORT_MAX_ROWS 一致（服务端单条导出内容上限 2 MB）；超出即截断并在 UI 如实标注。
import type { FilterRule } from "../../../shared/table-filters";
import { fetchClicks, type ClickCursor, type ClickRow } from "./clicks";
import { fetchConversions, type ConversionCursor, type ConversionRow } from "./conversions";

/** 与服务端 /api/admin/exports 的 2 MB 内容上限匹配的安全行数。 */
export const LOG_EXPORT_MAX_ROWS = 5000;
const LOG_EXPORT_PAGE_SIZE = 200;

export interface LogExportResult<T> {
  rows: T[];
  /** 命中行数超过上限，只导出了前 N 行。 */
  truncated: boolean;
}

export interface LogExportArgs {
  sinceIso: string;
  untilIso?: string;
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
  let snapshot: string | undefined;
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

/** 导出结果的用户可见说明：截断必须说清楚，不能让人以为拿到了全部。 */
export function exportNote(result: LogExportResult<unknown>): string {
  if (result.truncated) {
    return `Exported the first ${LOG_EXPORT_MAX_ROWS.toLocaleString()} matching rows. Narrow the date range or filters to export the rest.`;
  }
  return `Exported ${result.rows.length.toLocaleString()} matching row(s).`;
}