import React, { useMemo, useState } from "react";
import { DataTable, type DataTableColumn, type DataTableSortStatus } from "mantine-datatable";
import "mantine-datatable/styles.layer.css";
import TcMantineProvider from "./TcMantineProvider";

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

/**
 * TcDataTable (#676) —— the single table primitive so every page shares the same density, border,
 * hover, loading and empty-state defaults instead of each table setting its own. Consumers pass
 * their own `DataTableColumn[]` (use the standard renderers EntityRefLink / MetricCell / StatusBadge)
 * and this wrapper pins the table-level defaults.
 *
 * Every column with an accessor that is not explicitly `sortable: false` is made sortable; clicking
 * a header cycles asc -> desc -> none and re-orders rows via `sortRows` (numbers numeric, strings
 * localeCompare, nulls last). Passing `sortable: false` on a column keeps it non-sortable, and
 * columns without an accessor are never sortable (there is no value key to compare).
 */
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
}: TcDataTableProps<T>) {
  const [sortStatus, setSortStatus] = useState<DataTableSortStatus<T> | null>(() =>
    initialSort ? { columnAccessor: initialSort.key, direction: initialSort.dir } : null,
  );

  const sortedRows = useMemo(() => sortRows<T>(rows, sortStatus), [rows, sortStatus]);

  const sortableColumns = useMemo(
    () =>
      columns.map((col) =>
        col.sortable === false || col.accessor == null ? col : { ...col, sortable: true },
      ),
    [columns],
  );

  const handleSort = (next: DataTableSortStatus<T>) =>
    setSortStatus((prev) => nextSortStatus(prev, String(next.columnAccessor)));

  // mantine-datatable only wires header clicks when BOTH sortStatus + onSortStatusChange are passed
  // together (controlled mode), and its own toggle is two-state (asc<->desc). We control the cycle
  // ourselves in `handleSort` (asc -> desc -> none) and let the header click through every state, so
  // onSortStatusChange is always provided. The "none" state simply means we pass no sortStatus.
  const sortProps =
    sortStatus !== null
      ? { sortStatus, onSortStatusChange: handleSort }
      : { onSortStatusChange: handleSort };

  return (
    <div data-testid={testId} className="tc-datatable">
      <TcMantineProvider>
        <DataTable<T>
          idAccessor={getKey}
          records={sortedRows}
          columns={sortableColumns}
          withTableBorder
          highlightOnHover
          verticalSpacing="sm"
          horizontalSpacing="md"
          loaderType="dots"
          fetching={fetching}
          emptyState={
            emptyState ?? <div className="py-16 text-center text-sm text-[var(--tc-muted)]">{emptyText}</div>
          }
          noRecordsText={emptyText}
          {...(maxHeight ? { maxHeight } : {})}
          pinFirstColumn={pinFirst}
          sortIcons={{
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
          }}
          {...(sortProps as object)}
        />
      </TcMantineProvider>
    </div>
  );
}