import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Popover } from "@mantine/core";
import type { TFunction } from "i18next";
import QueryErrorNotice from "../components/QueryErrorNotice";

import ColumnPicker from "../components/ColumnPicker";
import { Z_INDEX } from "../lib/dialog-layer";
import { orderedColumns, resolveGridOrder } from "../lib/column-order";
import { estimateAutoColumnWidth } from "../lib/column-auto-width";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DimensionValue from "../components/DimensionValue";
import EntityRefLink from "../components/EntityRefLink";
import { dimensionKindForColumn } from "../lib/dimension-visuals";
import { dimensionEntity } from "../lib/entity-link";
import FilterDialog from "../components/FilterDialog";
import DateRange, { rangeSinceIso, rangeUntilIso, type DateRangeValue } from "../components/DateRange";
import MantinePager from "../components/MantinePager";
import ReportGrid from "../components/ReportGrid";
import {
  ReportBulkBlockBar,
  ReportRowBlockButton,
  ReportRowPauseButton,
  actionableEntityForDim,
  blockRuleTypeForDim,
  type BulkBlockItem,
} from "../components/ReportRowActions";
import SavedReportsPopover from "../components/SavedReportsPopover";
import ToneValue from "../components/ToneValue";
import { Icon } from "../components/icons";
import { csvCell } from "../lib/csv";
import { entityLabel } from "../lib/entity-label";
import { loadColumnPreferences, saveColumnPreferences } from "../lib/column-preferences";
import { downloadRowsCsvAndRecord } from "../lib/exports";
import {
  compileMetrics,
  fetchCustomMetrics,
  formatMetricValue,
  highlightTone,
  metricValue,
  type CompiledMetric,
  type MetricAst,
} from "../lib/custom-metrics";
import {
  displayReportMetric,
  hasConversionMetrics,
  isRumOnlyQuery,
  RUM_ONLY_DIMENSIONS,
  RUM_SHARED_DIMENSIONS,
} from "../../../shared/report-capabilities";
import { gradeCwvMetric, isCwvMetricKey, rumGradeClass } from "../lib/rum-grade";
import {
  FILTERABLE_DIMS,
  GROUPING_DIMS,
  RANGES,
  TIME_DIMS,
  ENTITY_DIMENSION_KEYS,
  fetchGroupedReportPages,
  groupingDimLabel,
  isGroupingDim,
  reportFiltersToRules,
  reportRulesToFilters,
  fmtInt,
  fmtMoney,
  fmtPct,
  presetRange,
  type ConversionTimeBasis,
  type Dim,
  type FilterableDim,
  type GroupedRow,
  type GroupingDim,
  type ReportFilters,
  type RangeKey,
} from "../lib/report";
import {
  DEFAULT_REPORT_METRIC_KEYS,
  metricTotalValue,
  REPORT_METRICS,
  reportMetricByKey,
  type ReportMetric,
} from "../lib/report-catalog";
import { useDisplayCurrency } from "../lib/display-currency";
import { customRangeFromQueryValues, customRangeToQueryValues } from "../lib/calendar";
// #141：applied 报表（分组/筛选/日期）入 URL——reload、分享、后退均可恢复同视图。
import { createReportQueryParams, parseCreateReportQuery } from "../lib/report-url-state";

interface MetricColumn {
  key: string;
  ast?: MetricAst | null;
  label: string;
  /** CSV 导出用纯文本（display 走 render，可含条件格式标记）。 */
  text: (r: GroupedRow) => string;
  render: (r: GroupedRow) => ReactNode;
  /** #1148 报表列排序：行值提取器（内置列用 compute、自定义列用 metricValue）。 */
  sortValue: (r: GroupedRow) => number | string | null;
}

/** 指标目录 → 列：数值格式按 kind，revenue/profit/roi 走条件染色（ToneValue 红绿+▲▼ 双通道）。
 *  #676：正 profit/roi 用 tc-prof（绿字+喷涂底+左缘），revenue 保持普通 tc-pos。 */
function catalogColumn(metric: ReportMetric, t: TFunction): MetricColumn {
  const label = t(`report.metric.${metric.key}`, { defaultValue: metric.label });
  const format = (value: number) =>
    metric.kind === "money"
      ? fmtMoney(value)
      : metric.kind === "pct"
        ? fmtPct(value)
        : metric.kind === "decimal3"
          ? value.toFixed(3)
          : fmtInt(value);
  const rawOf = (r: GroupedRow): number | null => {
    const raw = (r as unknown as Record<string, unknown>)[metric.key];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  };
  const isMissing = (r: GroupedRow) => Boolean(metric.optional) && rawOf(r) === null;
  const text = (r: GroupedRow) => (isMissing(r) ? "—" : format(metric.compute(r)));
  const tonal = metric.key === "revenue" || metric.key === "profit" || metric.key === "roi";
  const prof = metric.key === "profit" || metric.key === "roi";
  const render = (r: GroupedRow) => {
    if (isMissing(r)) return "—";
    if (isCwvMetricKey(metric.key)) {
      const raw = rawOf(r);
      const tone = raw === null ? "" : rumGradeClass(gradeCwvMetric(metric.key, raw));
      return tone ? <span className={tone}>{text(r)}</span> : text(r);
    }
    return tonal ? <ToneValue value={metric.compute(r)} text={text(r)} prof={prof} /> : text(r);
  };
  const sortValue = (r: GroupedRow) => {
    if (isMissing(r)) return null;
    const v = metric.compute(r);
    return Number.isFinite(v) ? v : null;
  };
  return { key: metric.key, label, text, render, sortValue };
}

// #46：报表 Σ 聚合尾行由指标目录统一驱动（metricTotalValue：计数/金额求和、比率按分子分母重算）。
function totalCell(key: string, rows: GroupedRow[]): string {
  const metric = reportMetricByKey(key);
  if (!metric) return "—";
  const value = metricTotalValue(metric, rows);
  if (value === null) return "—";
  return metric.kind === "money"
    ? fmtMoney(value)
    : metric.kind === "pct"
      ? fmtPct(value)
      : metric.kind === "decimal3"
        ? value.toFixed(3)
        : fmtInt(value);
}

/**
 * #14：自定义指标列。公式在浏览器求值（服务端已在 PUT 时做白名单校验），
 * 因为报表 KV 缓存键不含设置版本：若由服务端算，改公式后旧缓存会继续下发旧列。
 * 基础指标在行里都齐全，客户端算不引入额外请求。
 */
