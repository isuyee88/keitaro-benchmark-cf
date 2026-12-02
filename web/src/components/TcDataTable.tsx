import React from "react";
import { DataTable, type DataTableColumn, type DataTableProps } from "mantine-datatable";
import "mantine-datatable/styles.layer.css";

export type TcDataTableColumn<T> = DataTableColumn<T>;

interface TcDataTableProps<T> {
  rows: T[];
  columns: DataTableColumn<T>[];
  getKey: (row: T) => string;
  testId?: string;
  fetching?: boolean;
  emptyText: string;
  maxHeight?: string | number;
  /** Pin the first column (e.g. a frozen name column); defaults false like the native variants. */
  pinFirst?: boolean;
  /** Optional custom <tr> renderer (e.g. to add per-row data-testid); forwarded to DataTable. */
  rowFactory?: DataTableProps<T>["rowFactory"];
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
  maxHeight,
  pinFirst = false,
  rowFactory,
}: TcDataTableProps<T>) {
  return (
    <div data-testid={testId} className="tc-datatable">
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
        emptyState={<div className="py-16 text-center text-sm text-[var(--tc-muted)]">{emptyText}</div>}
        noRecordsText={emptyText}
        {...(maxHeight ? { maxHeight } : {})}
        pinFirstColumn={pinFirst}
        rowFactory={rowFactory}
      />
    </div>
  );
}