import React, { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Group, Menu, Skeleton, Stack } from "@mantine/core";
import {
  DataTable,
  useDataTableColumns,
  type DataTableColumn,
  type DataTableColumnToggle,
  type DataTableSortStatus,
} from "mantine-datatable";
import { L } from "../lib/ui-label";
import i18n from "../lib/i18n";
import { DialogDepth, dropdownZIndex } from "../lib/dialog-layer";
import { applyTableHeaderSemantics, type SortableColumn } from "../lib/table-header-semantics";

export type TcDataTableColumn<T> = DataTableColumn<T>;

interface TcDataTableProps<T> {
  rows: T[];
  columns: DataTableColumn<T>[];
  getKey: (row: T) => string;
  testId?: string;
  fetching?: boolean;
  emptyText: string;
  /**
   * Optional node replacing the default empty-state box. Pages whose e2e relies on a real table
   * `cell` role (or who must suppress the empty render on error/loading) can pass their own empty
   * content; the default keeps the shared centred-text box.
   */
  emptyState?: React.ReactNode;
  maxHeight?: string | number;
  /** Pin the first column (e.g. a frozen name column); defaults false like the native variants. */
  pinFirst?: boolean;
  /**
   * Optional initial client-side sort (asc/desc) applied on first render. Sorting is entirely a
   * client-side concern of this primitive: clicking a sortable header cycles asc -> desc -> none,
   * and rows are re-ordered in a stable useMemo over (rows, sortStatus). Omit to start unsorted.
   */
  initialSort?: { key: string; dir: "asc" | "desc" };
  rowClassName?: (record: T, index: number) => string | undefined;
  /**
   * Optional per-row extra DOM attributes, forwarded to mantine-datatable `customRowAttributes`
   * (landing on the rendered `<tr>`). Used to keep stable per-row `data-testid` hooks (e.g.
   * `ipdb-row-<id>`) so e2e can reach a whole row, not just a cell inside it.
   */
  getRowAttributes?: (record: T, index: number) => Record<string, unknown>;
  /**
   * #1148「自适应宽度」统一能力：开启 mantine-datatable 原生列宽拖拽并将列
   * 顺序/宽度/显隐持久化到 localStorage（需同时提供稳定的 `storeColumnsKey`）。
   * 与旗舰 MantineEntityList 的列宽自适应/持久化对齐，各调用页按需开启。
   */
  resizableColumns?: boolean;
  /** storeColumnsKey：持久化键（每个表的稳定唯一值）；开启 resizableColumns 时必填。 */
  storeColumnsKey?: string;
  /**
   * #1148「自定义列」统一能力：开启「列显隐切换」菜单，用 mantine-datatable
   * `useDataTableColumns` 把每列可见性持久化到 `columnToggleKey` localStorage。
   * 与旗舰 MantineEntityList 的自定义列体验对齐，各调用页按需开启。
   */
  columnToggleKey?: string;
}