function customColumn(metric: CompiledMetric): MetricColumn {
  const text = (r: GroupedRow): string => {
    const value = metricValue(metric, r);
    // 非法公式或求值失败：保留列但显示占位符，不让整张报表失败。
    if (value === null) return "—";
    // money 走 fmtMoney 以带上与内置列一致的币种符号；其余走共享格式化（小数点/百分比）。
    return metric.format === "money"
      ? fmtMoney(value, metric.decimals)
      : formatMetricValue(value, metric.format, metric.decimals);
  };
  // #48：Highlighting 规则命中时叠加规则色调（ToneValue 内保持 ▲▼ 符号双通道）。
  const render = (r: GroupedRow): ReactNode => {
    const value = metricValue(metric, r);
    // highlighting 由服务端 zod default([]) 补齐，但调用方可能传未补齐的投影（如 e2e mock）——防御式读取。
    const tone = value === null ? null : highlightTone(metric.highlighting?.[0], value);
    return <ToneValue value={value} text={text(r)} forcedTone={tone} />;
  };
  return {
    key: `custom:${metric.id}`,
    ast: metric.ast,
    // 非法公式在列选择器里就带警示后缀，表格里该列显示 "—"。
    label: metric.error ? `${metric.name} (invalid formula)` : metric.name,
    text,
    render,
    sortValue: (r: GroupedRow) => metricValue(metric, r),
  };
}

// #170：报表过滤操作符（与服务端 eq/neq/in/not_in 及 `<op>:<value>` 编码一致）。
type ReportFilterOperator = "eq" | "neq" | "in" | "not_in";
const REPORT_FILTER_OPERATORS: ReadonlyArray<{ value: ReportFilterOperator; i18nKey: string }> = [
  { value: "eq", i18nKey: "report.chip.eq" },
  { value: "neq", i18nKey: "report.chip.neq" },
  { value: "in", i18nKey: "report.chip.in" },
  { value: "not_in", i18nKey: "report.chip.not_in" },
];
function splitReportFilter(raw: string | undefined): { op: ReportFilterOperator; value: string } {
  if (raw) {
    const idx = raw.indexOf(":");
    if (idx > 0) {
      const op = raw.slice(0, idx).toLowerCase();
      if (REPORT_FILTER_OPERATORS.some((candidate) => candidate.value === op))
        return { op: op as ReportFilterOperator, value: raw.slice(idx + 1) };
    }
  }
  return { op: "eq", value: raw ?? "" };
}
function encodeReportFilter(op: ReportFilterOperator, value: string): string {
  return op === "eq" ? value : `${op}:${value}`;
}

const CHIPS: Array<{ i18nKey: string; dim?: FilterableDim; disabled?: boolean }> = [
  { i18nKey: "report.chip.sourceId", dim: "sourceId" },
  { i18nKey: "report.chip.flowId", dim: "flowId" },
  { i18nKey: "report.chip.country", dim: "country" },
  { i18nKey: "report.chip.connection", disabled: true },
  { i18nKey: "report.chip.device", dim: "device" },
  { i18nKey: "report.chip.ip", disabled: true },
  { i18nKey: "report.chip.subId", dim: "subId" },
  { i18nKey: "report.chip.subId1", dim: "subId1" },
  { i18nKey: "report.chip.subId2", dim: "subId2" },
  { i18nKey: "report.chip.subId3", dim: "subId3" },
  { i18nKey: "report.chip.subId4", dim: "subId4" },
  { i18nKey: "report.chip.subId5", dim: "subId5" },
  { i18nKey: "report.chip.rumHost", dim: "rumHost" },
  { i18nKey: "report.chip.rumPath", dim: "rumPath" },
  { i18nKey: "report.chip.params", disabled: true },
];

function isRumCompatibleDim(dim: GroupingDim): boolean {
  return (
    RUM_ONLY_DIMENSIONS.has(dim) || RUM_SHARED_DIMENSIONS.has(dim) || (TIME_DIMS as readonly string[]).includes(dim)
  );
}

function isRumCompatibleFilterDim(dim: FilterableDim): boolean {
  return RUM_ONLY_DIMENSIONS.has(dim) || RUM_SHARED_DIMENSIONS.has(dim);
}

/** 参考 Create report 默认可见度量：Clicks / UC / Conv. / ROI（其余由列设置打开）。 */
const DEFAULT_VISIBLE = [...DEFAULT_REPORT_METRIC_KEYS] as string[];
const COLUMN_PREFERENCES = {
  storageKey: "create-report.columns.v1",
  defaultColumns: DEFAULT_VISIBLE,
  availableColumns: REPORT_METRICS.map((column) => column.key),
  allowAdditionalKey: (key: string) => key.startsWith("custom:") && key.length > 7,
};

// #36 分页取全量：单页 2000 组、安全上限 2 万组（触顶仍未完则明示截断）。
const REPORT_PAGE_LIMIT = 2000;
const REPORT_MAX_ROWS = 20_000;

// #492 首屏自动运行：记忆上次 Create 配置（本地持久化；新会话/重登后再次进入自动恢复）。
const LAST_CONFIG_KEY = "create-report.last-config.v1";

interface Applied {
  dims: GroupingDim[];
  dateRange: DateRangeValue;
  filters: ReportFilters;
  timeBasis?: ConversionTimeBasis;
}

function toCsv(
  rows: GroupedRow[],
  dims: GroupingDim[],
  metrics: Array<Pick<MetricColumn, "key" | "label" | "text">>,
  order: readonly string[],
  labels: Record<string, Record<string, string>>,
  dimLabel: (dim: GroupingDim) => string,
): string {
  const catalog = [
    ...dims.map((dim, index) => ({
      key: `dim-${dim}`,
      label: dimLabel(dim),
      text: (row: GroupedRow) => {
        const value = row.values[index] ?? "";
        return ENTITY_DIMENSION_KEYS.has(dim as Dim) ? entityLabel(labels[dim]?.[value], value) : value;
      },
    })),
    ...metrics,
  ];
  const columns = orderedColumns(
    catalog,
    resolveGridOrder(
      catalog.map((column) => column.key),
      order,
      metrics.map((metric) => metric.key),
    ),
  );
  const head = columns.map((column) => csvCell(column.label)).join(",");
  const body = rows.map((row) => columns.map((column) => csvCell(column.text(row))).join(","));
  return [head, ...body].join("\n");
}

/** 分组维度显示名（实体/访问者/时间桶统一 i18n，English 源回退）。 */
function dimLabel(d: GroupingDim, t: TFunction): string {
  return t(`report.dim.${d}`, { defaultValue: groupingDimLabel(d) });
}

