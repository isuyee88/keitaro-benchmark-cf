/**
 * @module web/src/pages/trends/useTrendsColumns
 * Column visibility, ordering, and table column builder hook for the Trends page.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { displayReportMetric } from "../../../../shared/report-capabilities";
import { orderedColumns } from "../../lib/column-order";
import { loadColumnPreferences, saveColumnPreferences } from "../../lib/column-preferences";
import { DIM_LABEL, type Bucket, type Dim } from "../../lib/report";
import type { TrendMetricRow } from "../../lib/report-dimension";
import { useTableColumnOrder } from "../../lib/use-table-column-order";
import { COLUMN_PREFERENCES, DEFAULT_METRICS, METRICS } from "./constants";
import { buildTrendsTableColumns, type TrendLabels } from "./trendsHelpers";

/**
 * Manages persisted column visibility, drag-reorder state, and ReportGrid column definitions for Trends.
 */
export function useTrendsColumns(args: {
  groupDim: Dim | null;
  bucket: Bucket;
  labels: TrendLabels;
  conversionsAvailable: boolean;
}) {
  const { t } = useTranslation();
  const { groupDim, bucket, labels, conversionsAvailable } = args;
  const [visible, setVisible] = useState(() => loadColumnPreferences(COLUMN_PREFERENCES));
  const columns = useTableColumnOrder(
    "trends-table",
    ["day", ...METRICS.map((metric) => metric.key)],
    ["day", ...visible],
    ["day"],
  );
  const gridOrder = columns.order;
  const visibleKeys = gridOrder.filter((key) => visible.includes(key));
  const changeColumns = (keys: string[]) => {
    columns.preserve();
    setVisible(saveColumnPreferences(COLUMN_PREFERENCES, keys));
  };

  const shown = orderedColumns(METRICS, visibleKeys).map((metric) => ({
    ...metric,
    render: (row: TrendMetricRow) => displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row)),
  }));

  const tableColumns = buildTrendsTableColumns({
    groupDim,
    dimLabel: groupDim ? t(`report.dim.${groupDim}`, { defaultValue: DIM_LABEL[groupDim] }) : null,
    dayLabel: t("trends.day", { defaultValue: "Day" }),
    bucket,
    labels,
    shown,
    translateMetric: (key, fallback) => t(`trends.metric.${key}`, { defaultValue: fallback }),
  });

  return {
    visible,
    columns,
    gridOrder,
    visibleKeys,
    changeColumns,
    shown,
    tableColumns,
    tableOrder: groupDim ? ["dimValue", ...gridOrder] : gridOrder,
    resetColumns: () => {
      changeColumns(DEFAULT_METRICS);
      columns.reset(["day", ...DEFAULT_METRICS]);
    },
  };
}
