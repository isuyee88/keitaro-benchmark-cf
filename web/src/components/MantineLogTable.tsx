/**
 * @module web/src/components/MantineLogTable
 * Shared Mantine DataTable wrapper for Clicks and Conversions logs with column sorting, resizing, and reordering.
 */
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Skeleton, UnstyledButton } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { DataTable, type DataTableColumn } from "mantine-datatable";

import "./MantineLogTable.css";

import DragHandle from "./DragHandle";
import { useColumnReorder } from "../lib/use-column-reorder";
import { applyHeaderSemantics } from "../lib/table-header-semantics";

const DEFAULT_WIDTH = 140;

/** Column definition for {@link MantineLogTable}. */
export interface MantineLogColumn<T> {
  key: string;
  label: string;
  width?: number;
  align?: "left" | "right";
  sortable?: boolean;
  missing?: boolean;
  /** 单元格自身已渲染交互内容（如实体链接）时，首列不再包一层详情按钮，避免 button>a 嵌套。 */
  interactive?: boolean;
  render: (row: T) => ReactNode;
}

/** Props for {@link MantineLogTable}. */
export interface MantineLogTableProps<T> {
  tableId: string;
  columns: MantineLogColumn<T>[];
  rows: T[];
  getKey: (row: T) => string;
  order: readonly string[];
  widths: Record<string, number>;
  onOrderChange: (keys: string[]) => void;
  onWidthsChange: (widths: Record<string, number>) => void;
  sort?: { key: string; dir: "asc" | "desc" } | null;
  onSort?: (key: string) => void;
  onRowClick?: (event: MouseEvent<HTMLTableRowElement>, row: T) => void;
  firstColumnDetail?: {
    open: (row: T) => void;
    disabled: boolean;
    label: (row: T) => string;
  };
  loading?: boolean;
  emptyText: string;
  pinFirst?: boolean;
}

