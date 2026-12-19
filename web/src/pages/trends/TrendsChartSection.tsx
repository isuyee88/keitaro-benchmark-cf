/**
 * @module web/src/pages/trends/TrendsChartSection
 * Renders DashboardChart for Trends in either dimension-grouped comparison mode or plain time-series mode.
 */
import { useTranslation } from "react-i18next";
import DashboardChart from "../../components/DashboardChart";
import type { ChartSeriesKey } from "../../lib/chart-model";
import type { Bucket, Dim, TimeSeriesPoint } from "../../lib/report";
import type { GroupMetricKey } from "./constants";

/**
 * Props for {@link TrendsChartSection}.
 */
export interface TrendsChartSectionProps {
  groupDim: Dim | null;
  since: string;
  until?: string;
  bucket: Bucket;
  conversionsAvailable: boolean;
  groupSeries: Array<{ id: string; name: string; points: TimeSeriesPoint[] }>;
  safeGroupMetric: GroupMetricKey;
  plainRows: TimeSeriesPoint[] | null;
  chartMetric: ChartSeriesKey | "all";
}

/**
 * Renders the Trends time-series or dimension-grouped chart with unified `all` series labels.
 */
export function TrendsChartSection({
  groupDim,
  since,
  until,
  bucket,
  conversionsAvailable,
  groupSeries,
  safeGroupMetric,
  plainRows,
  chartMetric,
}: TrendsChartSectionProps) {
  const { t } = useTranslation();
  const seriesLabels = {
    revenue: t("trends.metric.revenue", { defaultValue: "Revenue" }),
    profit: t("trends.metric.profit", { defaultValue: "Profit/Loss (all)" }),
    roi: t("trends.metric.roi", { defaultValue: "ROI (all)" }),
  };

  return (
    <div className="mt-[18px]">
      {groupDim ? (
        <DashboardChart
          points={[]}
          sinceIso={since}
          untilIso={until}
          bucket={bucket}
          height={250}
          conversionsAvailable={conversionsAvailable}
          groupSeries={groupSeries}
          groupMetricKey={safeGroupMetric}
          seriesLabels={seriesLabels}
        />
      ) : (
        <DashboardChart
          points={plainRows ?? []}
          sinceIso={since}
          untilIso={until}
          bucket={bucket}
          height={250}
          conversionsAvailable={conversionsAvailable}
          selectedMetric={chartMetric}
          seriesLabels={seriesLabels}
        />
      )}
    </div>
  );
}