/** Drill a (possibly dot-notation, e.g. "profile.name") accessor into a record. */
function getCellValue<T>(record: T, accessor: string | number | symbol): unknown {
  let value: unknown = record;
  for (const key of String(accessor).split(".")) {
    if (value == null) return value;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/**
 * Stable comparator for two **non-null** cells: numbers compare numerically, everything else uses
 * localeCompare. (`Array.prototype.sort` is stable — ES2019+ — so ties keep their input order.)
 */
function compareCells(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/**
 * Client-side sort over `rows`. A null sortStatus (or a column without usable data) returns the
 * rows untouched. null/undefined cells always sort last regardless of direction; non-null values
 * compare numerically (numbers) or via localeCompare (strings). Exported so unit tests can assert
 * asc/desc ordering without a DOM.
 */
export function sortRows<T>(rows: T[], sortStatus: DataTableSortStatus<T> | null): T[] {
  if (!sortStatus || sortStatus.columnAccessor == null) return rows;
  const accessor = sortStatus.columnAccessor;
  const dir = sortStatus.direction === "desc" ? -1 : 1;
  return [...rows].sort((x, y) => {
    const a = getCellValue(x, accessor);
    const b = getCellValue(y, accessor);
    if (a == null && b == null) return 0;
    if (a == null) return 1; // nulls last (both directions)
    if (b == null) return -1;
    return compareCells(a, b) * dir;
  });
}

/**
 * The sort-state transition invoked when a sortable column header is clicked: the active column
 * cycles none -> asc -> desc -> none, while switching to a different column starts a fresh asc.
 * Exported so unit tests can exercise the header-click transition without a DOM.
 */
export function nextSortStatus<T>(
  current: DataTableSortStatus<T> | null,
  clickedAccessor: string,
): DataTableSortStatus<T> | null {
  if (current && current.columnAccessor === clickedAccessor) {
    if (current.direction === "asc") return { columnAccessor: clickedAccessor, direction: "desc" };
    return null; // desc -> none
  }
  return { columnAccessor: clickedAccessor, direction: "asc" }; // none / new column -> asc
}

/** A consumer column is sortable unless explicitly opted out, missing a title/accessor, or an action column. */
export function isSortableColumn<T>(column: DataTableColumn<T>): boolean {
  return !(
    column.sortable === false ||
    column.accessor == null ||
    !column.title ||
    String(column.accessor).startsWith("__")
  );
}

/**
 * Decorate consumer columns with the primitive's defaults: optional resizable widths and the
 * loading skeleton render. Sorting is handled by the header button we render in `sortableColumns`
 * so `<th>` keeps `columnheader` semantics + `scope`/`aria-sort` instead of mantine-datatable
 * overwriting its role with `button` (see table-header-semantics.ts / #1542).
 */
function decorateColumns<T>(
  columns: DataTableColumn<T>[],
  skeletonActive: boolean,
  resizableColumns: boolean,
): DataTableColumn<T>[] {
  return columns.map((col) => {
    // #1148：自适应宽度/持久化——开启后每个有 accessor 的列可拖拽调宽，storeColumnsKey 持久化。
    const withResize = resizableColumns && col.accessor != null ? { ...col, resizable: true } : col;
    return skeletonActive
      ? { ...withResize, render: () => <Skeleton height={16} radius="sm" width="70%" /> }
      : withResize;
  });
}

/** #1148「自定义列」菜单：勾选切换列可见性（经 useDataTableColumns 持久化），独立组件保持 TcDataTable ≤80 行。 */
/**
 * #1545 F-COMP-01：列可见性勾选项规则。`useDataTableColumns` 把列的 `toggleable` 原样带出，
 * 未显式声明时为 undefined；此前菜单按 truthy 过滤导致只剩 “Reset columns”。
 * 这里把“未声明”视为可切换，仅显式 `toggleable: false` 的内部列不出现在菜单里。
 */
export function columnToggleOptions(columnsToggle: DataTableColumnToggle[]): DataTableColumnToggle[] {
  return columnsToggle.filter((toggle) => toggle.toggleable !== false);
}

function ColumnToggleMenu({
  columnsToggle,
  setColumnsToggle,
  resetColumnsToggle,
  columnTitles,
  testId,
}: {
  columnsToggle: DataTableColumnToggle[];
  setColumnsToggle: (toggle: DataTableColumnToggle[]) => void;
  resetColumnsToggle: () => void;
  columnTitles: Map<string, string>;
  testId?: string;
}) {
  const depth = useContext(DialogDepth);
  return (
    <Group justify="flex-end" mb={6}>
      {/* #1545：withinPortal 避免菜单在表格横向滚动容器内被裁剪；限高 + 内部滚动兜底 375/390 视口。 */}
      <Menu
        shadow="md"
        width={260}
        position="bottom-end"
        withinPortal
        closeOnItemClick={false}
        zIndex={dropdownZIndex(depth)}
      >
        <Menu.Target>
          <Button size="xs" variant="default" data-testid={`${testId ?? "datatable"}-columns-toggle`}>
            {L("Columns")}
          </Button>
        </Menu.Target>
        <Menu.Dropdown
          p="xs"
          data-testid={`${testId ?? "datatable"}-columns-menu`}
          style={{ maxHeight: "min(60dvh, calc(100dvh - 96px))", overflowY: "auto", overscrollBehavior: "contain" }}
        >
          <Stack gap={6}>
            {columnToggleOptions(columnsToggle).map((toggle) => (
              <Checkbox
                key={toggle.accessor}
                label={columnTitles.get(toggle.accessor) ?? toggle.accessor}
                checked={toggle.toggled}
                data-testid={`column-toggle-${toggle.accessor}`}
                onChange={(event) =>
                  setColumnsToggle(
                    columnsToggle.map((item) =>
                      item.accessor === toggle.accessor ? { ...item, toggled: event.currentTarget.checked } : item,
                    ),
                  )
                }
              />
            ))}
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              mt={4}
              onClick={resetColumnsToggle}
              data-testid={`${testId ?? "datatable"}-columns-reset`}
            >
              {L("Reset columns")}
            </Button>
          </Stack>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}

const SORT_ICONS = {
  sorted: (
    <svg
      data-sort-icon="sorted"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 19V5M12 5l-6 6M12 5l6 6" />
    </svg>
  ),
  unsorted: (
    <svg
      data-sort-icon="unsorted"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      opacity="0.45"
    >
      <path d="M7 15l5 5 5-5M7 9l5-5 5 5" />
    </svg>
  ),
};

const sortButtonStyle = (align?: "left" | "center" | "right"): React.CSSProperties => ({
  display: "inline-flex",
  alignItems: "center",
  justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start",
  gap: 4,
  width: "100%",
  minWidth: 0,
  padding: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  font: "inherit",
  fontWeight: "inherit",
  textAlign: align ?? "left",
  cursor: "pointer",
});

/**
 * 可排序列标题包装：th 保持 columnheader + scope/aria-sort；真实 button 承担排序点击与键盘操作。
 * 未排序时按钮可访问名仍是列标题（保持既有 `columnheader` 名称契约），激活排序后追加方向。
 */
function renderSortTitle<T>(
  column: DataTableColumn<T>,
  accessor: string,
  sortStatus: DataTableSortStatus<T> | null,
  testId: string | undefined,
  onSort: (accessor: string) => void,
) {
  const activeDirection = sortStatus && String(sortStatus.columnAccessor) === accessor ? sortStatus.direction : null;
  const labelText = typeof column.title === "string" ? column.title : accessor;
  const sortByLabel = i18n.t("ui.column.sortBy", { label: labelText, defaultValue: `Sort by ${labelText}` });
  const directionLabel =
    activeDirection === "asc"
      ? i18n.t("ui.column.sortAsc", { label: labelText, defaultValue: `Sort by ${labelText} (ascending)` })
      : activeDirection === "desc"
        ? i18n.t("ui.column.sortDesc", { label: labelText, defaultValue: `Sort by ${labelText} (descending)` })
        : null;
  return (
    <button
      type="button"
      data-testid={testId ? `${testId}-sort-${accessor}` : undefined}
      aria-label={directionLabel ?? undefined}
      title={directionLabel ?? sortByLabel}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onSort(accessor);
      }}
      style={sortButtonStyle(column.textAlign)}
    >
      {column.title}
      <span
        aria-hidden="true"
        style={{
          display: "inline-flex",
          flexShrink: 0,
          transform: activeDirection === "desc" ? "rotate(180deg)" : undefined,
        }}
      >
        {activeDirection ? SORT_ICONS.sorted : SORT_ICONS.unsorted}
      </span>
    </button>
  );
}

function withSortTitles<T>(
  columns: DataTableColumn<T>[],
  sortStatus: DataTableSortStatus<T> | null,
  testId: string | undefined,
  onSort: (accessor: string) => void,
): DataTableColumn<T>[] {
  return columns.map((column) => {
    // 库只应在 th 上保留 columnheader；排序触发改由 th 内的真实 button 承担。
    if (!isSortableColumn(column) || column.accessor == null) return { ...column, sortable: false };
    return {
      ...column,
      sortable: false,
      title: renderSortTitle(column, String(column.accessor), sortStatus, testId, onSort),
    };
  });
}

/** #1542：排序改由 th 内 button 触发后，经受支持的 tableRef 给真实 th 写 scope/aria-sort。 */
function useTableHeaderSemantics<T>(columns: DataTableColumn<T>[], sortStatus: DataTableSortStatus<T> | null) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const setTableRef = useCallback((node: HTMLTableElement | null) => {
    tableRef.current = node;
  }, []);
  const semanticColumns = useMemo<SortableColumn[]>(
    () =>
      columns
        .filter((column) => column.accessor != null)
        .map((column) => ({ key: String(column.accessor), sortable: isSortableColumn(column) })),
    [columns],
  );
  useLayoutEffect(() => {
    applyTableHeaderSemantics(
      tableRef.current,
      semanticColumns,
      sortStatus ? { key: String(sortStatus.columnAccessor), dir: sortStatus.direction } : null,
    );
  }, [semanticColumns, sortStatus]);
  return setTableRef;
}

function useColumnTitles<T>(columns: DataTableColumn<T>[]): Map<string, string> {
  return useMemo(() => {
    const map = new Map<string, string>();
    for (const column of columns) {
      const accessor = String(column.accessor);
      map.set(accessor, typeof column.title === "string" ? column.title : accessor);
    }
    return map;
  }, [columns]);
}

/**
 * TcDataTable (#676) —— the single table primitive so every page shares the same density, border,
 * hover, loading and empty-state defaults instead of each table setting its own. Consumers pass
 * their own `DataTableColumn[]` (use the standard renderers EntityRefLink / MetricCell / StatusBadge)
 * and this wrapper pins the table-level defaults.
 *
 * Every column with an accessor that is not explicitly `sortable: false` is made sortable; clicking
 * the header button cycles asc -> desc -> none and re-orders rows via `sortRows` (numbers numeric,
 * strings localeCompare, nulls last). Passing `sortable: false` on a column keeps it non-sortable,
 * and columns without an accessor are never sortable (there is no value key to compare).
 * Pseudo-operation columns whose accessor starts with `__` (e.g. `__actions`) are never sortable
 * either: they carry no row data to compare, and a false sort arrow would signal an action that does
 * not exist.
 */
// eslint-disable-next-line complexity -- 单一表格原语：按 opt-in 汇聚 sort/row-attrs/resizable/density 一簇能力，分支即独立能力入口
export default function TcDataTable<T>({
  rows,
  columns,
  getKey,
  testId,
  fetching = false,
  emptyText,
  emptyState,
  maxHeight,
  pinFirst = false,
  initialSort,
  rowClassName,
  getRowAttributes,
  resizableColumns = false,
  storeColumnsKey,
  columnToggleKey,
}: TcDataTableProps<T>) {
  const [sortStatus, setSortStatus] = useState<DataTableSortStatus<T> | null>(() =>
    initialSort ? { columnAccessor: initialSort.key, direction: initialSort.dir } : null,
  );

  // #1148「自定义列」：勾选即切换列可见性，经 useDataTableColumns 按 columnToggleKey 持久化。
  // key 未提供时行为与直接使用 columns 一致（hook 无条件调用，遵守钩子规则）。
  const { effectiveColumns, columnsToggle, setColumnsToggle, resetColumnsToggle } = useDataTableColumns<T>({
    key: columnToggleKey,
    columns,
  });
  const columnTitles = useColumnTitles(columns);

  const sortedRows = useMemo(() => sortRows<T>(rows, sortStatus), [rows, sortStatus]);
  const skeletonActive = Boolean(fetching && sortedRows.length === 0);
  const displayRows = skeletonActive
    ? Array.from({ length: 6 }, (_, idx) => ({ __skeletonId: `skel-${idx}` }) as unknown as T)
    : sortedRows;

  const setTableRef = useTableHeaderSemantics(effectiveColumns, sortStatus);
  const sortByAccessor = useCallback((accessor: string) => {
    setSortStatus((prev) => nextSortStatus(prev, accessor));
  }, []);

  const sortableColumns = useMemo(
    () =>
      withSortTitles(
        decorateColumns(effectiveColumns, skeletonActive, resizableColumns),
        sortStatus,
        testId,
        sortByAccessor,
      ),
    [effectiveColumns, skeletonActive, resizableColumns, sortStatus, testId, sortByAccessor],
  );

  return (
    <div data-testid={testId} className="tc-datatable" aria-busy={skeletonActive || undefined}>
      {columnToggleKey && !skeletonActive && (
        <ColumnToggleMenu
          columnsToggle={columnsToggle}
          setColumnsToggle={setColumnsToggle}
          resetColumnsToggle={resetColumnsToggle}
          columnTitles={columnTitles}
          testId={testId}
        />
      )}
      <DataTable<T>
        className="tc-datatable"
        idAccessor={skeletonActive ? ("__skeletonId" as unknown as (r: T) => string) : getKey}
        records={displayRows}
        columns={sortableColumns}
        withTableBorder
        highlightOnHover={!skeletonActive}
        verticalSpacing="sm"
        horizontalSpacing="md"
        loaderType="dots"
        fetching={Boolean(fetching && !skeletonActive)}
        emptyState={emptyState ?? <div className="py-16 text-center text-sm text-[var(--tc-muted)]">{emptyText}</div>}
        noRecordsText={emptyText}
        tableRef={setTableRef}
        scrollAreaProps={{ type: "auto", scrollbarSize: 10 }}
        {...(maxHeight ? { maxHeight } : {})}
        pinFirstColumn={pinFirst}
        {...(rowClassName ? { rowClassName } : {})}
        {...(getRowAttributes ? { customRowAttributes: getRowAttributes } : {})}
        {...(resizableColumns && storeColumnsKey ? { storeColumnsKey } : {})}
      />
    </div>
  );
}
