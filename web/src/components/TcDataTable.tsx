import React from "react";
import { DataTable, type DataTableColumn } from "mantine-datatable";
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
}

/**
 * TcDataTable (#676) —— the single table primitive so every page shares the same density, border,
 * hover, loading and empty-state defaults instead of each table setting its own. Consumers pass
 * their own `DataTableColumn[]` (use the standard renderers EntityRefLink / MetricCell / StatusBadge)
 * and this wrapper pins the table-level defaults.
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
}: TcDataTableProps<T>) {
  return (
    <div data-testid={testId} className="tc-datatable">
      <TcMantineProvider>
        <DataTable<T>
          idAccessor={getKey}
          records={rows}
          columns={columns}
          withTableBorder
          highlightOnHover
          verticalSpacing="sm"
          horizontalSpacing="md"
          loaderType="dots"
          fetching={fetching}
          emptyState={emptyState ?? <div className="py-16 text-center text-sm text-[var(--tc-muted)]">{emptyText}</div>}
          noRecordsText={emptyText}
          {...(maxHeight ? { maxHeight } : {})}
          pinFirstColumn={pinFirst}
        />
      </TcMantineProvider>
    </div>
  );
}
