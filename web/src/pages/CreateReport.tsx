import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import QueryErrorNotice from "../components/QueryErrorNotice";

import ColumnPicker from "../components/ColumnPicker";
import { orderedColumns, resolveGridOrder } from "../lib/column-order";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DimensionValue from "../components/DimensionValue";
import EntityRefLink from "../components/EntityRefLink";
import { dimensionKindForColumn } from "../lib/dimension-visuals";
import { dimensionEntity } from "../lib/entity-link";
import FilterDialog from "../components/FilterDialog";
import DateRange, { rangeSinceIso, rangeUntilIso, type DateRangeValue } from "../components/DateRange";
import MantinePager from "../components/MantinePager";
import TcMantineProvider from "../components/TcMantineProvider";
import ReportGrid from "../components/ReportGrid";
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
  CONVERSION_METRICS_NOTICE,
  displayReportMetric,
  hasConversionMetrics,
} from "../../../shared/report-capabilities";
import {
  DIMS,
  DIM_LABEL,
  RANGES,
  ENTITY_DIMENSION_KEYS,
  fetchGroupedReportPages,
  reportFiltersToRules,
  reportRulesToFilters,
  fmtInt,
  fmtMoney,
  fmtPct,
  presetRange,
  type Dim,
  type GroupedRow,
  type ReportFilters,
  type RangeKey,
} from "../lib/report";
import { useDisplayCurrency } from "../lib/display-currency";
import { customRangeFromQueryValues, customRangeToQueryValues } from "../lib/calendar";
// #141：applied 报表（分组/筛选/日期）入 URL——reload、分享、后退均可恢复同视图。
import { createReportQueryParams, parseCreateReportQuery } from "../lib/report-url-state";
import i18n from "../lib/i18n";

interface MetricColumn {
  key: string;
  ast?: MetricAst | null;
  label: string;
  /** CSV 导出用纯文本（display 走 render，可含条件格式标记）。 */
  text: (r: GroupedRow) => string;
  render: (r: GroupedRow) => ReactNode;
}

// #54 B3：revenue/profit/roi 条件染色（红绿+▲▼ 双通道）；Cost/CR/EPC 保持中性。
const BASE_METRICS: MetricColumn[] = [
  { key: "clicks", label: "Clicks", text: (r) => fmtInt(r.clicks), render: (r) => fmtInt(r.clicks) },
  { key: "uniques", label: "UC (campaign)", text: (r) => fmtInt(r.uniques), render: (r) => fmtInt(r.uniques) },
  { key: "conversions", label: "Conv.", text: (r) => fmtInt(r.conversions), render: (r) => fmtInt(r.conversions) },
  ...(["sales", "leads", "rejected"] as const).map((key) => ({
    key,
    label: key[0].toUpperCase() + key.slice(1),
    text: (r: GroupedRow) => fmtInt(r[key]),
    render: (r: GroupedRow) => fmtInt(r[key]),
  })),
  { key: "cpc", label: "CPC", text: (r: GroupedRow) => fmtMoney(r.cpc), render: (r: GroupedRow) => fmtMoney(r.cpc) },
  { key: "cost", label: "Cost", text: (r) => fmtMoney(r.cost), render: (r) => fmtMoney(r.cost) },
  {
    key: "revenue",
    label: "Revenue (confirmed)",
    text: (r) => fmtMoney(r.revenue),
    render: (r) => <ToneValue value={r.revenue} text={fmtMoney(r.revenue)} />,
  },
  {
    key: "profit",
    label: "Profit/Loss (confirmed)",
    text: (r) => fmtMoney(r.profit),
    render: (r) => <ToneValue value={r.profit} text={fmtMoney(r.profit)} />,
  },
  {
    key: "roi",
    label: "ROI (confirmed)",
    text: (r) => fmtPct(r.roi),
    render: (r) => <ToneValue value={r.roi} text={fmtPct(r.roi)} />,
  },
  { key: "cr", label: "CR", text: (r) => fmtPct(r.cr), render: (r) => fmtPct(r.cr) },
  { key: "epc", label: "EPC (confirmed)", text: (r) => fmtMoney(r.epc), render: (r) => fmtMoney(r.epc) },
  { key: "payout", label: "Payout", text: (r) => fmtMoney(r.payout), render: (r) => fmtMoney(r.payout) },
  { key: "bots", label: "Bots", text: (r) => fmtInt(r.bots), render: (r) => fmtInt(r.bots) },
];

