import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import { orderedColumns, resolveGridOrder } from "../lib/column-order";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import FilterDialog from "../components/FilterDialog";
import Pagination from "../components/Pagination";
import ReportGrid from "../components/ReportGrid";
import DashboardChart from "../components/DashboardChart";
import { Icon } from "../components/icons";
import { csvCell } from "../lib/csv";
import { loadColumnPreferences, saveColumnPreferences } from "../lib/column-preferences";
import { downloadCsvAndRecord } from "../lib/exports";
import {
  bucketLabel,
  fetchTimeSeriesReportPage,
  reportFiltersToRules,
  reportRulesToFilters,
  fmtInt,
  fmtMoney,
  fmtPct,
  presetRange,
  RANGES,
  type Bucket,
  type TimeSeriesPoint,
  type ReportFilters,
} from "../lib/report";
import { useDisplayCurrency } from "../lib/display-currency";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import {
  CONVERSION_METRICS_NOTICE,
  displayReportMetric,
  hasConversionMetrics,
} from "../../../shared/report-capabilities";

type Segment = "Months" | "Weekdays" | "Days" | "Hours";

const SEGMENTS: Array<{ key: Segment; bucket: Bucket }> = [
  { key: "Months", bucket: "month" },
  { key: "Weekdays", bucket: "weekday" },
  { key: "Days", bucket: "day" },
  { key: "Hours", bucket: "hour" },
];

const METRICS = [
  { key: "clicks", label: "Clicks", render: (r: TimeSeriesPoint) => fmtInt(r.clicks) },
  { key: "uniques", label: "UC (global)", render: (r: TimeSeriesPoint) => fmtInt(r.uniques) },
  { key: "conversions", label: "Conv.", render: (r: TimeSeriesPoint) => fmtInt(r.conversions) },
  { key: "revenue", label: "Revenue", render: (r: TimeSeriesPoint) => fmtMoney(r.revenue) },
  { key: "cost", label: "Cost", render: (r: TimeSeriesPoint) => fmtMoney(r.cost) },
  { key: "profit", label: "Profit/Loss (all)", render: (r: TimeSeriesPoint) => fmtMoney(r.profit) },
  { key: "cr", label: "CR", render: (r: TimeSeriesPoint) => fmtPct(r.cr) },
  { key: "epc", label: "EPC (all)", render: (r: TimeSeriesPoint) => fmtMoney(r.epc) },
  { key: "roi", label: "ROI (all)", render: (r: TimeSeriesPoint) => fmtPct(r.roi) },
  { key: "payout", label: "Payout", render: (r: TimeSeriesPoint) => fmtMoney(r.payout) },
  { key: "sales", label: "Sales", render: (r: TimeSeriesPoint) => fmtInt(r.sales) },
  { key: "leads", label: "Leads", render: (r: TimeSeriesPoint) => fmtInt(r.leads) },
  { key: "rejected", label: "Rejected", render: (r: TimeSeriesPoint) => fmtInt(r.rejected) },
  { key: "cpc", label: "CPC", render: (r: TimeSeriesPoint) => fmtMoney(r.cpc) },
] as const;

type MetricKey = (typeof METRICS)[number]["key"];
const DEFAULT_METRICS: MetricKey[] = [
  "clicks",
  "uniques",
  "conversions",
  "revenue",
  "cost",
  "profit",
  "cr",
  "epc",
  "roi",
];

const COLUMN_PREFERENCES = {
  storageKey: "trends.columns.v1",
  defaultColumns: DEFAULT_METRICS,
  availableColumns: METRICS.map((column) => column.key),
};

