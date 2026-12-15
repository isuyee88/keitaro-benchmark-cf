// log-export.ts —— 日志全量导出（#494）：按当前检索条件跨页取回匹配行，而不是只导出屏幕上的这一页。
// 行数上限与导出内容字节上限同时生效：后者与服务端 /api/admin/exports 的 2 MB 硬上限一致，
// 超出即截断并在 UI 如实标注（不再只按行数估算字节，宽列导出不会被服务端 413 打回）。
import type { FilterRule } from "../../../shared/table-filters";
import { getToken } from "./auth";
import { fetchClicks, type ClickCursor, type ClickRow } from "./clicks";
import { fetchConversions, type ConversionCursor, type ConversionRow } from "./conversions";
import { CSV_EXPORT_MAX_ROWS } from "./csv";

/** 单次导出的行数上限（跨页累计）。 */
export const LOG_EXPORT_MAX_ROWS = CSV_EXPORT_MAX_ROWS;
const LOG_EXPORT_PAGE_SIZE = 200;

export interface LogExportResult<T> {
  rows: T[];
  /** 达到行数上限；未额外查询以断言还有更多行。 */
  truncated: boolean;
}

export interface LogExportArgs {
  sinceIso: string;
  untilIso?: string;
  contextSnapshotIso?: string;
  filters?: FilterRule[];
  /** #1538: the same server-side ID search (`q`) the log screen is showing. */
  idSearch?: string;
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
      idSearch: args.idSearch,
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
      idSearch: args.idSearch,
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

/** #1538: server streaming exports honor the same `q` filter, so the downloaded set matches the screen. */
export function serverClicksExportUrl(
  format: "csv" | "html",
  args: Pick<LogExportArgs, "sinceIso" | "untilIso" | "filters" | "idSearch">,
): string {
  const params = new URLSearchParams({ format, since_iso: args.sinceIso });
  if (args.untilIso) params.set("until_iso", args.untilIso);
  if (args.filters && args.filters.length > 0) params.set("filters", JSON.stringify(args.filters));
  if (args.idSearch) params.set("q", args.idSearch);
  return `/api/admin/clicks/export?${params}`;
}

/** #494：调用服务端游标分页流式导出端点（GET /api/admin/clicks/export?format=csv|html），突破客户端 5k 行限制（最高 100k 行）。 */
export async function downloadServerClicksExport(
  format: "csv" | "html",
  args: Pick<LogExportArgs, "sinceIso" | "untilIso" | "filters" | "idSearch">,
): Promise<void> {
  const token = getToken();
  const res = await fetch(serverClicksExportUrl(format, args), {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(`Server export failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `clicks-export.${format}`;
  a.click();
  URL.revokeObjectURL(url);
}