// #46：报表 Σ 聚合尾行。计数/金额 = 逐行求和；比率列不能加总——由分子分母重算：
// CR = Σ 转化/Σ 点击、ROI = Σ profit/Σ cost、EPC = Σ revenue/Σ 点击（口径注释留档）。
// 自定义指标列公式各异，无法安全聚合，Σ 显示 "—"。
const REPORT_SUM_KEYS = new Set([
  "sales",
  "leads",
  "rejected",
  "clicks",
  "uniques",
  "conversions",
  "cost",
  "revenue",
  "profit",
  "payout",
  "bots",
]);

function reportTotals(key: string, rows: GroupedRow[]): string {
  if (rows.length === 0) return "—";
  if (!REPORT_SUM_KEYS.has(key) && key !== "roi" && key !== "cr" && key !== "epc" && key !== "cpc") return "—";
  const sum = (pick: (r: GroupedRow) => number) => rows.reduce((acc, r) => acc + pick(r), 0);
  const clicks = sum((r) => r.clicks);
  const conversions = sum((r) => r.conversions);
  const cost = sum((r) => r.cost);
  const revenue = sum((r) => r.revenue);
  const profit = sum((r) => r.profit);
  switch (key) {
    case "clicks":
      return fmtInt(clicks);
    case "uniques":
      return fmtInt(sum((r) => r.uniques));
    case "sales":
    case "leads":
    case "rejected":
      return fmtInt(sum((r) => r[key]));
    case "conversions":
      return fmtInt(conversions);
    case "bots":
      return fmtInt(sum((r) => r.bots));
    case "payout":
      return fmtMoney(sum((r) => r.payout));
    case "cost":
      return fmtMoney(cost);
    case "revenue":
      return fmtMoney(revenue);
    case "profit":
      return fmtMoney(profit);
    case "cr":
      return clicks > 0 ? fmtPct(conversions / clicks) : "—";
    case "roi":
      return cost > 0 ? fmtPct(profit / cost) : "—";
    case "cpc":
      return clicks > 0 ? fmtMoney(cost / clicks) : "—";
    case "epc":
      return clicks > 0 ? fmtMoney(revenue / clicks) : "—";
    default:
      return "—";
  }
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
  };
}

