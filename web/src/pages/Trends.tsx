import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActionIcon, Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import QueryErrorNotice from "../components/QueryErrorNotice";
import PageHeader from "../components/PageHeader";
import { useSearchParams } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import { orderedColumns, resolveGridOrder } from "../lib/column-order";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import FilterDialog from "../components/FilterDialog";
import MantinePager from "../components/MantinePager";
import ReportGrid from "../components/ReportGrid";
import TrendsQuickFilters from "../components/TrendsQuickFilters";
import DashboardChart from "../components/DashboardChart";
import ToneValue from "../components/ToneValue";
import { Icon } from "../components/icons";
import type { ChartSeriesKey } from "../lib/chart-model";
import { gradeCwvMetric, rumGradeClass } from "../lib/rum-grade";
import { csvCell } from "../lib/csv";
import { loadColumnPreferences, saveColumnPreferences } from "../lib/column-preferences";
import { downloadRowsCsvAndRecord } from "../lib/exports";
import {
  bucketLabel,
  DIM_LABEL,
  DIMS,
  fetchTimeSeriesReportPage,
  reportFiltersToRules,
  reportRulesToFilters,
  fmtInt,
  fmtMetricMoney,
  fmtPct,
  presetRange,
  RANGES,
  rangeLabel,
  type Bucket,
  type ConversionTimeBasis,
  type Dim,
  type TimeSeriesPoint,
} from "../lib/report";
import {
  fetchTrendDimensionReport,
  trendDimensionLabel,
  type TrendDimensionPoint,
  type TrendMetricRow,
} from "../lib/report-dimension";
import { useDisplayCurrency } from "../lib/display-currency";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
// #141：分组粒度与筛选入 URL（日期键沿用 range/since/until，由本页管理）。
import { parseTrendsQuery, trendsQueryParams, type TrendsUrlState } from "../lib/report-url-state";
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
  { key: "clicks", label: "Clicks", render: (r: TrendMetricRow) => fmtInt(r.clicks) },
  // #347 P0：本列数据是 campaign 层判重（AE d1 聚合），旧标签 "UC (global)" 名不副实——
  // global 层为 Phase 2（GLOBAL_UNIQUE_DO）落地前的误标，先修正为实际口径。
  { key: "uniques", label: "UC (campaign)", render: (r: TrendMetricRow) => fmtInt(r.uniques) },
  { key: "conversions", label: "Conv.", render: (r: TrendMetricRow) => fmtInt(r.conversions) },
  { key: "revenue", label: "Revenue", render: (r: TrendMetricRow) => fmtMetricMoney(r.revenue, "revenue") },
  { key: "cost", label: "Cost", render: (r: TrendMetricRow) => fmtMetricMoney(r.cost, "cost") },
  // #676：正 profit/roi 用 tc-prof（绿字+喷涂底+左缘），负值 tc-neg。
  {
    key: "profit",
    label: "Profit/Loss (all)",
    render: (r: TrendMetricRow) => <ToneValue value={r.profit} text={fmtMetricMoney(r.profit, "profit")} prof />,
  },
  { key: "cr", label: "CR", render: (r: TrendMetricRow) => fmtPct(r.cr) },
  { key: "epc", label: "EPC (all)", render: (r: TrendMetricRow) => fmtMetricMoney(r.epc, "epc") },
  {
    key: "roi",
    label: "ROI (all)",
    render: (r: TrendMetricRow) => <ToneValue value={r.roi} text={fmtPct(r.roi)} prof />,
  },
  { key: "payout", label: "Payout", render: (r: TrendMetricRow) => fmtMetricMoney(r.payout, "payout") },
  { key: "sales", label: "Sales", render: (r: TrendMetricRow) => fmtInt(r.sales) },
  { key: "leads", label: "Leads", render: (r: TrendMetricRow) => fmtInt(r.leads) },
  { key: "rejected", label: "Rejected", render: (r: TrendMetricRow) => fmtInt(r.rejected) },
  { key: "cpc", label: "CPC", render: (r: TrendMetricRow) => fmtMetricMoney(r.cpc, "cpc") },
  {
    key: "ttbAvg",
    label: "Worker avg (ms)",
    render: (r: TrendMetricRow) => (r.ttbAvg == null ? "—" : fmtInt(r.ttbAvg)),
  },
  {
    key: "ttfbP75",
    label: "TTFB P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.ttfbP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("ttfbP75", r.ttfbP75))}>{fmtInt(r.ttfbP75)}</span>
      ),
  },
  {
    key: "lcpP75",
    label: "LCP P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.lcpP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("lcpP75", r.lcpP75))}>{fmtInt(r.lcpP75)}</span>
      ),
  },
  {
    key: "clsP75",
    label: "CLS P75",
    render: (r: TrendMetricRow) =>
      r.clsP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("clsP75", r.clsP75))}>{r.clsP75.toFixed(3)}</span>
      ),
  },
  {
    key: "inpP75",
    label: "INP P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.inpP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("inpP75", r.inpP75))}>{fmtInt(r.inpP75)}</span>
      ),
  },
  {
    key: "fcpP75",
    label: "FCP P75 (ms)",
    render: (r: TrendMetricRow) =>
      r.fcpP75 == null ? (
        "—"
      ) : (
        <span className={rumGradeClass(gradeCwvMetric("fcpP75", r.fcpP75))}>{fmtInt(r.fcpP75)}</span>
      ),
  },
  {
    key: "rumSamples",
    label: "RUM samples",
    render: (r: TrendMetricRow) => (r.rumSamples == null ? "—" : fmtInt(r.rumSamples)),
  },
] as const;

