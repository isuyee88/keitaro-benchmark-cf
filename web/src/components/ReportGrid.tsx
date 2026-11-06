import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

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

/** #64：列宽约束与默认宽度（与 ObjectList 同交互口径）。 */
const MIN_COL_WIDTH = 60;
const MAX_COL_WIDTH = 600;
const DEFAULT_COL_WIDTH = 120;

export default function ReportGrid<T>({
  columns,
  rows,
  getKey,
  emptyText = "No data",
  testId,
  handle = false,
  totalsRow,
  onWidthsChange,
}: {
  columns: Array<GridColumn<T>>;
  rows: T[];
  getKey: (row: T) => string;
  emptyText?: string;
  testId?: string;
  /** 参考报表表头右侧的列拖拽手柄（当前仅视觉，拖拽排序见 M6.5）。 */
  handle?: boolean;
  totalsRow?: TotalsRow;
  /** #64：宽度持久化回调——不传则宽度仅随组件状态（CreateReport 现有列状态无 localStorage，随状态即可）。 */
  onWidthsChange?: (widths: Record<string, number>) => void;
}) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const hasWidths = Object.keys(widths).length > 0;
  const colWidth = (key: string) => widths[key] ?? DEFAULT_COL_WIDTH;

  const applyWidths = (next: Record<string, number>) => {
    setWidths(next);
    onWidthsChange?.(next);
  };

  /** #64：拖拽调宽——首次拖动时按当前实际宽度冻结全部列，之后仅改目标列（照 ObjectList 同交互口径）。 */
  const startResize = (key: string, e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.closest("th") as HTMLElement | null;
    const table = th?.closest("table") as HTMLElement | null;
    if (!th || !table) return;
    const ths = Array.from(table.querySelectorAll("thead th"));
    const seeded: Record<string, number> = {};
    columns.forEach((c, i) => {
      const w = ths[i]?.getBoundingClientRect().width ?? 0;
      if (w > 0) seeded[c.key] = Math.round(w);
    });
    const startX = e.clientX;
    const startW = seeded[key] ?? Math.round(th.getBoundingClientRect().width);
    const onMove = (ev: PointerEvent) => {
      const w = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(startW + ev.clientX - startX)));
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
    <div className="overflow-x-auto" data-testid={testId}>
      <table className={`tc-table ${hasWidths ? "tc-table-fixed" : ""}`}>
        {hasWidths && (
          <colgroup>
            {columns.map((c) => (
              <col key={c.key} style={{ width: colWidth(c.key) }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={`relative ${c.align === "right" ? "text-right" : ""}`}>
                <span className="flex items-center gap-2">
                  <span className={c.align === "right" ? "flex-1 text-right" : "flex-1"}>{c.label}</span>
                  {handle && <DragHandle />}
                </span>
                {/* #64：列宽拖拽手柄（与 ObjectList 同交互口径）。 */}
                <span
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`调整列宽 ${c.label}`}
                  className="tc-col-resize"
                  data-testid={`col-resize-${c.key}`}
                  onPointerDown={(e) => startResize(c.key, e)}
                />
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
                <td
                  key={columns[i]?.key ?? i}
                  className={columns[i]?.align === "right" ? "text-right tabular-nums font-medium" : "font-medium"}
                >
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