// #170：报表过滤操作符（与服务端 eq/neq/in/not_in 及 `<op>:<value>` 编码一致）。
type ReportFilterOperator = "eq" | "neq" | "in" | "not_in";
const REPORT_FILTER_OPERATORS: ReadonlyArray<{ value: ReportFilterOperator; label: string }> = [
  { value: "eq", label: "Equals" },
  { value: "neq", label: "Not equals" },
  { value: "in", label: "In list (comma separated)" },
  { value: "not_in", label: "Not in list (comma separated)" },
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

const CHIPS: Array<{ dim?: Dim; label: string; disabled?: boolean }> = [
  { dim: "sourceId", label: "Source" },
  { dim: "flowId", label: "Flow" },
  { dim: "country", label: "GEO" },
  { label: "Connection", disabled: true },
  { dim: "device", label: "Device" },
  { label: "IP", disabled: true },
  { dim: "subId", label: "Sub ID" },
  { label: "Params", disabled: true },
];

/** 参考 Create report 默认可见度量：Clicks / UC / Conv. / ROI（其余由列设置打开）。 */
const DEFAULT_VISIBLE = ["clicks", "uniques", "conversions", "roi"];
const COLUMN_PREFERENCES = {
  storageKey: "create-report.columns.v1",
  defaultColumns: DEFAULT_VISIBLE,
  availableColumns: BASE_METRICS.map((column) => column.key),
  allowAdditionalKey: (key: string) => key.startsWith("custom:") && key.length > 7,
};

// #36 分页取全量：单页 2000 组、安全上限 2 万组（触顶仍未完则明示截断）。
const REPORT_PAGE_LIMIT = 2000;
const REPORT_MAX_ROWS = 20_000;

interface Applied {
  dims: Dim[];
  dateRange: DateRangeValue;
  filters: ReportFilters;
}

function toCsv(
  rows: GroupedRow[],
  dims: Dim[],
  metrics: Array<Pick<MetricColumn, "key" | "label" | "text">>,
  order: readonly string[],
  labels: Record<string, Record<string, string>>,
): string {
  const catalog = [
    ...dims.map((dim, index) => ({
      key: `dim-${dim}`,
      label: DIM_LABEL[dim],
      text: (row: GroupedRow) => {
        const value = row.values[index] ?? "";
        return ENTITY_DIMENSION_KEYS.has(dim) ? entityLabel(labels[dim]?.[value], value) : value;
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

export default function CreateReport() {
  useDisplayCurrency();
  const [params, setParams] = useSearchParams();
  // #25：对象列表行级报表入口 `/reports/create?dim=<dim>&value=<id>`。
  // 只接受 AE 维度白名单；非法 dim 忽略并回落到空白报表。
  const prefill = useMemo(() => {
    const dim = params.get("dim") as Dim | null;
    const value = (params.get("value") ?? "").trim().slice(0, 128);
    return dim && DIMS.includes(dim) && value ? { dim, value } : null;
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
      };
    }
    return prefillApplied;
  }, [urlState, params, prefillApplied]);
  const [groups, setGroups] = useState<Array<Dim | "">>(() =>
    prefill ? [prefill.dim, "", "", "", ""] : ["", "", "", "", ""],
  );
  const [filters, setFilters] = useState<ReportFilters>(() => (prefill ? { [prefill.dim]: prefill.value } : {}));
  const [filtersOpen, setFiltersOpen] = useState(false);
  // #53：Calendar select 换统一 DateRange 组件；dateRange = 弹窗前状态，applied 截图进 Applied。
  const [dateRange, setDateRange] = useState<DateRangeValue>({ kind: "preset", key: "24h" as RangeKey });
  const [dateOpen, setDateOpen] = useState(false);
  const [openChip, setOpenChip] = useState<Dim | null>(null);
  const [chipDraft, setChipDraft] = useState("");
  // #170：过滤操作符（服务端认 eq/neq/in/not_in；编码为 `<op>:<value>`，无前缀=eq）。
  const [chipOperator, setChipOperator] = useState<ReportFilterOperator>("eq");
  const [pageSize, setPageSize] = useState(25);
  const [pageState, setPageState] = useState<{ signature: string; page: number }>({ signature: "", page: 0 });
  const [visible, setVisible] = useState(() => loadColumnPreferences(COLUMN_PREFERENCES));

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
    return `${applied.dims.join(",")}|${JSON.stringify(stableFilters)}|${date}`;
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
        const joined = cur.filter((x): x is Dim => Boolean(x)).join(",");
        if (joined === dimsKey) return cur;
        return [...urlState.dims, "", "", "", ""].slice(0, 5) as Array<Dim | "">;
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

  // #14/#230：自定义指标来自管理员投影；可选列失败回退空列表。
  const customMetrics = useQuery({
    queryKey: ["custom-metrics"],
    queryFn: ({ signal }) => fetchCustomMetrics(signal),
    staleTime: 60_000,
  });
  const metrics = useMemo(
    () => [...BASE_METRICS, ...compileMetrics(customMetrics.data ?? []).map(customColumn)],
    [customMetrics.data],
  );
  const dimensionKeys = (applied?.dims ?? []).map((dim) => `dim-${dim}`);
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

  const dims = useMemo(() => groups.filter((g): g is Dim => Boolean(g)), [groups]);

  // #36：分组数可超服务端单页上限——循环取页直到取完（安全上限 20k 组）。
  // 取完才把 rows.length 当真实总数；触顶仍未取完时界面明示截断，不再静默丢行。
  const query = useQuery({
    queryKey: ["create-report", applied],
    queryFn: ({ signal }) => {
      const now = Date.now();
      return fetchGroupedReportPages(applied!.dims, rangeSinceIso(applied!.dateRange, now), {
        signal,
        metrics: true,
        filters: applied!.filters,
        untilIso: rangeUntilIso(applied!.dateRange, now),
        maxRows: REPORT_MAX_ROWS,
        pageSize: REPORT_PAGE_LIMIT,
      });
    },
    enabled: Boolean(applied && applied.dims.length > 0),
    retry: false,
  });

  const rows = query.data?.rows ?? [];
  // #141/C01：页码按真实行数收敛（safePage），非零结果 from/to 恒满足 1 ≤ from ≤ to ≤ total，0 行为 0–0。
  const maxPageIndex = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const safePage = Math.min(page, maxPageIndex);
  const pageRows = rows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const conversionsAvailable =
    hasConversionMetrics(applied?.dims, applied?.filters) && query.data?.conversionMetricsAvailable !== false;
  const shown = orderedColumns(metrics, visibleKeys).map((metric) => ({
    ...metric,
    text: (row: GroupedRow) =>
      displayReportMetric(metric.key, conversionsAvailable, () => metric.text(row), metric.ast),
    render: (row: GroupedRow) =>
      displayReportMetric(metric.key, conversionsAvailable, () => metric.render(row), metric.ast),
  }));

  const create = () => {
    if (dims.length === 0) return;
    changePage(0);
    // #141：Create 即把 applied（dims/filters/日期）push 进 URL——后退回到 Create 前的空白报表。
    const next = createReportQueryParams(new URLSearchParams(window.location.search), {
      dims,
      filters: { ...filters },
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
  };

  const toggleChip = (dim: Dim) => {
    if (openChip === dim) {
      setOpenChip(null);
      return;
    }
    setOpenChip(dim);
    const parsed = splitReportFilter(filters[dim]);
    setChipOperator(parsed.op);
    setChipDraft(parsed.value);
  };

  const commitChip = () => {
    if (!openChip) return;
    const dim = openChip;
    setFilters((cur) => {
      const next = { ...cur };
      const trimmed = chipDraft.trim();
      if (trimmed) next[dim] = encodeReportFilter(chipOperator, trimmed);
      else delete next[dim];
      return next;
    });
    setOpenChip(null);
  };

  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = () => {
    if (query.data?.truncated || query.isFetching || query.error) return;
    downloadRowsCsvAndRecord(
      `report-${(applied?.dims ?? []).join("-") || "none"}.csv`,
      rows,
      (items) => toCsv(items, applied?.dims ?? [], shown, gridOrder, query.data?.labels ?? {}),
      { onNotice: setExportNote },
    );
  };

  return (
    <TcMantineProvider>
      <section>
        <header className="relative mb-[30px] h-[30.8px]">
          <h1 className="page-title" style={{ marginBottom: 0 }}>
            Report
          </h1>
          <button
            type="button"
            className="tc-btn tc-btn-primary absolute right-0 top-[8px] w-[72.6px]"
            onClick={create}
            disabled={dims.length === 0}
            title={dims.length === 0 ? "Select at least one grouping" : "Create report"}
          >
            Create
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-2">
          {CHIPS.map((chip) =>
            chip.disabled || !chip.dim ? (
              <button key={chip.label} type="button" className="tc-btn" disabled title={`${chip.label} 未采集`}>
                {chip.label}
              </button>
            ) : (
              <div key={chip.dim} className="relative">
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
                  {chip.label}
                  <span aria-hidden="true" className="text-[10px] text-[var(--tc-muted)]">
                    ▾
                  </span>
                </button>
                {openChip === chip.dim && (
                  <div className="absolute left-0 top-10 z-30 w-64 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 shadow-lg">
                    <label className="block text-xs text-[var(--tc-muted)]" htmlFor={`chip-op-${chip.dim}`}>
                      {chip.label} — operator
                    </label>
                    <select
                      id={`chip-op-${chip.dim}`}
                      className="tc-input mt-1 w-full"
                      value={chipOperator}
                      onChange={(e) => setChipOperator(e.target.value as ReportFilterOperator)}
                    >
                      {REPORT_FILTER_OPERATORS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <label className="block text-xs text-[var(--tc-muted)]" htmlFor={`chip-${chip.dim}`}>
                      {chip.label} — value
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
                          setFilters((cur) => {
                            const next = { ...cur };
                            delete next[chip.dim!];
                            return next;
                          });
                          setOpenChip(null);
                        }}
                      >
                        Clear
                      </button>
                      <button type="button" className="tc-btn tc-btn-primary" onClick={commitChip}>
                        Apply
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ),
          )}
          {/* #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 e2e 锚点。 */}
          <div className="relative">
            <button
              type="button"
              aria-label="Calendar"
              className="tc-select flex h-[36px] w-[170px] items-center justify-between px-3 text-left"
              aria-expanded={dateOpen}
              onClick={() => setDateOpen((v) => !v)}
            >
              <span className="truncate">
                {dateRange.kind === "custom"
                  ? `${dateRange.range.sinceIso.slice(0, 10)} → ${dateRange.range.untilIso.slice(0, 10)}`
                  : (RANGES.find((r) => r.key === dateRange.key)?.label ?? "Today")}
              </span>
              <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
            </button>
            {dateOpen && (
              <DateRange
                ariaLabel="Calendar"
                value={dateRange}
                onChange={(v) => {
                  setDateRange(v);
                }}
                onClose={() => setDateOpen(false)}
              />
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-5">
          <Link to="/reports/clicks" className="tc-link inline-flex items-center gap-1">
            <Icon name="external" width={14} height={14} /> Clicks log
          </Link>
          <Link to="/reports/conversions" className="tc-link inline-flex items-center gap-1">
            <Icon name="external" width={14} height={14} /> Conversions log
          </Link>
          {Object.keys(filters).length > 0 && (
            <span className="min-w-0 break-all text-xs text-[var(--tc-muted)]">
              Filters:{" "}
              {Object.entries(filters)
                .map(([k, v]) => `${DIM_LABEL[k as Dim]}=${v}`)
                .join(", ")}
            </span>
          )}
        </div>

        <div className="mt-[14px] flex flex-wrap items-center gap-2">
          {groups.map((g, i) => {
            const used = new Set(groups.filter((x): x is Dim => Boolean(x)));
            return (
              <div key={i} className="flex items-center gap-2">
                {i > 0 && <span className="text-[var(--tc-text-muted)]">›</span>}
                <select
                  aria-label={`Grouping ${i + 1}`}
                  className="tc-select w-[160px]"
                  value={g}
                  onChange={(e) => {
                    const value = e.target.value as Dim | "";
                    setGroups((cur) => cur.map((x, idx) => (idx === i ? value : x)));
                    changePage(0);
                  }}
                >
                  <option value="">Grouping</option>
                  {DIMS.filter((d) => d === g || !used.has(d)).map((d) => (
                    <option key={d} value={d}>
                      {DIM_LABEL[d]}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
          <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)} title="Edit report filters">
            Filters
          </button>
        </div>

        {filtersOpen && (
          <FilterDialog
            scope="report"
            value={reportFiltersToRules(filters)}
            onClose={() => setFiltersOpen(false)}
            onApply={(rules) => {
              const nextFilters = reportRulesToFilters(rules);
              setFilters(nextFilters);
              changePage(0);
              if (applied) {
                // #141/C04：已执行报表的 Apply 只更新生效筛选，保留 URL 中 applied 分组与日期键；
                // 草稿分组/日期留待 Create 一起提交（dims 变化时上方分组同步才触发，此处不覆盖草稿）。
                setParams(
                  createReportQueryParams(new URLSearchParams(window.location.search), {
                    dims: applied.dims,
                    filters: nextFilters,
                  }),
                );
              }
              setFiltersOpen(false);
            }}
          />
        )}

        {applied && !conversionsAvailable && (
          <p role="status" className="mt-4 text-sm text-[var(--tc-muted)]">
            {CONVERSION_METRICS_NOTICE}
          </p>
        )}

        <div className="mt-[12px] flex items-center gap-1">
          <ColumnPicker
            align="start"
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
          <button type="button" className="tc-btn tc-icon-btn" disabled title="Saved reports are not available yet">
            <Icon name="columns" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
          </button>
          <button
            type="button"
            aria-label="刷新"
            className="tc-btn tc-icon-btn"
            onClick={() => {
              changePage(0);
              void query.refetch();
            }}
            disabled={!applied || query.isFetching}
          >
            <Icon name="refresh" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
          </button>
        </div>

        <div className="mt-[16px]">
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
          {query.data?.truncated && (
            <p
              role="status"
              className="mb-2 rounded border border-[var(--tc-border-strong)] bg-[var(--tc-active)] p-3 text-sm text-[var(--tc-text-muted)]"
            >
              Result exceeds {REPORT_MAX_ROWS} groups; showing the first {REPORT_MAX_ROWS}. Narrow it down with Filters.
            </p>
          )}
          <ReportGrid
            rows={pageRows}
            getKey={(r) => r.values.join("|")}
            emptyText={applied ? (query.isLoading ? "Loading…" : "No data") : "Select grouping and press Create"}
            testId="report-table"
            handle
            columnOrder={gridOrder}
            onColumnOrderChange={columns.reorder}
            totalsRow={
              applied && shown.length > 0
                ? {
                    cells: [
                      ...(applied.dims ?? []).map((_, i) =>
                        i === 0 ? (query.data?.truncated ? "Σ (partial)" : "Σ") : "",
                      ),
                      ...shown.map((m) =>
                        displayReportMetric(m.key, conversionsAvailable, () => reportTotals(m.key, rows), m.ast),
                      ),
                    ],
                  }
                : undefined
            }
            columns={[
              ...(applied?.dims ?? []).map((d, i) => ({
                key: `dim-${d}`,
                label: DIM_LABEL[d],
                render: (r: GroupedRow) => (
                  <span className="block max-w-[260px] truncate">
                    {ENTITY_DIMENSION_KEYS.has(d) ? (
                      <EntityRefLink
                        entity={dimensionEntity(d)!}
                        id={r.values[i]}
                        label={entityLabel(query.data?.labels?.[d]?.[r.values[i]], r.values[i])}
                      />
                    ) : dimensionKindForColumn(d) ? (
                      <DimensionValue
                        kind={dimensionKindForColumn(d)!}
                        value={r.values[i] || i18n.t("report.unknownDimension")}
                      />
                    ) : (
                      r.values[i] || i18n.t("report.unknownDimension")
                    )}
                  </span>
                ),
              })),
              ...shown.map((m) => ({
                key: m.key,
                label: m.label,
                align: "right" as const,
                render: m.render,
              })),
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
      </section>
    </TcMantineProvider>
  );
}
