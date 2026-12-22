/**
 * #64 / F-DASH-22：ReportGrid 列宽冻结、持久化与键盘调宽纯函数。
 *
 * 指针拖拽已在首次拖动时按当前实际宽度冻结全部列；键盘路径此前直接从默认 120px
 * 起步，导致一次 ArrowLeft/Right 后其他自动布局列全部跳到 120px。这里统一两条
 * 路径的「先按实际宽度冻结、再只改目标列」语义，供组件与单测共用。
 */
export const REPORT_GRID_MIN_COL_WIDTH = 60;
export const REPORT_GRID_MAX_COL_WIDTH = 600;
export const REPORT_GRID_DEFAULT_COL_WIDTH = 120;

export interface ResizableColumn {
  key: string;
  /** 列声明宽度（例如 checkbox 列 34px、操作列 88px）；未声明时回退默认宽度。 */
  width?: number;
}

export function clampReportGridWidth(width: number): number {
  if (!Number.isFinite(width)) return REPORT_GRID_DEFAULT_COL_WIDTH;
  return Math.round(Math.min(REPORT_GRID_MAX_COL_WIDTH, Math.max(REPORT_GRID_MIN_COL_WIDTH, width)));
}

export const gridWidthsStorageKey = (name: string) => `reportgrid.${name}.widths.v1`;

export function loadGridWidths(name?: string): Record<string, number> {
  if (!name) return {};
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(gridWidthsStorageKey(name)) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = clampReportGridWidth(v);
    }
    return out;
  } catch {
    return {};
  }
}

export function saveGridWidths(name: string | undefined, widths: Readonly<Record<string, number>>): void {
  if (!name) return;
  try {
    if (Object.keys(widths).length === 0) {
      localStorage.removeItem(gridWidthsStorageKey(name));
    } else {
      localStorage.setItem(gridWidthsStorageKey(name), JSON.stringify(widths));
    }
  } catch {
    /* Current view remains usable. */
  }
}

/** Lock body text selection and col-resize cursor during a pointer drag; returns a restore callback. */
export function lockColResizeCursor(): () => void {
  if (typeof document === "undefined" || !document.body) return () => {};
  const { style } = document.body;
  const prevUserSelect = style.userSelect;
  const prevCursor = style.cursor;
  style.userSelect = "none";
  style.cursor = "col-resize";
  return () => {
    style.userSelect = prevUserSelect;
    style.cursor = prevCursor;
  };
}

/**
 * 把全部可见列按当前实际渲染宽度冻结成显式宽度表。
 * 测量不到（0/NaN）的列依次回退：已有显式宽度 → 列声明宽度 → 默认 120px，
 * 保证冻结后不会因为缺少某一列而回退到与当前布局无关的默认值。
 */
export function seedFrozenWidths(
  columns: readonly ResizableColumn[],
  measuredWidths: ReadonlyArray<number | null | undefined>,
  current: Readonly<Record<string, number>> = {},
): Record<string, number> {
  const frozen: Record<string, number> = {};
  columns.forEach((column, index) => {
    const measured = measuredWidths[index];
    if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
      frozen[column.key] = Math.round(measured);
      return;
    }
    const existing = current[column.key];
    if (typeof existing === "number" && Number.isFinite(existing) && existing > 0) {
      frozen[column.key] = Math.round(existing);
      return;
    }
    frozen[column.key] = column.width ?? REPORT_GRID_DEFAULT_COL_WIDTH;
  });
  return frozen;
}

/**
 * 键盘 ArrowLeft/Right 调宽：先冻结全部列的实际宽度，再仅对目标列应用 ±delta。
 * 返回的全量宽度表交给 applyWidths，其他列保持冻结前尺寸不动。
 */
export function keyboardResizeWidths(
  columns: readonly ResizableColumn[],
  measuredWidths: ReadonlyArray<number | null | undefined>,
  key: string,
  delta: number,
  current: Readonly<Record<string, number>> = {},
): Record<string, number> {
  const frozen = seedFrozenWidths(columns, measuredWidths, current);
  const base = frozen[key] ?? REPORT_GRID_DEFAULT_COL_WIDTH;
  return { ...frozen, [key]: clampReportGridWidth(base + delta) };
}
