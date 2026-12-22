/**
 * @module web/src/components/ReportGrid
 * 报表数据表格组件，支持列排序、列拖拽重排、列宽拖拽/键盘调整与合计尾行。
 */
import { useMemo, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button, Table, UnstyledButton } from "@mantine/core";

import DragHandle from "./DragHandle";
import {
  completeColumnOrder,
  loadGridOrder,
  orderedColumns,
  reorderVisibleSlots,
  resolveGridOrder,
  saveGridOrder,
} from "../lib/column-order";
import {
  clampReportGridWidth,
  keyboardResizeWidths,
  REPORT_GRID_DEFAULT_COL_WIDTH,
  REPORT_GRID_MAX_COL_WIDTH,
  REPORT_GRID_MIN_COL_WIDTH,
  seedFrozenWidths,
} from "../lib/report-grid-resize";
import { useColumnReorder } from "../lib/use-column-reorder";
import { compareSortValues } from "../lib/sort-compare";

function loadGridWidths(storageKey?: string): Record<string, number> {
  if (!storageKey || typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(`tc:report-grid-widths:v1:${storageKey}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = clampReportGridWidth(v);
    }
    return out;
  } catch {
    return {};
  }
}

function saveGridWidths(storageKey: string | undefined, widths: Record<string, number>): void {
  if (!storageKey || typeof localStorage === "undefined") return;
  try {
    if (Object.keys(widths).length === 0) localStorage.removeItem(`tc:report-grid-widths:v1:${storageKey}`);
    else localStorage.setItem(`tc:report-grid-widths:v1:${storageKey}`, JSON.stringify(widths));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/** 报表网格单列定义。 */
export interface GridColumn<T> {
  key: string;
  label: string;
  align?: "left" | "right";
  width?: number;
  render: (row: T) => ReactNode;
  /**
   * #1148 排序：可选行值提取器。提供后该列表头渲染排序按钮（升/降/无 循环），
   * 客户端按传入行集合排序（数值数值比较、字符串 localeCompare、空值沉底）；
   * 传入全量 rows + page/pageSize 时排序作用于完整结果集，再截取当前页。
   * 不提供则列不可排序。排序不改变 columnheader 的可访问名（th 由 aria-label 显式决定）。
   */
  sortValue?: (row: T) => string | number | null | undefined;
}

/** 报表排序方向。 */
export type ReportSortDir = "asc" | "desc";

/** 报表当前排序状态。 */
export interface ReportSort {
  key: string;
  dir: ReportSortDir;
}

/** 排序比较器：数值数值比较、字符串 localeCompare、null/undefined/NaN 一律沉底。 */
export function cellValueCompare(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
  dir: ReportSortDir = "asc",
): number {
  return compareSortValues(a, b, dir);
}

/** 按列行值排序传入行集合（无 sort 或该列无 sortValue 时原序返回）。 */
export function sortedRowsBy<T>(rows: T[], sort: ReportSort | null, columns: GridColumn<T>[]): T[] {
  if (!sort) return rows;
  const column = columns.find((c) => c.key === sort.key);
  if (!column?.sortValue) return rows;
  return [...rows].sort((x, y) => compareSortValues(column.sortValue!(x), column.sortValue!(y), sort.dir));
}

/** 先对完整行集合排序，再截取当前页；无分页参数时返回完整排序结果。 */
export function sortedPageRows<T>(
  rows: T[],
  sort: ReportSort | null,
  columns: GridColumn<T>[],
  page?: number,
  pageSize?: number,
): T[] {
  const sorted = sortedRowsBy(rows, sort, columns);
  if (page == null || pageSize == null || pageSize <= 0) return sorted;
  return sorted.slice(page * pageSize, (page + 1) * pageSize);
}

/** #46：Σ 聚合尾行——cells 与列同序，随结果集联动。 */
export interface TotalsRow {
  cells: string[];
}

/** 渲染支持列排序、列序拖拽及列宽调整的报表表格。 */
export default function ReportGrid<T>({
  columns,
  rows,
  getKey,
  emptyText = "No data",
  testId,
  handle = true,
  totalsRow,
  emptyAction,
  onWidthsChange,
  storageKey,
  selectedOrder,
  onColumnOrderChange,
  columnOrder,
  page,
  pageSize,
  initialSort,
  onSortChange,
}: {
  columns: Array<GridColumn<T>>;
  rows: T[];
  getKey: (row: T) => string;
  emptyText?: string;
  testId?: string;
  /** Show a keyboard-accessible column-order handle as well as full-header dragging. */
  handle?: boolean;
  totalsRow?: TotalsRow;
  /** Optional action rendered in the settled-empty row (e.g. reset filters). */
  emptyAction?: { label: string; onClick: () => void; testId?: string };
  /** #64：宽度持久化回调——不传则按 storageKey/testId 持久化至 localStorage。 */
  onWidthsChange?: (widths: Record<string, number>) => void;
  /** Optional explicit localStorage key for persisting column widths (defaults to testId). */
  storageKey?: string;
  /** Selector-managed keys keep their relative order; structural columns can still move. */
  selectedOrder?: readonly string[];
  onColumnOrderChange?: (keys: string[]) => void;
  columnOrder?: readonly string[];
  /** 传入全量 rows 时由组件排序后按页切片；不传则直接渲染排序后的 rows。 */
  page?: number;
  pageSize?: number;
  /** Optional default sort applied on first render (e.g. Trends descending date). */
  initialSort?: ReportSort;
  /** 通知父组件排序变化（通常用于把页码重置到第一页）。 */
  onSortChange?: (sort: ReportSort | null) => void;
}) {
  const { t } = useTranslation();
  const effectiveWidthKey = storageKey ?? testId;
  const [order, setOrder] = useState<string[]>(() => loadGridOrder(testId));
  const orderedKeys = resolveGridOrder(
    columns.map((column) => column.key),
    columnOrder ?? order,
    selectedOrder,
  );
  const shownColumns = orderedColumns(columns, orderedKeys);
  const reorder = useColumnReorder(orderedKeys, (keys) => {
    const fullOrder = completeColumnOrder(
      columns.map((column) => column.key),
      columnOrder ?? order,
    );
    const next = reorderVisibleSlots(fullOrder, keys);
    setOrder(next);
    saveGridOrder(testId, next);
    onColumnOrderChange?.(next);
  });
  const [widths, setWidths] = useState<Record<string, number>>(() => loadGridWidths(effectiveWidthKey));
  const hasExplicitWidths = Object.keys(widths).length > 0 || shownColumns.some((c) => typeof c.width === "number");
  const colWidth = (c: GridColumn<T>) => widths[c.key] ?? c.width ?? REPORT_GRID_DEFAULT_COL_WIDTH;

  // #1148/#1537 排序：有 page/pageSize 时对完整 rows 排序后再切片，避免只排当前页。
  const [sort, setSort] = useState<ReportSort | null>(() => initialSort ?? null);
  const visibleRows = useMemo(
    () => sortedPageRows(rows, sort, columns, page, pageSize),
    [rows, sort, columns, page, pageSize],
  );
  const cycleSort = (key: string) => {
    const next: ReportSort | null =
      sort?.key !== key ? { key, dir: "asc" } : sort.dir === "asc" ? { key, dir: "desc" } : null;
    setSort(next);
    onSortChange?.(next);
  };
  const sortDirOf = (key: string): ReportSortDir | null => (sort?.key === key ? sort.dir : null);

  const applyWidths = (next: Record<string, number>) => {
    setWidths(next);
    saveGridWidths(effectiveWidthKey, next);
    onWidthsChange?.(next);
  };

  /** 读取表头当前实际渲染宽度（按 shownColumns 顺序）；键盘与指针调宽共用同一测量口径。 */
  const measureColumnWidths = (element: HTMLElement): number[] => {
    const th = element.closest("th") as HTMLElement | null;
    const table = th?.closest("table") as HTMLElement | null;
    if (!th || !table) return [];
    const ths = Array.from(table.querySelectorAll("thead th"));
    return shownColumns.map((_, i) => ths[i]?.getBoundingClientRect().width ?? 0);
  };

  /** #64：拖拽调宽——首次拖动时按当前实际宽度冻结全部列，之后仅改目标列（照 ObjectList 同交互口径）。 */
  const startResize = (key: string, e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.closest("th") as HTMLElement | null;
    if (!th) return;
    const seeded = seedFrozenWidths(shownColumns, measureColumnWidths(e.currentTarget), widths);
    const startX = e.clientX;
    const startW = seeded[key] ?? Math.round(th.getBoundingClientRect().width);
    const onMove = (ev: PointerEvent) => {
      const w = clampReportGridWidth(startW + ev.clientX - startX);
      applyWidths({ ...seeded, [key]: w });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="tc-report-scroll overflow-x-auto" data-testid={testId}>
      <Table className={`tc-table tc-report-table ${hasExplicitWidths ? "tc-table-fixed" : ""}`}>
        {hasExplicitWidths && (
          <colgroup>
            {shownColumns.map((c) => (
              <col key={c.key} style={{ width: colWidth(c) }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr data-column-order-group>
            {shownColumns.map((c, index) => {
              const dir = sortDirOf(c.key);
              const widthNow = widths[c.key] ?? c.width ?? REPORT_GRID_DEFAULT_COL_WIDTH;
              const ariaSort = c.sortValue
                ? dir === "asc"
                  ? "ascending"
                  : dir === "desc"
                    ? "descending"
                    : "none"
                : undefined;
              return (
                <th
                  key={c.key}
                  scope="col"
                  data-col-key={c.key}
                  aria-label={c.label}
                  aria-sort={ariaSort}
                  {...reorder.headerProps(c.key)}
                  className={`relative ${c.align === "right" ? "text-right" : ""} ${reorder.over === c.key ? "tc-th-drop" : ""}`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={`block min-w-0 flex-1 truncate ${c.align === "right" ? "ml-auto text-right" : ""}`}
                      title={c.label}
                    >
                      {c.label}
                    </span>
                    {c.sortValue && (
                      <UnstyledButton
                        type="button"
                        className="text-xs opacity-70 hover:opacity-100"
                        aria-label={
                          sortDirOf(c.key) === "asc"
                            ? t("ui.column.sortAsc", { label: c.label, defaultValue: `按 ${c.label} 升序排序` })
                            : sortDirOf(c.key) === "desc"
                              ? t("ui.column.sortDesc", { label: c.label, defaultValue: `按 ${c.label} 降序排序` })
                              : t("ui.column.sortBy", { label: c.label, defaultValue: `按 ${c.label} 排序` })
                        }
                        data-sort-state={sortDirOf(c.key) ?? "none"}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          cycleSort(c.key);
                        }}
                      >
                        <span aria-hidden>
                          {sortDirOf(c.key) === "asc" ? "▲" : sortDirOf(c.key) === "desc" ? "▼" : "⇅"}
                        </span>
                      </UnstyledButton>
                    )}
                    {handle && (
                      <UnstyledButton
                        type="button"
                        className="tc-drag-handle"
                        aria-label={t("ui.column.reorder", { label: c.label, defaultValue: `调整列序 ${c.label}` })}
                        title={t("common.dragHeaderToReorder", {
                          defaultValue: "Drag header to reorder; Alt+← / Alt+→",
                        })}
                        data-drag-key={c.key}
                        {...reorder.handleProps(c.key)}
                      >
                        <DragHandle />
                      </UnstyledButton>
                    )}
                  </span>
                  {/* #64：列宽拖拽手柄（与 ObjectList 同交互口径）。
                    #463：手柄 right:-3px 会伸出最后一列右缘，令容器凭空多出 3px 横滚；
                    末列不渲染手柄（末列宽度由容器决定，本就不需要拖拽）。 */}
                  {index < shownColumns.length - 1 && (
                    <span
                      role="separator"
                      tabIndex={0}
                      aria-orientation="vertical"
                      aria-label={t("ui.column.resize", { label: c.label, defaultValue: `调整列宽 ${c.label}` })}
                      aria-valuemin={REPORT_GRID_MIN_COL_WIDTH}
                      aria-valuemax={REPORT_GRID_MAX_COL_WIDTH}
                      aria-valuenow={widthNow}
                      aria-valuetext={`${widthNow}px`}
                      className="tc-col-resize"
                      data-testid={`col-resize-${c.key}`}
                      onPointerDown={(e) => startResize(c.key, e)}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const next = { ...widths };
                        delete next[c.key];
                        applyWidths(next);
                      }}
                      title={t("common.dragToResize", {
                        defaultValue: "Drag to resize · Double-click to auto-fit",
                      })}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                        e.preventDefault();
                        e.stopPropagation();
                        const delta = e.key === "ArrowRight" ? 16 : -16;
                        // #1537 follow-up / F-DASH-22：先按当前实际宽度冻结全部列，再仅调整目标列，
                        // 避免其他自动布局列被切到默认 120px；与指针拖拽共用 seedFrozenWidths 口径。
                        applyWidths(
                          keyboardResizeWidths(
                            shownColumns,
                            measureColumnWidths(e.currentTarget),
                            c.key,
                            delta,
                            widths,
                          ),
                        );
                      }}
                    />
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row) => (
            <tr key={getKey(row)}>
              {shownColumns.map((c) => (
                <td key={c.key} className={c.align === "right" ? "text-right tabular-nums" : ""}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="h-10 text-center text-[var(--tc-text-muted)]">
                {emptyText}
                {emptyAction && (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    className="ml-2"
                    data-testid={emptyAction.testId}
                    onClick={emptyAction.onClick}
                  >
                    {emptyAction.label}
                  </Button>
                )}
              </td>
            </tr>
          )}
          {totalsRow && rows.length > 0 && (
            <tr data-testid="report-totals">
              {shownColumns.map((column) => (
                <td
                  key={column.key}
                  className={column.align === "right" ? "text-right tabular-nums font-medium" : "font-medium"}
                >
                  {totalsRow.cells[columns.findIndex((candidate) => candidate.key === column.key)]}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </Table>
    </div>
  );
}
