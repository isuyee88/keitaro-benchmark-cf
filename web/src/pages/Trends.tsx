import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import QueryErrorNotice from "../components/QueryErrorNotice";
import { useSearchParams } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import { orderedColumns, resolveGridOrder } from "../lib/column-order";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import FilterDialog from "../components/FilterDialog";
import MantinePager from "../components/MantinePager";
import TcMantineProvider from "../components/TcMantineProvider";
import ReportGrid from "../components/ReportGrid";
import DashboardChart from "../components/DashboardChart";
import { Icon } from "../components/icons";
import { csvCell } from "../lib/csv";
import { loadColumnPreferences, saveColumnPreferences } from "../lib/column-preferences";
import { downloadRowsCsvAndRecord } from "../lib/exports";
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
} from "../lib/report";
import { useDisplayCurrency } from "../lib/display-currency";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
// #141：分组粒度与筛选入 URL（日期键沿用 range/since/until，由本页管理）。
import { parseTrendsQuery, trendsQueryParams, type TrendsUrlState } from "../lib/report-url-state";
import { REPORT_COST_PRECISION } from "../lib/chart-tooltip";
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
  // #347 P0：本列数据是 campaign 层判重（AE d1 聚合），旧标签 "UC (global)" 名不副实——
  // global 层为 Phase 2（GLOBAL_UNIQUE_DO）落地前的误标，先修正为实际口径。
  { key: "uniques", label: "UC (campaign)", render: (r: TimeSeriesPoint) => fmtInt(r.uniques) },
  { key: "conversions", label: "Conv.", render: (r: TimeSeriesPoint) => fmtInt(r.conversions) },
  { key: "revenue", label: "Revenue", render: (r: TimeSeriesPoint) => fmtMoney(r.revenue) },
  { key: "cost", label: "Cost", render: (r: TimeSeriesPoint) => fmtMoney(r.cost, REPORT_COST_PRECISION) },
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
  const { t } = useTranslation();
  useDisplayCurrency();
  const [params, setParams] = useSearchParams();
  // #141：URL 是唯一事实源——parse 派生粒度/筛选/日期，后退/前进自然恢复，避免镜像 state 漂移。
  const queryState = useMemo(() => parseTrendsQuery(params), [params]);
  const segmentKey = queryState.segmentKey;
  const filters = queryState.filters;
  const dateValue: DateRangeValue = useMemo(() => {
    const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
    if (custom) return { kind: "custom", range: custom };
    return { kind: "preset", key: presetRange(params.get("range")) ?? "30d" };
  }, [params]);
  const [pageSize, setPageSize] = useState(25);
  const [pageState, setPageState] = useState<{ signature: string; page: number }>({ signature: "", page: 0 });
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
  const [dateOpen, setDateOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // URL 里存小写键；映射回 UI 的 Segment（大小写不同），未知值回落 Days。
  const segment = SEGMENTS.find((s) => s.key.toLowerCase() === segmentKey)?.key ?? "Days";
  const conf = SEGMENTS.find((s) => s.key === segment)!;
  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);

  // #141/C01：页码从稳定查询签名派生（内容序列化，不随 filters 对象引用/URL 规范化变化）。
  // #141/E12/E13：筛选键序不影响查询语义——按名排序后再序列化；等价键序 URL（back/forward/规范化）
  // 不构成新签名、第 2 页保持；真实日期/粒度/筛选值变化仍生成新签名并回首页。
  const stableFilters = Object.fromEntries(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));
  const querySignature = `${segmentKey}|${since}|${until}|${JSON.stringify(stableFilters)}`;
  // #141/C01：切换实际查询时在渲染期清掉旧页（React 官方「state 随 props/签名调整」模式，非 effect → 无
  // set-state-in-effect）；等价 URL/规范化不改变签名则保持当前页，同一查询仍可合法翻页；返回旧签名时
  // 不再复活旧第 2 页。
  const [prevSignature, setPrevSignature] = useState(querySignature);
  if (prevSignature !== querySignature) {
    setPrevSignature(querySignature);
    setPageState({ signature: querySignature, page: 0 });
  }
  const page = pageState.signature === querySignature ? pageState.page : 0;
  const changePage = (next: number) => setPageState({ signature: querySignature, page: Math.max(0, next) });

  // 日期键序列化：custom → since/until；预设且非默认 30d → range；默认省略。
  const applyDateParams = (target: URLSearchParams, value: DateRangeValue) => {
    target.delete("range");
    target.delete("since");
    target.delete("until");
    if (value.kind === "custom") {
      const values = customRangeToQueryValues(value.range);
      target.set("since", values.since);
      target.set("until", values.until);
    } else if (value.key !== "30d") {
      target.set("range", value.key);
    }
  };

  // 用户操作走 push（后退回到上一操作状态），规范化走 replace（不堆积历史）。
  const updateQuery = (patch: Partial<TrendsUrlState & { dateValue: DateRangeValue }>) => {
    const current = new URLSearchParams(window.location.search);
    const nextSegment = patch.segmentKey ?? segmentKey;
    const nextFilters = patch.filters ?? filters;
    const next = trendsQueryParams(current, { segmentKey: nextSegment, filters: nextFilters });
    applyDateParams(next, patch.dateValue ?? dateValue);
    setParams(next);
  };

  // 规范化非法/缺失的自有键（对齐 Dashboard 的 canonical 化语义）。
  useEffect(() => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = trendsQueryParams(params, { segmentKey, filters });
    applyDateParams(canonical, dateValue);
    if (canonical.toString() !== params.toString()) setParams(canonical, { replace: true });
  }, [params, segmentKey, filters, dateValue, setParams]);

  const {
    data: report,
    error,
    isLoading,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["trends", conf.bucket, since, until, filters],
    queryFn: ({ signal }) =>
      fetchTimeSeriesReportPage(conf.bucket, since, { metrics: true, untilIso: until, filters, signal }),
    retry: false,
  });

  const data = report?.rows ?? [];
  // #141/C01：页码按真实行数收敛（safePage），非零结果 from/to 恒满足 1 ≤ from ≤ to ≤ total，0 行为 0–0。
  const maxPageIndex = Math.max(0, Math.ceil(data.length / pageSize) - 1);
  const safePage = Math.min(page, maxPageIndex);
  const pageRows = data.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const conversionsAvailable = hasConversionMetrics([], filters) && report?.conversionMetricsAvailable !== false;
  const shown = orderedColumns(METRICS, visibleKeys).map((metric) => ({
    ...metric,
    render: (row: TimeSeriesPoint) => displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row)),
  }));

  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = () => {
    const catalog = [
      { key: "day", label: "Day", render: (row: TimeSeriesPoint) => bucketLabel(row.bucket, conf.bucket) },
      // #498/A07：CSV 保留原 2 位成本格式；4 位精度只用于同屏表格/tooltip 显示。
      ...shown.map((m) => ({
        ...m,
        render: (row: TimeSeriesPoint) => (m.key === "cost" ? fmtMoney(row.cost) : m.render(row)),
      })),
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
    downloadRowsCsvAndRecord(
      `trends-${segmentKey.toLowerCase()}.csv`,
      data,
      (rows) =>
        [head, ...rows.map((row) => columns.map((column) => csvCell(String(column.render(row)))).join(","))].join(
          "\r\n",
        ),
      { onNotice: setExportNote },
    );
  };

  return (
    <TcMantineProvider>
      <section>
        <h1 className="page-title mb-3">Trends</h1>
        {/* #609/B02：工具栏按可用内容宽断行；粒度组窄屏 w-full + 组内 flex-wrap 降为 2×2/换行，
            内容不再越出 .tc-seg（overflow:hidden 因此不裁剪），1280 仍保持单行。 */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
          <div className="tc-seg max-sm:w-full max-sm:flex-wrap" role="group" aria-label={t("_2")}>
            {SEGMENTS.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-pressed={segmentKey === s.key.toLowerCase()}
                onClick={() => {
                  // #141：粒度入 URL（push），后退可回到上一粒度。
                  updateQuery({ segmentKey: s.key.toLowerCase() });
                  changePage(0);
                }}
              >
                {s.key}
              </button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <div className="relative">
              <button
                type="button"
                aria-label={t("_3")}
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
              {dateOpen && (
                <DateRange
                  value={dateValue}
                  onChange={(value) => updateQuery({ dateValue: value })}
                  onClose={() => setDateOpen(false)}
                />
              )}
            </div>
            <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)}>
              Filters{Object.keys(filters).length > 0 ? ` (${Object.keys(filters).length})` : ""}
            </button>
            <button type="button" aria-label={t("_4")} className="tc-btn tc-icon-btn" onClick={() => void refetch()}>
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
              // #141：筛选入 URL（push）；FilterDialog 内部重置/取消不改 URL。
              updateQuery({ filters: reportRulesToFilters(rules) });
              changePage(0);
              setFiltersOpen(false);
            }}
          />
        )}

        <QueryErrorNotice scope="report" error={error} fetching={isFetching} onRetry={() => refetch()} />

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
            // #498：Trends 图例与表格共用 all 口径（Revenue/P·L/ROI）；Dashboard 默认 confirmed 不变。
            seriesLabels={{ revenue: "Revenue", profit: "Profit/Loss (all)", roi: "ROI (all)" }}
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

        {exportNote && (
          <p role="status" data-testid="export-note" className="mt-3 text-sm">
            {exportNote}
          </p>
        )}
        <MantinePager
          pageSize={pageSize}
          onPageSize={(n) => {
            setPageSize(n);
            changePage(0);
          }}
          from={data.length === 0 ? 0 : safePage * pageSize + 1}
          to={Math.min(data.length, (safePage + 1) * pageSize)}
          total={data.length}
          hasPrev={safePage > 0}
          hasNext={(safePage + 1) * pageSize < data.length}
          onPrev={() => changePage(page - 1)}
          onNext={() => changePage(page + 1)}
          page={safePage + 1}
          onPage={(next) => changePage(next - 1)}
          onExport={exportCsv}
          exportDisabled={data.length === 0}
        />
      </section>
    </TcMantineProvider>
  );
}