/** Data table component for log views with sortable, resizable, and reorderable columns. */
export default function MantineLogTable<T>({
  tableId,
  columns,
  rows,
  getKey,
  order,
  widths,
  onOrderChange,
  onWidthsChange,
  sort,
  onSort,
  onRowClick,
  firstColumnDetail,
  loading = false,
  emptyText,
  pinFirst = true,
}: MantineLogTableProps<T>) {
  const { t } = useTranslation();
  const narrow = useMediaQuery("(max-width: 48em)") ?? false;
  const reorder = useColumnReorder(order, onOrderChange);
  // DataTable caches measured column widths after mount; remount once a drag ends.
  const [widthVersion, setWidthVersion] = useState(0);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const setTableRef = useCallback((node: HTMLTableElement | null) => {
    tableRef.current = node;
  }, []);

  const startResize = (key: string, event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const th = event.currentTarget.closest("th") as HTMLElement | null;
    if (!th) return;
    const startX = event.clientX;
    const startWidth = widths[key] ?? columns.find((column) => column.key === key)?.width ?? DEFAULT_WIDTH;
    let latest = Math.round(startWidth);
    let rafId = 0;
    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.round(Math.min(600, Math.max(60, startWidth + moveEvent.clientX - startX)));
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        onWidthsChange({ ...widths, [key]: latest });
      });
    };
    const onUp = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      onWidthsChange({ ...widths, [key]: latest });
      setWidthVersion((current) => current + 1);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const skeletonActive = loading && rows.length === 0;
  const skeletonRows = skeletonActive
    ? Array.from({ length: 8 }, (_, idx) => ({ __skeletonId: `skel-${idx}` }) as unknown as T)
    : rows;
  const firstKey = columns[0]?.key;
  const dataColumns: DataTableColumn<T>[] = columns.map((column, index) => {
    return {
      accessor: column.key,
      title: (
        <span className="tc-log-col" data-col-key={column.key} {...reorder.headerProps(column.key)}>
          {column.sortable ? (
            <UnstyledButton
              type="button"
              className="tc-log-sort"
              aria-label={
                sort?.key === column.key
                  ? sort.dir === "asc"
                    ? t("ui.column.sortAsc", {
                        label: column.label,
                        defaultValue: `Sort by ${column.label} (ascending)`,
                      })
                    : t("ui.column.sortDesc", {
                        label: column.label,
                        defaultValue: `Sort by ${column.label} (descending)`,
                      })
                  : t("ui.column.sortBy", { label: column.label, defaultValue: `Sort by ${column.label}` })
              }
              onClick={() => onSort?.(column.key)}
            >
              {column.label}
              {sort?.key === column.key ? (
                <span className="tc-log-sort-mark" aria-hidden="true">
                  {sort.dir === "asc" ? "▲" : "▼"}
                </span>
              ) : null}
            </UnstyledButton>
          ) : (
            <span>{column.label}</span>
          )}
          <UnstyledButton
            type="button"
            className="tc-drag-handle"
            aria-label={t("ui.column.reorder", { label: column.label, defaultValue: `Reorder ${column.label}` })}
            title={t("common.dragHeaderToReorder", { defaultValue: "Drag header to reorder; Alt+← / Alt+→" })}
            {...reorder.handleProps(column.key)}
          >
            <DragHandle />
          </UnstyledButton>
          {index < columns.length - 1 && (
            <span
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={t("ui.column.resize", { label: column.label, defaultValue: `Resize ${column.label}` })}
              aria-valuemin={60}
              aria-valuemax={600}
              aria-valuenow={widths[column.key] ?? column.width ?? DEFAULT_WIDTH}
              className="tc-col-resize"
              data-testid={`col-resize-${column.key}`}
              onPointerDown={(event) => startResize(column.key, event)}
              onDoubleClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const next = { ...widths };
                delete next[column.key];
                onWidthsChange(next);
                setWidthVersion((current) => current + 1);
              }}
              title={t("common.dragToResize", { defaultValue: "Drag to resize · Double-click to auto-fit" })}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                event.stopPropagation();
                const delta = event.key === "ArrowRight" ? 16 : -16;
                const currentW = widths[column.key] ?? column.width ?? DEFAULT_WIDTH;
                const next = Math.round(Math.min(600, Math.max(60, currentW + delta)));
                // widths 是受控 prop（父组件经 onWidthsChange 回写），非本地 state；
                // 键盘单步等价于一次完整的指针拖拽起止，同步 bump widthVersion 让
                // DataTable 重新测量列宽（与 startResize 的 onUp 行为一致，见上方 82 行）。
                onWidthsChange({ ...widths, [column.key]: next });
                setWidthVersion((current) => current + 1);
              }}
            />
          )}
        </span>
      ),
      width: widths[column.key] ?? column.width ?? DEFAULT_WIDTH,
      textAlign: column.align === "right" ? "right" : undefined,
      cellsClassName: column.align === "right" ? "tabular-nums" : undefined,
      sortable: false,
      resizable: false,
      pinned: pinFirst && !narrow && column.key === firstKey ? "left" : undefined,
      render: (row) => {
        if (skeletonActive) {
          return <Skeleton height={16} radius="sm" width={index === 0 ? "80%" : "65%"} />;
        }
        const content = column.render(row);
        if (column.key !== firstKey || !firstColumnDetail) return content;
        // 首列是实体链接等自带交互内容的列：保留单一交互入口（链接/按钮本身）；
        // 行详情改由行级 Enter/Space 触发（见下方 customRowAttributes），DOM 不再出现 button>a。
        if (column.interactive) return content;
        return (
          <UnstyledButton
            type="button"
            data-log-detail
            className="tc-link max-w-full truncate text-left"
            aria-label={firstColumnDetail.label(row)}
            disabled={firstColumnDetail.disabled}
            onClick={() => firstColumnDetail.open(row)}
          >
            {content}
          </UnstyledButton>
        );
      },
    };
  });

  // F-LOG-05 / F-CROSS-10：mantine-datatable 不消费列上的 customAttributes，也不会给 th 输出
  // scope/aria-sort；通过受支持的 tableRef 在真实表头节点写入语义属性（排序方向实时跟随 sort）。
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const columnsByKey = new Map(columns.map((column) => [column.key, column]));
    table.querySelectorAll<HTMLTableCellElement>("thead th").forEach((th) => {
      const key = th.querySelector<HTMLElement>("[data-col-key]")?.dataset.colKey;
      const column = key ? columnsByKey.get(key) : undefined;
      if (column) applyHeaderSemantics(th, column, sort);
    });
  }, [columns, sort, widthVersion]);

  const interactiveFirst =
    Boolean(firstColumnDetail) && Boolean(firstKey) && columns[0]?.key === firstKey && Boolean(columns[0]?.interactive);
  const detail = firstColumnDetail;

  return (
    <div
      data-column-order-group
      data-testid={tableId}
      aria-busy={skeletonActive || undefined}
      onClickCapture={reorder.onClickCapture}
    >
      {skeletonActive && <span className="sr-only">{emptyText}</span>}
      <DataTable<T>
        key={widthVersion}
        className="tc-log-table"
        idAccessor={skeletonActive ? ("__skeletonId" as unknown as (r: T) => string) : getKey}
        records={skeletonRows}
        columns={dataColumns}
        withTableBorder={false}
        highlightOnHover={!skeletonActive}
        minHeight={narrow ? 280 : 420}
        maxHeight={narrow ? undefined : "calc(100dvh - 220px)"}
        fetching={loading && !skeletonActive}
        customLoader={<div className="py-24 text-center text-sm text-[var(--tc-text-muted)]">{emptyText}</div>}
        emptyState={<div className="py-24 text-center text-sm text-[var(--tc-text-muted)]">{emptyText}</div>}
        noRecordsText={emptyText}
        tableRef={setTableRef}
        scrollAreaProps={{ type: "auto", scrollbarSize: 10 }}
        customRowAttributes={
          interactiveFirst && detail && !skeletonActive
            ? (record) => ({
                tabIndex: detail.disabled ? undefined : 0,
                onKeyDown: (event: ReactKeyboardEvent<HTMLTableRowElement>) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  if (!detail.disabled) detail.open(record);
                },
              })
            : undefined
        }
        onRowClick={
          !skeletonActive && onRowClick
            ? ({ event, record }) => onRowClick(event as MouseEvent<HTMLTableRowElement>, record)
            : undefined
        }
      />
    </div>
  );
}
