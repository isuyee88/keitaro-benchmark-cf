/**
 * @module web/src/pages/create-report/useCreateReportQuery
 * React Query data fetching, column visibility/ordering, and metric projection hooks for CreateReport.
 */
import { useMemo, type Dispatch, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { rangeSinceIso, rangeUntilIso } from "../../components/DateRange";
import { orderedColumns } from "../../lib/column-order";
import { saveColumnPreferences } from "../../lib/column-preferences";
import { compileMetrics, fetchCustomMetrics } from "../../lib/custom-metrics";
import { fetchGroupedReportPages } from "../../lib/report";
import { REPORT_METRICS } from "../../lib/report-catalog";
import { useTableColumnOrder } from "../../lib/use-table-column-order";
import { displayReportMetric, hasConversionMetrics, isRumOnlyQuery } from "../../../../shared/report-capabilities";
import { catalogColumn, customColumn } from "./reportColumns";
import { COLUMN_PREFERENCES, REPORT_MAX_ROWS, REPORT_PAGE_LIMIT, type AppliedReportConfig } from "./types";

function useReportColumns(
  activeApplied: AppliedReportConfig | null,
  visible: string[],
  setVisible: Dispatch<SetStateAction<string[]>>,
) {
  const { t } = useTranslation();
  const customMetrics = useQuery({
    queryKey: ["custom-metrics"],
    queryFn: ({ signal }) => fetchCustomMetrics(signal),
    staleTime: 60_000,
  });
  const metrics = useMemo(
    () => [
      ...REPORT_METRICS.map((metric) => catalogColumn(metric, t)),
      ...compileMetrics(customMetrics.data ?? []).map(customColumn),
    ],
    [t, customMetrics.data],
  );
  const dimensionKeys = (activeApplied?.dims ?? []).map((dim) => `dim-${dim}`);
  const columns = useTableColumnOrder(
    "report-table",
    [...dimensionKeys, ...metrics.map((metric) => metric.key)],
    [...dimensionKeys, ...visible],
    dimensionKeys,
  );
  const gridOrder = columns.order;
  const visibleKeys = gridOrder.filter((key) => visible.includes(key));
  const changeColumns = (keys: string[]) => {
    columns.preserve();
    setVisible(saveColumnPreferences(COLUMN_PREFERENCES, keys));
  };
  return { metrics, dimensionKeys, columns, gridOrder, visibleKeys, changeColumns };
}

/**
 * Fetches grouped report pages and projects visible/RUM-filtered metric columns.
 */
export function useReportColumnsAndQuery(
  activeApplied: AppliedReportConfig | null,
  page: number,
  pageSize: number,
  visible: string[],
  setVisible: Dispatch<SetStateAction<string[]>>,
) {
  const colState = useReportColumns(activeApplied, visible, setVisible);
  const activeRumOnly = isRumOnlyQuery(activeApplied?.dims, activeApplied?.filters);
  const query = useQuery({
    queryKey: ["create-report", activeApplied],
    queryFn: ({ signal }) => {
      const now = Date.now();
      return fetchGroupedReportPages(activeApplied!.dims, rangeSinceIso(activeApplied!.dateRange, now), {
        signal,
        metrics: true,
        filters: activeApplied!.filters,
        untilIso: rangeUntilIso(activeApplied!.dateRange, now),
        maxRows: REPORT_MAX_ROWS,
        pageSize: REPORT_PAGE_LIMIT,
        timeBasis: activeApplied!.timeBasis,
      });
    },
    enabled: Boolean(activeApplied && activeApplied.dims.length > 0),
    retry: false,
  });
  const rows = query.data?.rows ?? [];
  const safePage = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const pageRows = rows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const conversionsAvailable =
    !activeRumOnly &&
    hasConversionMetrics(activeApplied?.dims, activeApplied?.filters) &&
    query.data?.conversionMetricsAvailable !== false;
  const shown = orderedColumns(colState.metrics, colState.visibleKeys).map((metric) => ({
    ...metric,
    text: (row: (typeof rows)[number]) =>
      displayReportMetric(metric.key, conversionsAvailable, () => metric.text(row), metric.ast, {
        rumOnly: activeRumOnly,
      }),
    render: (row: (typeof rows)[number]) =>
      displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row), metric.ast, {
        rumOnly: activeRumOnly,
      }),
  }));
  return { ...colState, activeRumOnly, query, rows, safePage, pageRows, conversionsAvailable, shown };
}