/** 分组维度单元格文本：时间桶值本地化（weekday → 星期名），其余原样。 */
function groupingValueText(d: GroupingDim, value: string, t: TFunction): string {
  if (d === "weekday" && /^[1-7]$/.test(value)) {
    return t(`report.weekday.${value}`, { defaultValue: value });
  }
  return value;
}

/** #492 首屏自动运行：读取上次 Create 配置（损坏/缺字段 → null 保持空白报表）。 */
function readLastConfig(): {
  dims: GroupingDim[];
  filters: ReportFilters;
  dateRange: DateRangeValue;
  timeBasis?: ConversionTimeBasis;
} | null {
  try {
    const raw = localStorage.getItem(LAST_CONFIG_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as {
      dims?: unknown;
      filters?: unknown;
      range?: unknown;
      since?: unknown;
      until?: unknown;
      timeBasis?: unknown;
    };
    const storedDims = Array.isArray(record.dims) ? record.dims.filter(isGroupingDim) : [];
    const dims = [...new Set(storedDims)].slice(0, 5) as GroupingDim[];
    if (dims.length === 0) return null;
    const filters: ReportFilters = {};
    if (record.filters && typeof record.filters === "object") {
      for (const [dim, value] of Object.entries(record.filters as Record<string, unknown>)) {
        if (isGroupingDim(dim) && typeof value === "string" && value) filters[dim as Dim] = value;
      }
    }
    let dateRange: DateRangeValue = { kind: "preset", key: "24h" as RangeKey };
    if (typeof record.range === "string" && presetRange(record.range)) {
      dateRange = { kind: "preset", key: presetRange(record.range)! };
    } else if (typeof record.since === "string" && typeof record.until === "string") {
      const start = Date.parse(record.since);
      const end = Date.parse(record.until);
      if (Number.isFinite(start) && Number.isFinite(end) && start < end) {
        dateRange = {
          kind: "custom",
          range: { sinceIso: new Date(start).toISOString(), untilIso: new Date(end).toISOString() },
        };
      }
    }
    const timeBasis: ConversionTimeBasis | undefined =
      record.timeBasis === "click" || record.timeBasis === "conversion" ? record.timeBasis : undefined;
    return { dims, filters, dateRange, timeBasis };
  } catch {
    return null;
  }
}

export default function CreateReport() {
  useDisplayCurrency();
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  // #25：对象列表行级报表入口 `/reports/create?dim=<dim>&value=<id>`。
  // 只接受 AE 维度白名单；非法 dim 忽略并回落到空白报表。
  const prefill = useMemo(() => {
    const dim = params.get("dim") as Dim | null;
    const value = (params.get("value") ?? "").trim().slice(0, 128);
    return dim && isGroupingDim(dim) && ENTITY_DIMENSION_KEYS.has(dim) && value ? { dim, value } : null;
  }, [params]);
  const prefillApplied = useMemo<Applied | null>(
    () =>
      prefill
        ? {
            dims: [prefill.dim],
            dateRange: { kind: "preset", key: "24h" as RangeKey },
            filters: { [prefill.dim]: prefill.value },
          }
        : null,
    [prefill],
  );
  // #141：applied 完全由 URL 派生（dims + filter_* + 日期键）——后退/前进/分享自然恢复。
  const urlState = useMemo(() => parseCreateReportQuery(params), [params]);
  const applied = useMemo<Applied | null>(() => {
    if (urlState) {
      const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
      return {
        dims: urlState.dims,
        dateRange: custom
          ? { kind: "custom", range: custom }
          : { kind: "preset", key: presetRange(params.get("range")) ?? "24h" },
        filters: urlState.filters,
        timeBasis: urlState.timeBasis,
      };
    }
    return prefillApplied;
  }, [urlState, params, prefillApplied]);
  const [groups, setGroups] = useState<Array<GroupingDim | "">>(() =>
    prefill ? [prefill.dim, "", "", "", ""] : ["", "", "", "", ""],
  );
  const [filters, setFilters] = useState<ReportFilters>(() => (prefill ? { [prefill.dim]: prefill.value } : {}));
  const [filtersOpen, setFiltersOpen] = useState(false);
  // #53：Calendar select 换统一 DateRange 组件；dateRange = 弹窗前状态，applied 截图进 Applied。
  const [dateRange, setDateRange] = useState<DateRangeValue>({ kind: "preset", key: "24h" as RangeKey });
  const [timeBasis, setTimeBasis] = useState<ConversionTimeBasis>("conversion");
  const [dateOpen, setDateOpen] = useState(false);
  const [openChip, setOpenChip] = useState<FilterableDim | null>(null);
  const chipContainerRef = useRef<HTMLDivElement>(null);
  // #1537 follow-up / F-DASH-21：Popover.Dropdown 走 Portal，不在 chipContainerRef 内；
  // 外点关闭必须把下拉本体视为内部点击，否则点击输入框/Apply 的 mousedown 会先关掉浮层。
  const chipPopoverRef = useRef<HTMLDivElement>(null);
  const [chipDraft, setChipDraft] = useState("");
  // #170：过滤操作符（服务端认 eq/neq/in/not_in；编码为 `<op>:<value>`，无前缀=eq）。
  const [chipOperator, setChipOperator] = useState<ReportFilterOperator>("eq");
  const [pageSize, setPageSize] = useState(25);
  const [pageState, setPageState] = useState<{ signature: string; page: number }>({ signature: "", page: 0 });
  const [visible, setVisible] = useState(() => loadColumnPreferences(COLUMN_PREFERENCES));
  // #492：首屏自动运行「上次配置」时展示一次性说明（不写 URL 状态）。
  const [autoRan, setAutoRan] = useState(false);

  // reload/后退时把 URL 恢复出的 applied 同步回草稿；签名比较避免误覆盖用户未提交的草稿改动。
  const urlSignature = useMemo(() => {
    if (!applied) return "";
    const date =
      applied.dateRange.kind === "custom"
        ? `${applied.dateRange.range.sinceIso}/${applied.dateRange.range.untilIso}`
        : applied.dateRange.key;
    // #141/E12：筛选键序不影响查询语义——按名排序后再序列化；参数顺序不同但等价的 URL
    // （back/forward 历史）不构成新签名，第二页不会被重置；真实日期/维度/筛选值变化仍换签名。
    const stableFilters = Object.keys(applied.filters)
      .sort()
      .map((dim) => [dim, applied.filters[dim as Dim]]);
    return `${applied.dims.join(",")}|${JSON.stringify(stableFilters)}|${date}|${applied.timeBasis ?? "conversion"}`;
  }, [applied]);
  // #141/C01：页码从稳定 URL 派生签名收敛——同查询合法翻页保留；切换实际查询时在渲染期清掉旧页，
  // 避免返回同一签名时旧第 2 页复活（后退/前进逐条历史仍然正确）。
  const appliedDateKey = applied
    ? applied.dateRange.kind === "custom"
      ? `${applied.dateRange.range.sinceIso}/${applied.dateRange.range.untilIso}`
      : applied.dateRange.key
    : "";
  const [prevSignature, setPrevSignature] = useState(urlSignature);
  if (prevSignature !== urlSignature) {
    setPrevSignature(urlSignature);
    setPageState({ signature: urlSignature, page: 0 });
    setTimeBasis(applied?.timeBasis ?? "conversion");
  }
  const page = pageState.signature === urlSignature ? pageState.page : 0;
  const changePage = (next: number) => setPageState({ signature: urlSignature, page: Math.max(0, next) });
  const syncedRef = useRef("");
  const syncedDimsRef = useRef("");
  const syncedDateRef = useRef("");
  useEffect(() => {
    if (!urlState || !applied || !urlSignature) return;
    // 分组草稿仅在 URL 的 dims 部分实际变化时同步（#141/C04：筛选 Apply 只改 filters 时不覆盖
    // 用户未提交的分组草稿；后退/前进回到不同分组历史时仍恢复）。
    const dimsKey = urlState.dims.join(",");
    if (syncedDimsRef.current !== dimsKey) {
      syncedDimsRef.current = dimsKey;
      setGroups((cur) => {
        const joined = cur.filter((x): x is GroupingDim => Boolean(x)).join(",");
        if (joined === dimsKey) return cur;
        return [...urlState.dims, "", "", "", ""].slice(0, 5) as Array<GroupingDim | "">;
      });
    }
    // #141/C04：日期草稿只在 URL 的日期部分实际变化时同步——筛选 Apply 不重置用户未提交的日期。
    if (syncedDateRef.current !== appliedDateKey) {
      syncedDateRef.current = appliedDateKey;
      setDateRange(applied.dateRange);
    }
    if (syncedRef.current === urlSignature) return;
    syncedRef.current = urlSignature;
    setFilters(urlState.filters);
    // 依赖即签名来源；urlState 变化必然体现在 urlSignature。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSignature, appliedDateKey]);

  // #492 首屏自动运行：无 URL applied/预填时恢复上次 Create 配置（本地快照自动执行，
  // 不写 URL——保持「后退到空白」语义；再次 Create 会把草稿提交并记忆）。
  // 「调整 state 于渲染期」模式（同 Trends 的签名收敛）：autoRunHandled 保证只检查一次。
  const [autoApplied, setAutoApplied] = useState<Applied | null>(null);
  const [autoRunHandled, setAutoRunHandled] = useState(false);
  if (!autoRunHandled) {
    setAutoRunHandled(true);
    // #1537 F-DASH-10：首屏若已由 URL/预填进入 applied，则后续后退回空白 URL 不再延迟触发
    // 本地快照自动运行；只有首屏本身是空白报表时才恢复上次配置。
    if (!applied && !prefill) {
      const last = readLastConfig();
      if (last) {
        const snapshot: Applied = {
          dims: last.dims,
          dateRange: last.dateRange,
          filters: last.filters,
          timeBasis: last.timeBasis,
        };
        setAutoApplied(snapshot);
        setGroups([...last.dims, "", "", "", ""].slice(0, 5) as Array<GroupingDim | "">);
        setFilters(last.filters);
        setDateRange(last.dateRange);
        setTimeBasis(last.timeBasis ?? "conversion");
        setAutoRan(true);
      }
    }
  }
  /** 有效 applied：URL/预填优先，否则首屏自动运行的本地快照。 */
  const activeApplied = applied ?? autoApplied;
  // #1537：一旦 URL/预填进入已应用态，自动恢复快照只属于首屏；后退回空白 URL 时不能继续显示旧报表。
  if (applied && autoApplied) setAutoApplied(null);

  // #14/#230：自定义指标来自管理员投影；可选列失败回退空列表。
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

  const dims = useMemo(() => groups.filter((g): g is GroupingDim => Boolean(g)), [groups]);
  const draftRumOnly = isRumOnlyQuery(dims, filters);
  const hasAeOnlyDraft =
    !draftRumOnly &&
    (dims.some((d) => !isRumCompatibleDim(d)) ||
      Object.entries(filters).some(
        ([k, v]) => Boolean(v) && !isRumCompatibleFilterDim(k as Parameters<typeof isRumCompatibleFilterDim>[0]),
      ));
  const activeRumOnly = isRumOnlyQuery(activeApplied?.dims, activeApplied?.filters);

  // #36：分组数可超服务端单页上限——循环取页直到取完（安全上限 20k 组）。
  // 取完才把 rows.length 当真实总数；触顶仍未取完时界面明示截断，不再静默丢行。
  const query = useQuery({
    queryKey: ["create-report", activeApplied],
    queryFn: ({ signal }) => {
      const now = Date.now();
      // 用 activeApplied.dims，不用草稿 groups（草稿同步可能在查询发出后才完成）。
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
  // #141/C01：页码按真实行数收敛（safePage），非零结果 from/to 恒满足 1 ≤ from ≤ to ≤ total，0 行为 0–0。
  const maxPageIndex = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const safePage = Math.min(page, maxPageIndex);
  const pageRows = rows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const conversionsAvailable =
    !activeRumOnly &&
    hasConversionMetrics(activeApplied?.dims, activeApplied?.filters) &&
    query.data?.conversionMetricsAvailable !== false;
  const shown = orderedColumns(metrics, visibleKeys).map((metric) => ({
    ...metric,
    text: (row: GroupedRow) =>
      displayReportMetric(metric.key, conversionsAvailable, () => metric.text(row), metric.ast, {
        rumOnly: activeRumOnly,
      }),
    render: (row: GroupedRow) =>
      displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row), metric.ast, {
        rumOnly: activeRumOnly,
      }),
  }));

  const create = () => {
    if (dims.length === 0) return;
    changePage(0);
    // #141：Create 即把 applied（dims/filters/日期）push 进 URL——后退回到 Create 前的空白报表。
    const next = createReportQueryParams(new URLSearchParams(window.location.search), {
      dims,
      filters: { ...filters },
      timeBasis,
    });
    next.delete("range");
    next.delete("since");
    next.delete("until");
    if (dateRange.kind === "custom") {
      const values = customRangeToQueryValues(dateRange.range);
      next.set("since", values.since);
      next.set("until", values.until);
    } else if (dateRange.key !== "24h") {
      next.set("range", dateRange.key);
    }
    setParams(next);
    // #492：记忆本次配置供下次首屏自动运行（重登/新会话后仍可达）。
    try {
      localStorage.setItem(
        LAST_CONFIG_KEY,
        JSON.stringify({
          dims,
          filters: { ...filters },
          range: dateRange.kind === "preset" ? dateRange.key : null,
          since: dateRange.kind === "custom" ? dateRange.range.sinceIso : null,
          until: dateRange.kind === "custom" ? dateRange.range.untilIso : null,
          timeBasis,
        }),
      );
    } catch {
      /* 存储不可用时跳过记忆 */
    }
  };

  const toggleChip = (dim: FilterableDim) => {
    if (openChip === dim) {
      setOpenChip(null);
      return;
    }
    setDateOpen(false);
    setOpenChip(dim);
    const parsed = splitReportFilter(filters[dim]);
    setChipOperator(parsed.op);
    setChipDraft(parsed.value);
  };

  useEffect(() => {
    if (!openChip) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (chipContainerRef.current?.contains(target)) return;
      if (chipPopoverRef.current?.contains(target)) return;
      setOpenChip(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpenChip(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openChip]);

  /**
   * #1537 follow-up / F-DASH-21：筛选只有一个提交口径——
   * 已有生效报表（URL / 预填 / 首屏自动快照）时立即更新 URL/查询；空白报表时先作为草稿，
   * 与分组/日期一样由 Create 一并提交。Chip Apply/Clear 与 FilterDialog Apply 共用本函数。
   */
  const applyFilters = (nextFilters: ReportFilters) => {
    setFilters(nextFilters);
    changePage(0);
    if (applied) {
      // #141/C04：已执行报表的筛选 Apply 只更新生效筛选，保留 URL 中 applied 分组与日期键；
      // 草稿分组/日期留待 Create 一起提交（dims 变化时上方分组同步才触发，此处不覆盖草稿）。
      setParams(
        createReportQueryParams(new URLSearchParams(window.location.search), {
          dims: applied.dims,
          filters: nextFilters,
          timeBasis: applied.timeBasis,
        }),
      );
    } else if (autoApplied) {
      // #492：首屏自动运行的本地快照不写 URL；筛选即时作用于该快照查询，保持与已应用报表一致。
      setAutoApplied({ ...autoApplied, filters: nextFilters });
    }
  };

  const commitChip = () => {
    if (!openChip) return;
    const dim = openChip;
    const next = { ...filters };
    const trimmed = chipDraft.trim();
    if (trimmed) next[dim] = encodeReportFilter(chipOperator, trimmed);
    else delete next[dim];
    applyFilters(next);
    setOpenChip(null);
  };

  const [selectedRows, setSelectedRows] = useState<Record<string, BulkBlockItem>>({});
  const selectionKey = activeApplied
    ? JSON.stringify([
        activeApplied.dims,
        Object.keys(activeApplied.filters)
          .sort()
          .map((key) => [key, activeApplied.filters[key as Dim]]),
        activeApplied.dateRange,
        activeApplied.timeBasis ?? "conversion",
      ])
    : "";
  const [selectionKeyState, setSelectionKeyState] = useState(selectionKey);
  if (selectionKeyState !== selectionKey) {
    setSelectionKeyState(selectionKey);
    setSelectedRows({});
  }
  const activeBlockTarget = useMemo(() => {
    const dimsList = activeApplied?.dims ?? [];
    const blockIdx = dimsList.findIndex((d) => blockRuleTypeForDim(d) !== null);
    const blockType = blockIdx >= 0 ? blockRuleTypeForDim(dimsList[blockIdx]) : null;
    const campIdx = dimsList.indexOf("campaignId");
    const hasCamp = campIdx >= 0 || Boolean(activeApplied?.filters?.campaignId);
    return blockType && hasCamp ? { blockIdx, blockType, campIdx } : null;
  }, [activeApplied]);

  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = () => {
    if (query.data?.truncated || query.isFetching || query.error) return;
    downloadRowsCsvAndRecord(
      `report-${(activeApplied?.dims ?? []).join("-") || "none"}.csv`,
      rows,
      (items) =>
        toCsv(items, activeApplied?.dims ?? [], shown, gridOrder, query.data?.labels ?? {}, (d) => dimLabel(d, t)),
      { onNotice: setExportNote },
    );
  };

  const titleForCreate = dims.length === 0 ? t("report.create.createDisabledTitle") : t("report.create.createTitle");

  return (
    <section>
      <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="page-title !m-0 min-w-0">{t("report.create.heading")}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="tc-btn tc-btn-primary shrink-0"
            onClick={create}
            disabled={dims.length === 0}
            aria-describedby={dims.length === 0 ? "create-report-create-hint" : undefined}
            title={titleForCreate}
          >
            {t("report.create.create")}
          </button>
          {dims.length === 0 && (
            <span id="create-report-create-hint" className="sr-only">
              {t("report.create.createDisabledTitle")}
            </span>
          )}
          <SavedReportsPopover
            canSave={dims.length > 0}
            currentConfig={{
              dims,
              filters: Object.fromEntries(
                Object.entries(filters).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
              ),
              range: dateRange.kind === "preset" ? dateRange.key : null,
              since: dateRange.kind === "custom" ? dateRange.range.sinceIso : null,
              until: dateRange.kind === "custom" ? dateRange.range.untilIso : null,
              timeBasis,
              columns: visible,
            }}
            onApply={(preset) => {
              const nextDims = preset.dims.filter((d): d is GroupingDim => GROUPING_DIMS.includes(d as GroupingDim));
              if (nextDims.length === 0) return;
              const nextFilters = Object.fromEntries(
                Object.entries(preset.filters).filter(([k]) => FILTERABLE_DIMS.includes(k as FilterableDim)),
              ) as ReportFilters;
              const nextBasis = preset.timeBasis === "click" ? "click" : "conversion";
              const custom = customRangeFromQueryValues(preset.since, preset.until);
              const nextRange: DateRangeValue = custom
                ? { kind: "custom", range: custom }
                : { kind: "preset", key: presetRange(preset.range) ?? "24h" };
              setGroups([...nextDims, "", "", "", ""].slice(0, 5) as Array<GroupingDim | "">);
              setFilters(nextFilters);
              setTimeBasis(nextBasis);
              setDateRange(nextRange);
              if (preset.columns?.length) changeColumns(preset.columns);
              changePage(0);
              const next = createReportQueryParams(new URLSearchParams(window.location.search), {
                dims: nextDims,
                filters: nextFilters,
                timeBasis: nextBasis,
              });
              next.delete("range");
              next.delete("since");
              next.delete("until");
              if (nextRange.kind === "custom") {
                const values = customRangeToQueryValues(nextRange.range);
                next.set("since", values.since);
                next.set("until", values.until);
              } else if (nextRange.key !== "24h") {
                next.set("range", nextRange.key);
              }
              setParams(next);
            }}
          />
          <button
            type="button"
            aria-label={t("report.create.refresh")}
            className="tc-btn tc-icon-btn"
            onClick={() => {
              changePage(0);
              void query.refetch();
            }}
            disabled={!activeApplied || query.isFetching}
          >
            <Icon name="refresh" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
          </button>
          <ColumnPicker
            columns={metrics.map((m) => ({ key: m.key, label: m.label }))}
            visible={visibleKeys}
            onChange={changeColumns}
            onReorder={columns.reorder}
            onToggle={(key) =>
              changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key])
            }
            onReset={() => {
              changeColumns(DEFAULT_VISIBLE);
              columns.reset([...dimensionKeys, ...DEFAULT_VISIBLE]);
            }}
          />
        </div>
      </header>

      <div ref={chipContainerRef} className="flex flex-wrap items-center gap-2">
        {CHIPS.map((chip) =>
          chip.disabled ||
          !chip.dim ||
          (draftRumOnly && !isRumCompatibleFilterDim(chip.dim)) ||
          (hasAeOnlyDraft && (chip.dim === "rumHost" || chip.dim === "rumPath")) ? (
            <button
              key={chip.i18nKey}
              type="button"
              className="tc-btn"
              aria-disabled="true"
              aria-label={`${t(chip.i18nKey)} — ${t("report.chip.notCaptured", { label: t(chip.i18nKey) })}`}
              style={{ color: "var(--tc-border-strong)", background: "var(--tc-active)", cursor: "not-allowed" }}
              onClick={(event) => event.preventDefault()}
              title={t("report.chip.notCaptured", { label: t(chip.i18nKey) })}
            >
              {t(chip.i18nKey)}
            </button>
          ) : (
            <Popover
              key={chip.dim}
              opened={openChip === chip.dim}
              onChange={(opened) => {
                if (!opened && openChip === chip.dim) setOpenChip(null);
              }}
              position="bottom-start"
              width={272}
              withinPortal={typeof document !== "undefined"}
              zIndex={Z_INDEX.popover}
              middlewares={{ flip: true, shift: { padding: 12 } }}
              shadow="lg"
            >
              <Popover.Target>
                <button
                  type="button"
                  className="tc-btn"
                  aria-expanded={openChip === chip.dim}
                  onClick={() => toggleChip(chip.dim!)}
                  style={
                    filters[chip.dim]
                      ? { background: "var(--tc-active)", borderColor: "var(--tc-border-strong)" }
                      : undefined
                  }
                >
                  {t(chip.i18nKey)}
                  <span aria-hidden="true" className="text-[10px] text-[var(--tc-muted)]">
                    ▾
                  </span>
                </button>
              </Popover.Target>
              <Popover.Dropdown
                ref={chipPopoverRef}
                p="sm"
                className="border border-[var(--tc-border)] bg-[var(--tc-surface)]"
                style={{ maxWidth: "calc(100vw - 24px)" }}
              >
                <label className="block text-xs text-[var(--tc-muted)]" htmlFor={`chip-op-${chip.dim}`}>
                  {t("report.chip.operator", { label: t(chip.i18nKey) })}
                </label>
                <select
                  id={`chip-op-${chip.dim}`}
                  className="tc-select mt-1 w-full"
                  value={chipOperator}
                  onChange={(e) => setChipOperator(e.target.value as ReportFilterOperator)}
                >
                  {REPORT_FILTER_OPERATORS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {t(option.i18nKey)}
                    </option>
                  ))}
                </select>
                <label className="mt-2 block text-xs text-[var(--tc-muted)]" htmlFor={`chip-${chip.dim}`}>
                  {t("report.chip.value", { label: t(chip.i18nKey) })}
                </label>
                <input
                  id={`chip-${chip.dim}`}
                  className="tc-input mt-1 w-full"
                  value={chipDraft}
                  autoFocus
                  onChange={(e) => setChipDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && commitChip()}
                />
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    className="tc-btn"
                    onClick={() => {
                      setChipDraft("");
                      const next = { ...filters };
                      delete next[chip.dim!];
                      applyFilters(next);
                      setOpenChip(null);
                    }}
                  >
                    {t("report.chip.clear")}
                  </button>
                  <button type="button" className="tc-btn tc-btn-primary" onClick={commitChip}>
                    {t("report.chip.apply")}
                  </button>
                </div>
              </Popover.Dropdown>
            </Popover>
          ),
        )}
        {/* #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 e2e 锚点。 */}
        {(() => {
          const dateText =
            dateRange.kind === "custom"
              ? (() => {
                  const values = customRangeToQueryValues(dateRange.range);
                  return `${values.since} → ${values.until}`;
                })()
              : (RANGES.find((r) => r.key === dateRange.key)?.label ?? "Today");
          return (
            <div className="relative">
              <button
                type="button"
                aria-label={`${t("report.create.calendar")}: ${dateText}`}
                className="tc-select flex h-[36px] w-[170px] items-center justify-between px-3 text-left"
                aria-expanded={dateOpen}
                onClick={() => {
                  setOpenChip(null);
                  setDateOpen((v) => !v);
                }}
              >
                <span className="truncate">{dateText}</span>
                <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
              </button>
              {dateOpen && (
                <DateRange
                  ariaLabel={t("report.create.calendar")}
                  value={dateRange}
                  onChange={(v) => {
                    setDateRange(v);
                  }}
                  onClose={() => setDateOpen(false)}
                />
              )}
            </div>
          );
        })()}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-5">
        <Link to="/reports/clicks" className="tc-link inline-flex items-center gap-1">
          <Icon name="external" width={14} height={14} /> {t("report.create.clicksLog")}
        </Link>
        <Link to="/reports/conversions" className="tc-link inline-flex items-center gap-1">
          <Icon name="external" width={14} height={14} /> {t("report.create.conversionsLog")}
        </Link>
        {Object.keys(filters).length > 0 && (
          <span
            className="min-w-0 break-all text-xs text-[var(--tc-muted)]"
            data-testid="create-report-filters-summary"
            data-filter-state={activeApplied ? "applied" : "draft"}
          >
            {t("report.create.filtersPrefix")}{" "}
            {Object.entries(filters)
              .map(([k, v]) => `${dimLabel(k as GroupingDim, t)}=${v}`)
              .join(", ")}
          </span>
        )}
      </div>

      <div className="mt-[14px] flex flex-wrap items-center gap-2">
        {groups.map((g, i) => {
          const used = new Set(groups.filter((x): x is GroupingDim => Boolean(x)));
          return (
            <div key={i} className="flex items-center gap-2">
              {i > 0 && <span className="text-[var(--tc-text-muted)]">›</span>}
              <select
                aria-label={t("report.create.groupingLabel", { n: i + 1 })}
                className="tc-select w-[160px]"
                value={g}
                onChange={(e) => {
                  const value = e.target.value as GroupingDim | "";
                  setGroups((cur) => cur.map((x, idx) => (idx === i ? value : x)));
                  changePage(0);
                }}
              >
                <option value="">{t("report.create.grouping")}</option>
                {GROUPING_DIMS.filter((d) => d === g || !used.has(d)).map((d) => (
                  <option
                    key={d}
                    value={d}
                    disabled={
                      (draftRumOnly && d !== g && !isRumCompatibleDim(d)) ||
                      (hasAeOnlyDraft && d !== g && (d === "rumHost" || d === "rumPath"))
                    }
                  >
                    {dimLabel(d, t)}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
        <button
          type="button"
          className="tc-btn"
          onClick={() => setFiltersOpen(true)}
          title={t("report.create.filtersTitle")}
        >
          {t("report.create.filters")}
        </button>
        <div className="tc-seg" role="group" aria-label="Time basis" data-testid="create-report-time-basis">
          <button type="button" aria-pressed={timeBasis === "conversion"} onClick={() => setTimeBasis("conversion")}>
            Conversion time
          </button>
          <button type="button" aria-pressed={timeBasis === "click"} onClick={() => setTimeBasis("click")}>
            Click time
          </button>
        </div>
      </div>

      {filtersOpen && (
        <FilterDialog
          scope="report"
          allowedKeys={
            draftRumOnly ? ["campaignId", "landingId", "country", "device", "browser", "rumHost", "rumPath"] : undefined
          }
          excludeKeys={hasAeOnlyDraft ? ["rumHost", "rumPath"] : undefined}
          value={reportFiltersToRules(filters)}
          onClose={() => setFiltersOpen(false)}
          onApply={(rules) => {
            applyFilters(reportRulesToFilters(rules));
            setFiltersOpen(false);
          }}
        />
      )}

      {(activeRumOnly || draftRumOnly) && (
        <p role="status" data-testid="create-report-rum-only-notice" className="mt-4 text-sm text-[var(--tc-muted)]">
          {t("report.notice.rumOnlyUnavailable", {
            defaultValue:
              "RUM-only mode (rumHost / rumPath): only shared/time/RUM dimensions and Web Performance metrics are available; click, conversion, cost, and Worker avg metrics are shown as —.",
          })}
        </p>
      )}
      {activeApplied && !activeRumOnly && !conversionsAvailable && (
        <p role="status" className="mt-4 text-sm text-[var(--tc-muted)]">
          {t("report.notice.conversionUnavailable")}
        </p>
      )}
      {(query.data?.currencies?.length ?? 0) > 1 && (
        <p role="status" data-testid="report-currency-mixed" className="mt-4 text-sm text-[var(--tc-muted)]">
          多币种混算：{query.data!.currencies!.join(" / ")}（未换汇，金额按原币相加）
        </p>
      )}

      <div className="mt-[12px]">
        {exportNote && (
          <p role="status" data-testid="export-note" className="mb-3 text-sm">
            {exportNote}
          </p>
        )}
        <QueryErrorNotice
          scope="report"
          error={query.error}
          fetching={query.isFetching}
          onRetry={() => query.refetch()}
        />
        {autoRan && (
          <p role="status" className="mb-3 text-sm text-[var(--tc-muted)]">
            {t("report.create.autoRanNote")}
          </p>
        )}
        {query.data?.truncated && (
          <p
            role="status"
            className="mb-2 rounded border border-[var(--tc-border-strong)] bg-[var(--tc-active)] p-3 text-sm text-[var(--tc-text-muted)]"
          >
            {t("report.create.truncated", { max: REPORT_MAX_ROWS })}
          </p>
        )}
        {/* #662 R2：请求窗口早于 AE 90 天保留 → 统计只含最近一段，必须明示截断不静默。 */}
        {query.data?.coverageTruncated && (
          <p
            role="status"
            data-testid="retention-truncated"
            className="mb-2 rounded border border-[var(--tc-border-strong)] bg-[var(--tc-active)] p-3 text-sm text-[var(--tc-text-muted)]"
          >
            {t("report.retention.truncated", { retentionDays: query.data.coverageRetentionDays ?? 90 })}
          </p>
        )}
        {query.data?.rangeSource && (
          <p
            role="status"
            data-testid="report-range-source"
            className="mb-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2.5 text-xs text-[var(--tc-text-muted)]"
          >
            {query.data.rangeSource === "d1"
              ? "Historical source: D1 hourly rollup (click_stats_hourly)"
              : query.data.rangeSource === "d1+ae"
                ? "Layered source: D1 hourly rollup (click_stats_hourly) + Analytics Engine (today)"
                : "Source: Analytics Engine (live/recent)"}
            {query.data.rangeCoverageComplete === false ? " · Rollup coverage incomplete" : ""}
          </p>
        )}
        <ReportBulkBlockBar
          items={Object.values(selectedRows)}
          onClear={() => setSelectedRows({})}
          onBlocked={() => setSelectedRows({})}
        />
        <ReportGrid
          rows={rows}
          page={safePage}
          pageSize={pageSize}
          onSortChange={() => changePage(0)}
          getKey={(r) => r.values.join("|")}
          emptyText={
            activeApplied
              ? query.isLoading
                ? t("report.create.loading")
                : t("report.create.noData")
              : t("report.create.selectGroupingHint")
          }
          testId="report-table"
          handle
          columnOrder={gridOrder}
          onColumnOrderChange={columns.reorder}
          totalsRow={
            activeApplied && shown.length > 0
              ? {
                  cells: [
                    ...(activeBlockTarget ? [""] : []),
                    ...(activeApplied.dims ?? []).map((_, i) =>
                      i === 0
                        ? query.data?.truncated
                          ? t("report.create.totalsPartial")
                          : t("report.create.totals")
                        : "",
                    ),
                    ...shown.map((m) =>
                      displayReportMetric(m.key, conversionsAvailable, () => totalCell(m.key, rows), m.ast, {
                        rumOnly: activeRumOnly,
                      }),
                    ),
                    ...(actionableEntityForDim(activeApplied.dims?.[0]) ||
                    (activeApplied.dims?.some((d) => blockRuleTypeForDim(d) !== null) &&
                      (Boolean(activeApplied.filters?.campaignId) || activeApplied.dims.includes("campaignId")))
                      ? [""]
                      : []),
                  ],
                }
              : undefined
          }
          columns={[
            ...(activeBlockTarget
              ? [
                  {
                    key: "__select",
                    label: "",
                    width: 34,
                    render: (r: GroupedRow) => {
                      const rowKey = r.values.join("|");
                      const campId =
                        (activeBlockTarget.campIdx >= 0
                          ? r.values[activeBlockTarget.campIdx]
                          : activeApplied?.filters?.campaignId) ?? "";
                      const val = r.values[activeBlockTarget.blockIdx] ?? "";
                      if (!campId || !val || val === "(empty)" || val === "—") return null;
                      const checked = Boolean(selectedRows[rowKey]);
                      return (
                        <input
                          type="checkbox"
                          aria-label={`Select ${val}`}
                          checked={checked}
                          onChange={(e) => {
                            const nextChecked = e.target.checked;
                            setSelectedRows((cur) => {
                              const next = { ...cur };
                              if (nextChecked) {
                                next[rowKey] = {
                                  campaignId: campId,
                                  ruleType: activeBlockTarget.blockType,
                                  value: val,
                                };
                              } else {
                                delete next[rowKey];
                              }
                              return next;
                            });
                          }}
                        />
                      );
                    },
                  },
                ]
              : []),
            ...(activeApplied?.dims ?? []).map((d, i) => ({
              key: `dim-${d}`,
              label: dimLabel(d, t),
              sortValue: (r: GroupedRow) => r.values[i] ?? "",
              width: estimateAutoColumnWidth(d, dimLabel(d, t), pageRows, (r) =>
                query.data?.labels?.[d]?.[r.values[i]]
                  ? entityLabel(query.data.labels[d][r.values[i]], r.values[i])
                  : groupingValueText(d, r.values[i] ?? "", t) || "—",
              ),
              render: (r: GroupedRow) => {
                const fullText = query.data?.labels?.[d]?.[r.values[i]]
                  ? entityLabel(query.data.labels[d][r.values[i]], r.values[i])
                  : groupingValueText(d, r.values[i] ?? "", t) || "—";
                return (
                  <span className="block max-w-[280px] truncate" title={fullText.length > 20 ? fullText : undefined}>
                    {ENTITY_DIMENSION_KEYS.has(d as Dim) ? (
                      <EntityRefLink entity={dimensionEntity(d)!} id={r.values[i]} label={fullText} />
                    ) : dimensionKindForColumn(d as Dim) ? (
                      <DimensionValue
                        kind={dimensionKindForColumn(d as Dim)!}
                        value={r.values[i] || t("report.unknownDimension")}
                      />
                    ) : (
                      fullText
                    )}
                  </span>
                );
              },
            })),
            ...shown.map((m) => ({
              key: m.key,
              label: m.label,
              align: "right" as const,
              sortValue: m.sortValue,
              width: estimateAutoColumnWidth(m.key, m.label, pageRows, (r) => m.text(r)),
              render: m.render,
            })),
            ...(actionableEntityForDim(activeApplied?.dims?.[0]) ||
            (activeApplied?.dims?.some((d) => blockRuleTypeForDim(d) !== null) &&
              (Boolean(activeApplied.filters?.campaignId) || activeApplied.dims.includes("campaignId")))
              ? [
                  {
                    key: "__actions",
                    label: "Action",
                    align: "right" as const,
                    width: 88,
                    render: (r: GroupedRow) => {
                      const dimsList = activeApplied!.dims;
                      const primaryDim = dimsList[0];
                      const entity = actionableEntityForDim(primaryDim);
                      const blockIdx = dimsList.findIndex((d) => blockRuleTypeForDim(d) !== null);
                      const blockType = blockIdx >= 0 ? blockRuleTypeForDim(dimsList[blockIdx]) : null;
                      const campIdx = dimsList.indexOf("campaignId");
                      const campId = (campIdx >= 0 ? r.values[campIdx] : activeApplied?.filters?.campaignId) ?? "";
                      if (blockType && campId && campId !== "(empty)") {
                        const val = r.values[blockIdx] ?? "";
                        if (val && val !== "(empty)" && val !== "—") {
                          return <ReportRowBlockButton campaignId={campId} ruleType={blockType} value={val} />;
                        }
                      }
                      const id = r.values[0];
                      if (!entity || !id || id === "(empty)" || id === "—") return null;
                      const label = query.data?.labels?.[primaryDim]?.[id]
                        ? entityLabel(query.data.labels[primaryDim][id], id)
                        : id;
                      return <ReportRowPauseButton target={{ entity, id, label }} />;
                    },
                  },
                ]
              : []),
          ]}
        />
      </div>

      <MantinePager
        pageSize={pageSize}
        onPageSize={(n) => {
          setPageSize(n);
          changePage(0);
        }}
        from={rows.length === 0 ? 0 : safePage * pageSize + 1}
        to={Math.min(rows.length, (safePage + 1) * pageSize)}
        total={query.data?.truncated ? undefined : rows.length}
        hasPrev={safePage > 0}
        hasNext={(safePage + 1) * pageSize < rows.length}
        onPrev={() => changePage(page - 1)}
        onNext={() => changePage(page + 1)}
        page={safePage + 1}
        onPage={(next) => changePage(next - 1)}
        onExport={exportCsv}
        exportDisabled={rows.length === 0 || query.data?.truncated || query.isFetching || Boolean(query.error)}
      />

      {/* #546：AE 采样加权与 14 KiB 超限丢弃披露（估算口径，不当作结算精确数）。 */}
      <p className="mt-3 text-xs text-[var(--tc-muted)]" data-testid="sampling-disclosure">
        {t("report.sampling.notice")}
      </p>
    </section>
  );
}
