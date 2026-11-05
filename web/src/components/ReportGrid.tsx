import type { ReactNode } from "react";

import DragHandle from "./DragHandle";

export interface GridColumn<T> {
  key: string;
  label: string;
  align?: "left" | "right";
  render: (row: T) => ReactNode;
}

/** #46：Σ 聚合尾行——cells 与列同序，随结果集联动。 */
export interface TotalsRow {
  cells: string[];
}

export default function ReportGrid<T>({
  columns,
  rows,
  getKey,
  emptyText = "No data",
  testId,
  handle = false,
  totalsRow,
}: {
  columns: Array<GridColumn<T>>;
  rows: T[];
  getKey: (row: T) => string;
  emptyText?: string;
  testId?: string;
  /** 参考报表表头右侧的列拖拽手柄（当前仅视觉，拖拽排序见 M6.5）。 */
  handle?: boolean;
  totalsRow?: TotalsRow;
}) {
  return (
    <div className="overflow-x-auto" data-testid={testId}>
      <table className="tc-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.align === "right" ? "text-right" : ""}>
                <span className="flex items-center gap-2">
                  <span className={c.align === "right" ? "flex-1 text-right" : "flex-1"}>{c.label}</span>
                  {handle && <DragHandle />}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={getKey(row)}>
              {columns.map((c) => (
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
              </td>
            </tr>
          )}
          {totalsRow && rows.length > 0 && (
            <tr data-testid="report-totals">
              {totalsRow.cells.map((cell, i) => (
                <td key={columns[i]?.key ?? i} className={columns[i]?.align === "right" ? "text-right tabular-nums font-medium" : "font-medium"}>
                  {cell}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
