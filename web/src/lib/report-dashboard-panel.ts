import { fmtInt, type ReportRow } from "./report";
import { dashboardPanelMetricValue, type DashboardPanelColumnKey, type DashboardPanelKey } from "./dashboard-state";

/** F-DASH-16：Dashboard 顶部区块只展示前 8 行；Σ 合计必须明确标注为部分合计。 */
export const DASHBOARD_PANEL_VISIBLE_ROWS = 8;

export interface DashboardPanelTotals {
  /** 与所选指标列同序的格式化合计值；非数值列留空。 */
  values: string[];
  /** 是否存在未纳入合计的展示截断行（rows.length > 8）。 */
  partial: boolean;
  visibleCount: number;
  totalCount: number;
}

/**
 * 计算 Dashboard 面板可见行合计（与表格所见前 8 行一致）并标注是否部分合计。
 * 合计口径只覆盖可见行，避免「表格只显示 8 行、Σ 却像全量」的误读；调用方按 partial
 * 渲染「Σ（部分）/Σ (partial)」标签。
 */
export function dashboardPanelTotals(
  dimension: DashboardPanelKey,
  selectedColumns: readonly DashboardPanelColumnKey[],
  rows: readonly Pick<ReportRow, DashboardPanelColumnKey>[],
): DashboardPanelTotals {
  const visibleRows = rows.slice(0, DASHBOARD_PANEL_VISIBLE_ROWS);
  const values = selectedColumns.map((column) => {
    const numericValues = visibleRows
      .map((row) => dashboardPanelMetricValue(dimension, column, row))
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return numericValues.length ? fmtInt(numericValues.reduce((sum, value) => sum + value, 0)) : "";
  });
  return {
    values,
    partial: rows.length > DASHBOARD_PANEL_VISIBLE_ROWS,
    visibleCount: visibleRows.length,
    totalCount: rows.length,
  };
}