type MetricKey = (typeof METRICS)[number]["key"];
// 导出必须输出纯文本：ToneValue 等 React 渲染器只能用于屏幕，不能直接 String() 成 [object Object]。
const METRIC_EXPORT_TEXT: Partial<Record<MetricKey, (row: TrendMetricRow) => string>> = {
  cost: (row) => String(row.cost ?? ""),
  revenue: (row) => String(row.revenue ?? ""),
  profit: (row) => fmtMetricMoney(row.profit, "profit"),
  roi: (row) => fmtPct(row.roi),
  ttbAvg: (row) => (row.ttbAvg == null ? "—" : fmtInt(row.ttbAvg)),
  ttfbP75: (row) => (row.ttfbP75 == null ? "—" : fmtInt(row.ttfbP75)),
  lcpP75: (row) => (row.lcpP75 == null ? "—" : fmtInt(row.lcpP75)),
  clsP75: (row) => (row.clsP75 == null ? "—" : row.clsP75.toFixed(3)),
  inpP75: (row) => (row.inpP75 == null ? "—" : fmtInt(row.inpP75)),
  fcpP75: (row) => (row.fcpP75 == null ? "—" : fmtInt(row.fcpP75)),
  rumSamples: (row) => (row.rumSamples == null ? "—" : fmtInt(row.rumSamples)),
};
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