export default function Trends() {
  useDisplayCurrency();
  const [segment, setSegment] = useState<Segment>("Days");
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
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
  const [params, setParams] = useSearchParams();
  const [dateValue, setDateValue] = useState<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
    if (custom) return { kind: "custom", range: custom };
    return { kind: "preset", key: presetRange(params.get("range")) ?? "30d" };
  });
  const [dateOpen, setDateOpen] = useState(false);
  const [filters, setFilters] = useState<ReportFilters>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const conf = SEGMENTS.find((s) => s.key === segment)!;
  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);

  useEffect(() => {
    const next = new URLSearchParams();
    if (dateValue.kind === "custom") {
      const values = customRangeToQueryValues(dateValue.range);
      next.set("since", values.since);
      next.set("until", values.until);
    } else if (dateValue.key !== "30d") {
      next.set("range", dateValue.key);
    }
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [dateValue, params, setParams]);

  const {
    data: report,
    error,
    isLoading,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["trends", conf.bucket, since, until, filters],
    queryFn: () => fetchTimeSeriesReportPage(conf.bucket, since, { metrics: true, untilIso: until, filters }),
  });

  const data = report?.rows ?? [];
  const pageRows = data.slice(page * pageSize, (page + 1) * pageSize);
  const conversionsAvailable = hasConversionMetrics([], filters) && report?.conversionMetricsAvailable !== false;
  const shown = orderedColumns(METRICS, visibleKeys).map((metric) => ({
    ...metric,
    render: (row: TimeSeriesPoint) => displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row)),
  }));

  const exportCsv = () => {
    const catalog = [
      { key: "day", label: "Day", render: (row: TimeSeriesPoint) => bucketLabel(row.bucket, conf.bucket) },
      ...shown,
    ];
    const columns = orderedColumns(
      catalog,
      resolveGridOrder(
        catalog.map((column) => column.key),
        gridOrder,
        visibleKeys,
      ),
    );
    const head = columns.map((column) => csvCell(column.label)).join(",");
    const body = data.map((row) => columns.map((column) => csvCell(String(column.render(row)))).join(","));
    downloadCsvAndRecord(`trends-${segment.toLowerCase()}.csv`, [head, ...body].join("\r\n"));
  };

  return (
    <section>
      <h1 className="sr-only">Trends</h1>
      <div className="flex items-center">
        <div className="tc-seg" role="group" aria-label="时间粒度">
          {SEGMENTS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={segment === s.key}
              onClick={() => {
                setSegment(s.key);
                setPage(0);
              }}
            >
              {s.key}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <button
              type="button"
              aria-label="时间范围"
              className="tc-select flex h-[36px] w-[190px] items-center justify-between px-3 text-left"
              aria-expanded={dateOpen}
              onClick={() => setDateOpen((open) => !open)}
            >
              <span className="truncate">
                {dateValue.kind === "custom"
                  ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
                  : RANGES.find((range) => range.key === dateValue.key)?.label}
              </span>
            </button>
            {dateOpen && <DateRange value={dateValue} onChange={setDateValue} onClose={() => setDateOpen(false)} />}
          </div>
          <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)}>
            Filters{Object.keys(filters).length > 0 ? ` (${Object.keys(filters).length})` : ""}
          </button>
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={() => void refetch()}>
            <Icon
              name="refresh"
              width={18}
              height={18}
              className={isFetching ? "animate-spin text-[var(--tc-text-muted)]" : "text-[var(--tc-text-muted)]"}
            />
          </button>
          <ColumnPicker
            columns={METRICS.map((m) => ({ key: m.key, label: m.label }))}
            visible={visibleKeys}
            onChange={changeColumns}
            onReorder={columns.reorder}
            onToggle={(key) =>
              changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key])
            }
            onReset={() => {
              changeColumns(DEFAULT_METRICS);
              columns.reset(["day", ...DEFAULT_METRICS]);
            }}
          />
        </div>
      </div>

      {filtersOpen && (
        <FilterDialog
          scope="report"
          value={reportFiltersToRules(filters)}
          onClose={() => setFiltersOpen(false)}
          onApply={(rules) => {
            setFilters(reportRulesToFilters(rules));
            setPage(0);
            setFiltersOpen(false);
          }}
        />
      )}

      {error && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Trends failed: {(error as Error).message}
        </p>
      )}

      {!conversionsAvailable && (
        <p role="status" className="mt-4 text-sm text-[var(--tc-muted)]">
          {CONVERSION_METRICS_NOTICE}
        </p>
      )}
      <div className="mt-[18px]">
        <DashboardChart
          points={data}
          sinceIso={since}
          untilIso={until}
          bucket={conf.bucket}
          height={250}
          conversionsAvailable={conversionsAvailable}
        />
      </div>

      <div className="mt-[25px]">
        {isLoading ? (
          <p className="py-6 text-sm text-[var(--tc-muted)]">Loading…</p>
        ) : (
          <ReportGrid
            rows={pageRows}
            getKey={(r) => r.bucket}
            testId="trends-table"
            handle
            columnOrder={gridOrder}
            onColumnOrderChange={columns.reorder}
            columns={[
              { key: "day", label: "Day", render: (r) => bucketLabel(r.bucket, conf.bucket) },
              ...shown.map((m) => ({
                key: m.key,
                label: m.label,
                align: "right" as const,
                render: m.render,
              })),
            ]}
          />
        )}
      </div>

      <Pagination
        pageSize={pageSize}
        onPageSize={(n) => {
          setPageSize(n);
          setPage(0);
        }}
        from={data.length === 0 ? 0 : page * pageSize + 1}
        to={Math.min(data.length, (page + 1) * pageSize)}
        total={data.length}
        hasPrev={page > 0}
        hasNext={(page + 1) * pageSize < data.length}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
        onNext={() => setPage((p) => p + 1)}
        onExport={exportCsv}
        exportDisabled={data.length === 0}
      />
    </section>
  );
}