// #498 维度分组：图表在分组模式下按单个指标跨维度值对比（与 DashboardChart 的 SERIES 键对齐）。
const GROUP_METRICS = [
  { key: "clicks", label: "Clicks" },
  { key: "uniques", label: "UC (campaign)" },
  { key: "conversions", label: "Conv." },
  { key: "revenue", label: "Revenue" },
  { key: "cost", label: "Cost" },
  { key: "profit", label: "Profit/Loss (all)" },
  { key: "ttbAvg", label: "Worker avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
  { key: "rumSamples", label: "RUM samples" },
] as const;

const PLAIN_CHART_WEB_PERF_METRICS = [
  { key: "ttbAvg", label: "Worker avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
  { key: "rumSamples", label: "RUM samples" },
] as const;

type GroupMetricKey = (typeof GROUP_METRICS)[number]["key"];
const GROUP_DEFAULT_METRIC: GroupMetricKey = "clicks";
const GROUP_LIMIT = 10;
const NON_CONVERSION_GROUP_METRICS = new Set<string>([
  "clicks",
  "uniques",
  "ttbAvg",
  "ttfbP75",
  "lcpP75",
  "clsP75",
  "inpP75",
  "fcpP75",
  "rumSamples",
]);

/** 表格/CSV/图表共用的行类型：#498 分组模式行是 TrendDimensionPoint，全局时序行是 TimeSeriesPoint。 */
type TrendRow = TimeSeriesPoint | TrendDimensionPoint;

export default function Trends() {
  const { t } = useTranslation();
  useDisplayCurrency();
  const [params, setParams] = useSearchParams();
  // #141：URL 是唯一事实源——parse 派生粒度/筛选/日期，后退/前进自然恢复，避免镜像 state 漂移。
  const queryState = useMemo(() => parseTrendsQuery(params), [params]);
  const segmentKey = queryState.segmentKey;
  const filters = queryState.filters;
  // #498：非时间分组维度（缺失/非法键回落全局时序）。
  const groupDim: Dim | null = queryState.dim ?? null;
  const timeBasis: ConversionTimeBasis = queryState.timeBasis ?? "conversion";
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
  // #498 分组模式下的图表对比指标（本地显示偏好，不入 URL；维度/筛选/粒度才是查询状态）。
  const [groupMetric, setGroupMetric] = useState<GroupMetricKey>(GROUP_DEFAULT_METRIC);
  const [chartMetric, setChartMetric] = useState<ChartSeriesKey | "all">("all");
  // URL 里存小写键；映射回 UI 的 Segment（大小写不同），未知值回落 Days。
  const segment = SEGMENTS.find((s) => s.key.toLowerCase() === segmentKey)?.key ?? "Days";
  const conf = SEGMENTS.find((s) => s.key === segment)!;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { since, until } = useMemo(() => rangeBounds(dateValue, nowMs), [dateValue, nowMs]);

  // #141/C01：页码从稳定查询签名派生（内容序列化，不随 filters 对象引用/URL 规范化变化）。
  // #141/E12/E13：筛选键序不影响查询语义——按名排序后再序列化；等价键序 URL（back/forward/规范化）
  // 不构成新签名、第 2 页保持；真实日期/粒度/筛选值变化仍生成新签名并回首页。
  const stableFilters = Object.fromEntries(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));
  const querySignature = `${segmentKey}|${since}|${until}|${groupDim ?? ""}|${timeBasis}|${JSON.stringify(stableFilters)}`;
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
    const next = trendsQueryParams(current, {
      segmentKey: nextSegment,
      filters: nextFilters,
      dim: patch.dim !== undefined ? patch.dim : queryState.dim,
      timeBasis: patch.timeBasis !== undefined ? patch.timeBasis : timeBasis,
    });
    applyDateParams(next, patch.dateValue ?? dateValue);
    setParams(next);
  };

  // 规范化非法/缺失的自有键（对齐 Dashboard 的 canonical 化语义）。
  useEffect(() => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = trendsQueryParams(params, { segmentKey, filters, dim: queryState.dim, timeBasis });
    applyDateParams(canonical, dateValue);
    if (canonical.toString() !== params.toString()) setParams(canonical, { replace: true });
  }, [params, segmentKey, filters, queryState.dim, timeBasis, dateValue, setParams]);

  type TrendsReport =
    | ({ kind: "plain" } & Awaited<ReturnType<typeof fetchTimeSeriesReportPage>>)
    | ({ kind: "dim" } & Awaited<ReturnType<typeof fetchTrendDimensionReport>>);

  const {
    data: report,
    error,
    isLoading,
    refetch: refetchReport,
    isFetching,
  } = useQuery<TrendsReport>({
    // 语义键保持既有字面量（trends-toolbar-layout 静态哨兵），#498 维度分组把 groupDim 并入有效键，
    // 维度切换才会换缓存/重取（相同分组维度不重复请求）。
    queryKey: ["trends", conf.bucket, since, until, filters]
      .concat(groupDim ? [groupDim] : [])
      .concat(timeBasis === "click" ? [timeBasis] : []),
    queryFn: async ({ signal }) =>
      groupDim
        ? {
            kind: "dim",
            ...(await fetchTrendDimensionReport(groupDim, conf.bucket, since, {
              metrics: true,
              untilIso: until,
              filters,
              timeBasis,
              limit: GROUP_LIMIT,
              signal,
            })),
          }
        : {
            kind: "plain",
            ...(await fetchTimeSeriesReportPage(conf.bucket, since, {
              metrics: true,
              untilIso: until,
              filters,
              timeBasis,
              signal,
            })),
          },
    retry: false,
  });
  // #1537：相对时间窗（今天/最近 N 天等）刷新时推进到当前时刻；自定义区间边界固定，直接重取。
  const refetch = () => {
    const now = Date.now();
    const next = rangeBounds(dateValue, now);
    if (next.since === since && next.until === until) return refetchReport();
    setNowMs(now);
    return Promise.resolve();
  };

  const trendRows = groupDim && report?.kind === "dim" ? report.rows : null;
  const plainRows = !groupDim && report?.kind === "plain" ? report.rows : null;
  // 实体标签随 report 换引用才更新（稳定的依赖，避免 useMemo 每次渲染重算）。
  const labels = useMemo(() => (report?.kind === "dim" ? report.labels : {}), [report]);
  const data: Array<TimeSeriesPoint | TrendDimensionPoint> = trendRows ?? plainRows ?? [];
  // #141/C01：页码按真实行数收敛（safePage），非零结果 from/to 恒满足 1 ≤ from ≤ to ≤ total，0 行为 0–0。
  const maxPageIndex = Math.max(0, Math.ceil(data.length / pageSize) - 1);
  const safePage = Math.min(page, maxPageIndex);
  const conversionsAvailable =
    hasConversionMetrics(groupDim ? [groupDim] : [], filters) && report?.conversionMetricsAvailable !== false;
  const shown = orderedColumns(METRICS, visibleKeys).map((metric) => ({
    ...metric,
    render: (row: TrendMetricRow) => displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row)),
  }));
  const dimText = (dim: Dim): string => t(`report.dim.${dim}`, { defaultValue: DIM_LABEL[dim] });

  // #498 分组模式：图表按维度值（dimValue）聚成对比序列，供 DashboardChart 分组渲染。
  // F-DASH-20：序列身份必须是维度值而不是显示名——重名实体（同名 Campaign/Offer）不能合并成一条；
  // 重名时仅在显示标签追加维度值后缀，图例/提示框仍可区分。
  const groupSeries = useMemo(() => {
    if (!groupDim || !trendRows) return [];
    const byValue = new Map<string, { name: string; points: TimeSeriesPoint[] }>();
    for (const row of trendRows) {
      const name = trendDimensionLabel(groupDim, row.dimValue, labels);
      const entry = byValue.get(row.dimValue) ?? { name, points: [] };
      entry.points.push({
        name,
        bucket: row.bucket,
        clicks: row.clicks,
        uniques: row.uniques,
        cost: row.cost,
        sales: row.sales,
        leads: row.leads,
        rejected: row.rejected,
        cpc: row.cpc,
        offers: 0,
        conversions: row.conversions,
        revenue: row.revenue,
        payout: row.payout,
        profit: row.profit,
        cr: row.cr,
        epc: row.epc,
        roi: row.roi,
        ttbAvg: row.ttbAvg,
        ttfbP50: row.ttfbP50,
        ttfbP75: row.ttfbP75,
        lcpP75: row.lcpP75,
        clsP75: row.clsP75,
        inpP75: row.inpP75,
        fcpP75: row.fcpP75,
        rumSamples: row.rumSamples,
      });
      byValue.set(row.dimValue, entry);
    }
    const nameCounts = new Map<string, number>();
    for (const entry of byValue.values()) nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
    return [...byValue.entries()].map(([id, entry]) => ({
      id,
      name: (nameCounts.get(entry.name) ?? 0) > 1 ? `${entry.name} (${id})` : entry.name,
      points: entry.points,
    }));
  }, [groupDim, trendRows, labels]);

  // 分组模式图表指标：转化/金额类指标在维度不含 D1 归因时不可用 → 只留点击类与 Web 性能指标。
  const groupMetricOptions = conversionsAvailable
    ? GROUP_METRICS
    : GROUP_METRICS.filter((m) => NON_CONVERSION_GROUP_METRICS.has(m.key));
  const safeGroupMetric = groupMetricOptions.some((m) => m.key === groupMetric) ? groupMetric : GROUP_DEFAULT_METRIC;

  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = () => {
    // #498 分组模式：首列维度名 + Day；非分组模式保持原「Day + 指标」。
    const catalog = [
      ...(groupDim
        ? [
            {
              key: "dimValue",
              label: DIM_LABEL[groupDim],
              render: (row: TrendRow) =>
                trendDimensionLabel(groupDim, (row as TrendDimensionPoint).dimValue ?? "", labels),
            },
          ]
        : []),
      {
        key: "day",
        label: "Day",
        render: (row: TrendRow) => bucketLabel(row.bucket, conf.bucket),
      },
      // 导出必须保持原始精度：金额列直接输出原始数值，不套任何显示位数。
      ...shown.map((m) => ({
        ...m,
        render: (row: TrendMetricRow) => {
          const exportText = METRIC_EXPORT_TEXT[m.key];
          return exportText ? exportText(row) : String(m.render(row));
        },
      })),
    ];
    const tableOrder = groupDim ? ["dimValue", ...gridOrder] : gridOrder;
    const columns = orderedColumns(
      catalog,
      resolveGridOrder(
        catalog.map((column) => column.key),
        tableOrder,
        visibleKeys,
      ),
    );
    const head = columns.map((column) => csvCell(column.label)).join(",");
    downloadRowsCsvAndRecord(
      `trends-${groupDim ?? "all"}-${segmentKey.toLowerCase()}.csv`,
      data,
      (rows) =>
        [head, ...rows.map((row) => columns.map((column) => csvCell(String(column.render(row)))).join(","))].join(
          "\r\n",
        ),
      { onNotice: setExportNote },
    );
  };

  // 分组模式表格列序：维度列固定在前（拖拽列序沿用 columns.order 的状态，在 resolveGridOrder 前插入）。
  const tableColumns = [
    ...(groupDim
      ? [
          {
            key: "dimValue",
            label: dimText(groupDim),
            render: (row: TrendRow) =>
              trendDimensionLabel(groupDim, (row as TrendDimensionPoint).dimValue ?? "", labels),
            sortValue: (row: TrendRow) =>
              trendDimensionLabel(groupDim, (row as TrendDimensionPoint).dimValue ?? "", labels),
          },
        ]
      : []),
    {
      key: "day",
      label: t("trends.day", { defaultValue: "Day" }),
      render: (row: TrendRow) => bucketLabel(row.bucket, conf.bucket),
      sortValue: (row: TrendRow) => row.bucket,
    },
    ...shown.map((m) => ({
      key: m.key,
      label: t(`trends.metric.${m.key}`, { defaultValue: m.label }),
      align: "right" as const,
      render: m.render,
      // #1148 排序：趋势指标按原始数值排序（空/缺省归 null 沉底）。
      sortValue: (r: TrendMetricRow) => {
        const v = (r as unknown as Record<string, number>)[m.key];
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      },
    })),
  ];
  const tableOrder = groupDim ? ["dimValue", ...gridOrder] : gridOrder;

  return (
    <section>
      {/* #609/B02：工具栏与标题同排；粒度组窄屏 w-full + 组内 flex-wrap 降为 2×2/换行，
            内容不再越出 .tc-seg（overflow:hidden 因此不裁剪），1280 仍保持单行。 */}
      <PageHeader
        title={t("trends.title", { defaultValue: "Trends" })}
        className="mb-3 flex flex-wrap items-center gap-2"
        titleClassName="!mb-0 mr-2 shrink-0"
        actionsClassName="ml-auto flex flex-wrap items-center justify-end gap-2"
        actions={
          <>
            {(() => {
              const dateText =
                dateValue.kind === "custom"
                  ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
                  : rangeLabel(dateValue.key, RANGES.find((range) => range.key === dateValue.key)?.label ?? "");
              return (
                <div className="relative">
                  <button
                    type="button"
                    aria-label={
                      dateText
                        ? `${t("trends.timeRange", { defaultValue: "Time range" })}: ${dateText}`
                        : t("trends.timeRange", { defaultValue: "Time range" })
                    }
                    className="tc-select flex w-[190px] items-center justify-between px-3 text-left"
                    aria-expanded={dateOpen}
                    onClick={() => setDateOpen((open) => !open)}
                  >
                    <span className="truncate">{dateText}</span>
                    <Icon name="chevron" width={14} height={14} className="shrink-0 text-[var(--tc-muted)]" />
                  </button>
                  {dateOpen && (
                    <DateRange
                      ariaLabel={t("trends.timeRange", { defaultValue: "Time range" })}
                      value={dateValue}
                      onChange={(value) => {
                        setNowMs(Date.now());
                        updateQuery({ dateValue: value });
                      }}
                      onClose={() => setDateOpen(false)}
                    />
                  )}
                </div>
              );
            })()}
            <Button type="button" variant="default" onClick={() => setFiltersOpen(true)}>
              {t("trends.filters", { defaultValue: "Filters" })}
              {Object.keys(filters).length > 0 ? ` (${Object.keys(filters).length})` : ""}
            </Button>
            <ActionIcon
              type="button"
              variant="default"
              size="input-sm"
              aria-label={t("trends.refresh", { defaultValue: "Refresh" })}
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              <Icon
                name="refresh"
                width={18}
                height={18}
                className={isFetching ? "animate-spin text-[var(--tc-text-muted)]" : "text-[var(--tc-text-muted)]"}
              />
            </ActionIcon>
            <ColumnPicker
              columns={METRICS.map((m) => ({
                key: m.key,
                label: t(`trends.metric.${m.key}`, { defaultValue: m.label }),
              }))}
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
          </>
        }
      >
        <div
          className="tc-seg max-sm:w-full max-sm:flex-wrap"
          role="group"
          aria-label={t("trends.granularity", { defaultValue: "Time granularity" })}
        >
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
              {t(`trends.segment.${s.key.toLowerCase()}`, { defaultValue: s.key })}
            </button>
          ))}
        </div>
      </PageHeader>

      {/* #498：非时间分组维度选择（dim 入 URL；No grouping = 全局时序）。 */}
      <div className="mt-[10px] flex flex-wrap items-center gap-x-2 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-[var(--tc-muted)]">
          {t("trends.groupBy", { defaultValue: "Group by" })}
          <select
            aria-label={t("trends.groupBy", { defaultValue: "Group by" })}
            data-testid="trends-group-dim"
            className="tc-select"
            value={groupDim ?? ""}
            onChange={(event) => {
              const value = event.target.value as Dim | "";
              updateQuery({ dim: value ? value : null });
            }}
          >
            <option value="">{t("trends.noGrouping", { defaultValue: "No grouping" })}</option>
            {DIMS.map((dim) => (
              <option key={dim} value={dim}>
                {dimText(dim)}
              </option>
            ))}
          </select>
        </label>
        {groupDim && (
          <div
            className="tc-seg"
            role="group"
            aria-label={t("trends.compareMetrics", { defaultValue: "Compare metrics" })}
          >
            {groupMetricOptions.map((m) => (
              <button
                key={m.key}
                type="button"
                data-testid="trends-group-metric"
                aria-pressed={safeGroupMetric === m.key}
                onClick={() => setGroupMetric(m.key)}
              >
                {t(`trends.metric.${m.key}`, { defaultValue: m.label })}
              </button>
            ))}
          </div>
        )}
        {!groupDim && (
          <label className="flex items-center gap-2 text-sm text-[var(--tc-muted)]">
            {t("trends.chartMetric", { defaultValue: "Chart metric" })}
            <select
              aria-label={t("trends.chartMetric", { defaultValue: "Chart metric" })}
              data-testid="trends-chart-metric"
              className="h-[36px] min-h-[36px] rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2.5 text-sm text-[var(--tc-text)]"
              value={chartMetric}
              onChange={(event) => setChartMetric(event.target.value as ChartSeriesKey | "all")}
            >
              <option value="all">{t("trends.chartMetricOverview", { defaultValue: "Overview (all KPIs)" })}</option>
              {PLAIN_CHART_WEB_PERF_METRICS.map((m) => (
                <option key={m.key} value={m.key}>
                  {t(`trends.metric.${m.key}`, { defaultValue: m.label })}
                </option>
              ))}
            </select>
          </label>
        )}
        <div
          className="tc-seg"
          role="group"
          aria-label={t("trends.timeBasis", { defaultValue: "Time basis" })}
          data-testid="trends-time-basis"
        >
          {(
            [
              { key: "conversion", label: "Conversion time" },
              { key: "click", label: "Click time" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={timeBasis === opt.key}
              onClick={() => {
                updateQuery({ timeBasis: opt.key });
                changePage(0);
              }}
            >
              {opt.key === "conversion"
                ? t("trends.conversionTime", { defaultValue: "Conversion time" })
                : t("trends.clickTime", { defaultValue: "Click time" })}
            </button>
          ))}
        </div>
        <TrendsQuickFilters
          filters={filters}
          onChange={(next) => {
            updateQuery({ filters: next });
            changePage(0);
          }}
        />
      </div>

      {filtersOpen && (
        <FilterDialog
          scope="report"
          excludeKeys={["rumHost", "rumPath"]}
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
      {(report?.currencies?.length ?? 0) > 1 && (
        <p role="status" data-testid="trends-currency-mixed" className="mt-2 text-xs text-[var(--tc-muted)]">
          {t("trends.currencyMixed", {
            currencies: report!.currencies!.join(" / "),
            defaultValue: `Mixed currencies: ${report!.currencies!.join(" / ")} (not converted; amounts are added in their original currencies)`,
          })}
        </p>
      )}
      {/* #662 R2：请求窗口早于 AE 90 天保留 → 全局/分组时序统计只含最近一段，须明示截断。 */}
      {report?.coverageTruncated && (
        <p role="status" data-testid="retention-truncated" className="mt-2 text-xs text-[var(--tc-muted)]">
          {t("report.retention.truncated", { retentionDays: report.coverageRetentionDays ?? 90 })}
        </p>
      )}
      <div className="mt-[18px]">
        {groupDim ? (
          <DashboardChart
            points={[]}
            sinceIso={since}
            untilIso={until}
            bucket={conf.bucket}
            height={250}
            conversionsAvailable={conversionsAvailable}
            groupSeries={groupSeries}
            groupMetricKey={safeGroupMetric}
            // #498：Trends 图例与表格共用 all 口径（Revenue/P·L/ROI）；Dashboard 默认 confirmed 不变。
            seriesLabels={{
              revenue: t("trends.metric.revenue", { defaultValue: "Revenue" }),
              profit: t("trends.metric.profit", { defaultValue: "Profit/Loss (all)" }),
              roi: t("trends.metric.roi", { defaultValue: "ROI (all)" }),
            }}
          />
        ) : (
          <DashboardChart
            points={plainRows ?? []}
            sinceIso={since}
            untilIso={until}
            bucket={conf.bucket}
            height={250}
            conversionsAvailable={conversionsAvailable}
            selectedMetric={chartMetric}
            // #498：Trends 图例与表格共用 all 口径（Revenue/P·L/ROI）；Dashboard 默认 confirmed 不变。
            seriesLabels={{
              revenue: t("trends.metric.revenue", { defaultValue: "Revenue" }),
              profit: t("trends.metric.profit", { defaultValue: "Profit/Loss (all)" }),
              roi: t("trends.metric.roi", { defaultValue: "ROI (all)" }),
            }}
          />
        )}
      </div>

      <div className="mt-[25px]">
        {isLoading ? (
          <p className="py-6 text-sm text-[var(--tc-muted)]">{t("trends.loading", { defaultValue: "Loading…" })}</p>
        ) : (
          <ReportGrid
            rows={data}
            page={safePage}
            pageSize={pageSize}
            onSortChange={() => changePage(0)}
            // #498 分组模式：行键 = 维度值 + 桶（同值多桶独立成行）。
            getKey={(row) => (groupDim ? `${(row as TrendDimensionPoint).dimValue}\u0000${row.bucket}` : row.bucket)}
            testId="trends-table"
            handle
            columnOrder={tableOrder}
            onColumnOrderChange={columns.reorder}
            columns={tableColumns}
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
        exportDisabled={data.length === 0 || isFetching || Boolean(error)}
      />

      {/* #546：AE 采样加权与 14 KiB 超限丢弃披露（估算口径）。 */}
      <p className="mt-3 text-xs text-[var(--tc-muted)]" data-testid="sampling-disclosure">
        {t("report.sampling.notice")}
      </p>
    </section>
  );
}
