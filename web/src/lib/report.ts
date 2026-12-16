import { apiFetch } from "./api";
import { isFreshReadWindow } from "./admin-fresh-read";
import { logTimestampUtc } from "./log-timestamp";
import { getDisplayCurrency, getDisplayMoneyDecimals } from "./display-currency";
import { moneyDigits, nonZeroDigits, roundsToZero, type MoneyMetric } from "./money-precision";
// #232 追加：年/全时段预设的纯函数契约在 report-range.ts（单向依赖，避免循环）。
import { isoToDayKeyTz, dayKeyStartUtcTz, tzOffsetMs } from "./calendar";
import { yearKeyRange } from "./report-range";
import type { FilterRule } from "../../../shared/table-filters";
import { hasConversionMetrics } from "../../../shared/report-capabilities";
import i18n from "./i18n";
import { getDisplayTimezone } from "./display-timezone";
import { formatDateTime, formatNumber } from "./display-format";

// 与 src/lib/report.ts 的 DIMS 保持一致（后端白名单的镜像）。
export type Dim =
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "subId"
  | "subId1"
  | "subId2"
  | "subId3"
  | "subId4"
  | "subId5"
  | "country"
  | "device"
  | "os"
  | "browser";

/** Dimensions that reference an entity table and therefore carry an id→name label map. */
export const ENTITY_DIMENSION_KEYS: ReadonlySet<Dim> = new Set<Dim>([
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
]);

export const DIMS: Dim[] = [
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "subId",
  "subId1",
  "subId2",
  "subId3",
  "subId4",
  "subId5",
  "country",
  "device",
  "os",
  "browser",
];

export const DIM_LABEL: Record<Dim, string> = {
  campaignId: "Campaign",
  offerId: "Offer",
  flowId: "Flow",
  landingId: "Landing page",
  sourceId: "Source",
  subId: "Sub ID",
  subId1: "Sub ID 1",
  subId2: "Sub ID 2",
  subId3: "Sub ID 3",
  subId4: "Sub ID 4",
  subId5: "Sub ID 5",
  country: "GEO",
  device: "Device",
  os: "OS",
  browser: "Browser",
};

/** #492 时间分组维度（Create report Grouping 目录：year/month/week/weekday/day/hour，零后端额度）。
 * 与 src/lib/report.ts TIME_DIMS 镜像；值格式由服务端日历桶表达式决定（weekday=1..7）。 */
export type TimeDim = "year" | "month" | "week" | "weekday" | "day" | "hour";
export const TIME_DIMS: TimeDim[] = ["year", "month", "week", "weekday", "day", "hour"];
export type RumDim = "rumHost" | "rumPath";
export const RUM_DIMS: RumDim[] = ["rumHost", "rumPath"];
export type FilterableDim = Dim | RumDim;
export const FILTERABLE_DIMS: FilterableDim[] = [...DIMS, ...RUM_DIMS];
export type GroupingDim = Dim | TimeDim | RumDim;
export const GROUPING_DIMS: GroupingDim[] = [...DIMS, ...TIME_DIMS, ...RUM_DIMS];
export function isGroupingDim(value: string): value is GroupingDim {
  return (
    (DIMS as string[]).includes(value) ||
    (TIME_DIMS as string[]).includes(value) ||
    (RUM_DIMS as string[]).includes(value)
  );
}
export const TIME_DIM_LABEL: Record<TimeDim, string> = {
  year: "Year",
  month: "Month",
  week: "Week",
  weekday: "Weekday",
  day: "Day",
  hour: "Hour",
};
export const RUM_DIM_LABEL: Record<RumDim, string> = {
  rumHost: "RUM Host",
  rumPath: "RUM Path",
};
/** 分组维度显示名（实体/访问者维度走 DIM_LABEL；时间维度走 TIME_DIM_LABEL；RUM 维度走 RUM_DIM_LABEL）。 */
export function groupingDimLabel(dim: GroupingDim): string {
  if (dim in TIME_DIM_LABEL) return TIME_DIM_LABEL[dim as TimeDim];
  if (dim in RUM_DIM_LABEL) return RUM_DIM_LABEL[dim as RumDim];
  return DIM_LABEL[dim as Dim];
}

/** 单维度报表行：点击/成本来自 AE，转化/收入来自 D1 approved（metrics=1）。 */
export interface ReportRow {
  name: string;
  clicks: number;
  uniques: number;
  cost: number;
  sales: number;
  leads: number;
  rejected: number;
  cpc: number;
  offers: number;
  conversions: number;
  revenue: number;
  payout: number;
  profit: number;
  cr: number;
  epc: number;
  roi: number;
  ttbAvg?: number;
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
  // #465：落地页 LP 指标（progression AE 衍生的 landingId 聚合）。可选：未取到/未接线时缺省。
  lpViews?: number;
  lpClicks?: number;
  lpCtr?: number;
  // #491 Sources 补充运营列（bot/三层 UC/per-status 收入），可选：缺省=未判定/无数据。
  bots?: number;
  streamUniques?: number;
  globalUniques?: number;
  revenueSale?: number;
  revenueLead?: number;
  revenueRejected?: number;
  revenueTrash?: number;
}

/** 旧图表组件的最小行契约（保留以复用柱状图/表格）。 */
export type DimensionRow = Pick<ReportRow, "name" | "clicks" | "uniques">;

/** G7b/F4：时间桶。后端白名单 hour|day|month|weekday。 */
export type Bucket = "hour" | "day" | "month" | "weekday";

export const BUCKETS: Array<{ key: Bucket; label: string }> = [
  { key: "hour", label: "Hours" },
  { key: "day", label: "Days" },
  { key: "month", label: "Months" },
  { key: "weekday", label: "Weekdays" },
];

export function isBucket(v: string | null | undefined): v is Bucket {
  return v === "hour" || v === "day" || v === "month" || v === "weekday";
}

export type ConversionTimeBasis = "conversion" | "click";

export interface ReportQueryOptions {
  signal?: AbortSignal;
  /** 只统计某 campaign（AE index1 过滤）。 */
  campaignId?: string;
  /** 合并 D1 approved 转化/收入（F4）。 */
  metrics?: boolean;
  /** #53 可选窗口上界（左闭右开）：不设 = 旧行为。 */
  untilIso?: string;
  /** Exact dimension filters applied to both click and conversion populations. */
  filters?: ReportFilters;
  /** Restrict a Sources dimension report to the current visible object list. */
  entityScope?: string;
  entityFilter?: EntityReportFilter;
  timeBasis?: ConversionTimeBasis;
}

export interface EntityReportFilter {
  search?: string;
  state?: string;
  group?: string;
  source?: string;
  network?: string;
}

export interface TimeSeriesPoint extends ReportRow {
  bucket: string;
  conversionMetricsAvailable?: boolean;
}

export interface RawReportPayload {
  ok: true;
  dim?: Dim;
  since: string;
  bucket?: Bucket | null;
  metrics?: boolean;
  conversion_metrics_available?: boolean;
  currencies?: string[];
  coverage?: { truncated?: boolean; retentionDays?: number };
  rows: Array<Record<string, unknown>>;
}

export function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function optNum(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function pickRumFields(r: Record<string, unknown>) {
  const ttbAvg = optNum(r.ttbAvg);
  const ttfbP50 = optNum(r.ttfbP50);
  const ttfbP75 = optNum(r.ttfbP75);
  const lcpP75 = optNum(r.lcpP75);
  const clsP75 = optNum(r.clsP75);
  const inpP75 = optNum(r.inpP75);
  const fcpP75 = optNum(r.fcpP75);
  const rumSamples = optNum(r.rumSamples);
  return {
    ...(ttbAvg !== undefined ? { ttbAvg: Math.round(ttbAvg) } : {}),
    ...(ttfbP50 !== undefined ? { ttfbP50 } : {}),
    ...(ttfbP75 !== undefined ? { ttfbP75 } : {}),
    ...(lcpP75 !== undefined ? { lcpP75 } : {}),
    ...(clsP75 !== undefined ? { clsP75 } : {}),
    ...(inpP75 !== undefined ? { inpP75 } : {}),
    ...(fcpP75 !== undefined ? { fcpP75 } : {}),
    ...(rumSamples !== undefined ? { rumSamples: Math.round(rumSamples) } : {}),
  };
}

/**
 * #662 R2 报表 90 天 AE 保留截断披露（前端镜像服务端 /over、/group 的 coverage 字段）。
 * 只透传、不在前端重算保留期；coverage.coverageTruncated=true 时 UI 必须提示「仅覆盖最近 N 天」，
 * 不得让用户以为超窗统计是完整全量。
 */
export interface ReportCoverageResult {
  /** 请求窗口起点早于 AE 90 天保留 → 报表只含最近一段，超窗数据缺失。 */
  coverageTruncated: boolean;
  /** AE 保留天数（服务端 AE_RETENTION_DAYS=90）；未截断时缺省。 */
  coverageRetentionDays?: number;
}
export function reportCoverage(data: {
  coverage?: { truncated?: boolean; retentionDays?: number };
}): ReportCoverageResult {
  const truncated = data.coverage?.truncated === true;
  const retentionDays =
    truncated && typeof data.coverage?.retentionDays === "number" ? data.coverage.retentionDays : undefined;
  return { coverageTruncated: truncated, coverageRetentionDays: retentionDays };
}

/** 把后端 rows 归一成带完整指标的 ReportRow（缺失指标按 0，不在前端猜口径）。 */
export function normalizeReportRow(r: Record<string, unknown>, dim: Dim | "networkId"): ReportRow {
  return {
    name: r[dim] == null || r[dim] === "" ? i18n.t("report.unknownDimension") : String(r[dim]),
    clicks: num(r.clicks),
    uniques: num(r.uniques),
    cost: num(r.cost),
    conversions: num(r.conversions),
    sales: num(r.sales),
    leads: num(r.leads),
    rejected: num(r.rejected),
    cpc: num(r.cpc),
    offers: num(r.offers),
    revenue: num(r.revenue),
    payout: num(r.payout),
    profit: num(r.profit),
    cr: num(r.cr),
    epc: num(r.epc),
    roi: num(r.roi),
    bots: num(r.bots),
    streamUniques: num(r.streamUniques),
    globalUniques: num(r.globalUniques),
    revenueSale: num(r.revenueSale),
    revenueLead: num(r.revenueLead),
    revenueRejected: num(r.revenueRejected),
    revenueTrash: num(r.revenueTrash),
    ...pickRumFields(r),
  };
}

export function buildQs(params: Record<string, string | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") qs.set(k, v);
  return qs.toString();
}

export function normalizeDimensionReportRows(data: Pick<RawReportPayload, "rows">, dim: Dim): ReportRow[] {
  return (data.rows ?? []).map((r) => normalizeReportRow(r, dim));
}

/** 调用 /api/report/over 并把「维度值 + 指标」归一成图表/表格行。 */
export async function fetchDimensionReport(
  dim: Dim,
  sinceIso: string,
  opts: ReportQueryOptions = {},
): Promise<ReportRow[]> {
  const qs = buildQs({
    dim,
    since_iso: sinceIso,
    campaign_id: opts.campaignId,
    metrics: opts.metrics ? "1" : undefined,
    until_iso: opts.untilIso,
    entity_scope: opts.entityScope,
    fresh: Boolean(opts.entityScope) && isFreshReadWindow() ? "1" : undefined,
    q: opts.entityFilter?.search?.trim() || undefined,
    state: opts.entityFilter?.state,
    group: opts.entityFilter?.group,
    source: opts.entityFilter?.source,
    network: opts.entityFilter?.network,
  });
  const data = await apiFetch<RawReportPayload>(
    `/api/report/over?${qs}`,
    opts.signal ? { signal: opts.signal } : undefined,
  );
  return normalizeDimensionReportRows(data, dim);
}

/**
 * G7b/F4 时间序列：/api/report/over?bucket=... 返回全局时间桶聚合。
 * 只做字段归一，不在前端重算加权口径。
 */
export async function fetchTimeSeriesReport(
  bucket: Bucket,
  sinceIso: string,
  opts: ReportQueryOptions = {},
): Promise<TimeSeriesPoint[]> {
  return (await fetchTimeSeriesReportPage(bucket, sinceIso, opts)).rows;
}

export interface TimeSeriesReportPage {
  rows: TimeSeriesPoint[];
  conversionMetricsAvailable: boolean;
  currencies?: string[];
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
}

export function normalizeTimeSeriesReportPage(
  data: Pick<RawReportPayload, "rows" | "conversion_metrics_available" | "currencies" | "coverage">,
  opts: Pick<ReportQueryOptions, "metrics" | "filters"> = {},
): TimeSeriesReportPage {
  const conversionMetricsAvailable =
    data.conversion_metrics_available ?? (opts.metrics === true && hasConversionMetrics([], opts.filters));
  const rows = (data.rows ?? [])
    .filter((r) => r.bucket != null)
    .map((r) => ({
      ...normalizeReportRow(r, "campaignId"),
      bucket: String(r.bucket),
      conversionMetricsAvailable,
    }))
    .sort((a, b) => a.bucket.localeCompare(b.bucket));
  return { rows, conversionMetricsAvailable, currencies: data.currencies, ...reportCoverage(data) };
}

/** Preserve response-level capabilities even when a query returns no buckets. */
export async function fetchTimeSeriesReportPage(
  bucket: Bucket,
  sinceIso: string,
  opts: ReportQueryOptions = {},
): Promise<TimeSeriesReportPage> {
  const qs = new URLSearchParams(
    buildQs({
      bucket,
      since_iso: sinceIso,
      campaign_id: opts.campaignId,
      metrics: opts.metrics ? "1" : undefined,
      until_iso: opts.untilIso,
      time_basis: opts.timeBasis,
    }),
  );
  for (const [dim, value] of Object.entries(opts.filters ?? {})) {
    if (value) qs.set(`filter_${dim}`, value);
  }
  const data = await apiFetch<RawReportPayload>(
    `/api/report/over?${qs}`,
    opts.signal ? { signal: opts.signal } : undefined,
  );
  return normalizeTimeSeriesReportPage(data, opts);
}

export interface GroupedRow {
  values: string[];
  clicks: number;
  uniques: number;
  cost: number;
  /** #105：机器人点击数（blob10=is_bot）。 */
  bots: number;
  sales: number;
  leads: number;
  rejected: number;
  cpc: number;
  offers: number;
  conversions: number;
  revenue: number;
  payout: number;
  profit: number;
  cr: number;
  epc: number;
  roi: number;
  ttbAvg?: number;
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
}

export type ReportFilters = Partial<Record<FilterableDim, string>>;

/** #170：报表过滤值操作符前缀编解码。服务端认 eq/neq/in/not_in（无前缀=eq）。 */
const REPORT_RULE_OPERATORS = ["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"] as const;
type ReportRuleOperator = (typeof REPORT_RULE_OPERATORS)[number];
const HANDLE_TO_OPERATOR: Record<string, ReportRuleOperator> = {
  eq: "EQUALS",
  neq: "NOT_EQUALS",
  in: "IN_LIST",
  not_in: "NOT_IN_LIST",
};
const OPERATOR_TO_HANDLE: Record<ReportRuleOperator, string> = {
  EQUALS: "eq",
  NOT_EQUALS: "neq",
  IN_LIST: "in",
  NOT_IN_LIST: "not_in",
};

/**
 * 过滤值 → 规则：解析 `<op>:<value>` 前缀（无前缀=等值）；多值操作符按逗号拆分。
 * 只在 report 维度白名单内生成规则，其余原样作为等值。
 */
export function reportFiltersToRules(filters: ReportFilters): FilterRule[] {
  return FILTERABLE_DIMS.filter((dim) => Boolean(filters[dim])).map((dim) => {
    const raw = filters[dim]!;
    const idx = raw.indexOf(":");
    const handle = idx > 0 ? raw.slice(0, idx).toLowerCase() : "eq";
    const operator = HANDLE_TO_OPERATOR[handle] ?? "EQUALS";
    const value = idx > 0 && HANDLE_TO_OPERATOR[handle] ? raw.slice(idx + 1) : raw;
    const values =
      operator === "IN_LIST" || operator === "NOT_IN_LIST"
        ? value
            .split(",")
            .map((token) => token.trim())
            .filter(Boolean)
        : [value];
    return { field: dim, operator, values };
  });
}

/** 规则 → 过滤值：把操作符编码回 `<op>:<value>` 前缀，供 URL/服务端复用。 */
export function reportRulesToFilters(rules: FilterRule[]): ReportFilters {
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.field)) throw new Error("Each report field may only appear once");
    if (
      !FILTERABLE_DIMS.includes(rule.field as FilterableDim) ||
      !REPORT_RULE_OPERATORS.includes(rule.operator as ReportRuleOperator) ||
      rule.values.length === 0 ||
      rule.values.some((value) => !value)
    ) {
      throw new Error("Invalid report filter");
    }
    seen.add(rule.field);
  }
  return Object.fromEntries(
    rules.map((rule) => {
      const handle = OPERATOR_TO_HANDLE[rule.operator as ReportRuleOperator];
      const joined = rule.values.join(",");
      return [rule.field, handle === "eq" ? joined : `${handle}:${joined}`];
    }),
  );
}

/** Create report：多维度分组（最多 5 个维度），返回 values 与 dims 同序。 */
/** #36 分组分页：单页结果 + has_more（服务端 limit+1 探测）。 */
export interface GroupedReportPage {
  rows: GroupedRow[];
  hasMore: boolean;
  conversionMetricsAvailable: boolean;
  /** dimension key → { raw value → entity name } for entity dimensions. */
  labels: Record<string, Record<string, string>>;
  currencies?: string[];
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
  rangeSource?: "d1" | "ae" | "d1+ae";
  rangeCoverageComplete?: boolean;
}

export const AE_RETENTION_WINDOW_MS = 90 * 86_400_000;

/** Returns true when `sinceIso` predates the 90-day AE retention window (eligible for `/api/report/range`). */
export function isOverAeRetentionWindow(sinceIso: string, nowMs = Date.now()): boolean {
  const sinceMs = Date.parse(sinceIso);
  return Number.isFinite(sinceMs) && sinceMs < nowMs - AE_RETENTION_WINDOW_MS;
}

export interface RangeReportPage {
  source: "d1" | "ae" | "d1+ae";
  rows: GroupedRow[];
  hasMore: boolean;
  coverageComplete: boolean;
  coverageHours: number;
  coverageRolled: number;
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
}

/**
 * #1189 P1-g: Layered historical report (`GET /api/report/range`) backed by `click_stats_hourly` (D1) + AE today.
 */
export async function fetchRangeReport(
  dim: Dim,
  sinceIso: string,
  opts: { untilIso?: string; limit?: number; offset?: number; signal?: AbortSignal } = {},
): Promise<RangeReportPage> {
  const qs = new URLSearchParams({ dim, since_iso: sinceIso });
  if (opts.untilIso) qs.set("until_iso", opts.untilIso);
  if (opts.limit != null) qs.set("limit", String(opts.limit));
  if (opts.offset != null) qs.set("offset", String(opts.offset));
  const data = await apiFetch<{
    ok: true;
    dim: Dim;
    source: "d1" | "ae" | "d1+ae";
    rows: Array<Record<string, unknown> & { value: string; clicks: number; uniques: number }>;
    hasMore?: boolean;
    coverage?: { hours?: number; rolled?: number; complete?: boolean };
    retention?: { truncated?: boolean; retentionDays?: number };
  }>(`/api/report/range?${qs.toString()}`, { signal: opts.signal });
  const rows: GroupedRow[] = (data.rows ?? []).map((r) => ({
    values: [String(r.value ?? "")],
    clicks: num(r.clicks),
    uniques: num(r.uniques),
    cost: 0,
    bots: 0,
    sales: 0,
    leads: 0,
    rejected: 0,
    cpc: 0,
    offers: 0,
    conversions: 0,
    revenue: 0,
    payout: 0,
    profit: 0,
    cr: 0,
    epc: 0,
    roi: 0,
    ...pickRumFields(r),
  }));
  return {
    source: data.source,
    rows,
    hasMore: Boolean(data.hasMore),
    coverageComplete: data.coverage?.complete ?? true,
    coverageHours: num(data.coverage?.hours),
    coverageRolled: num(data.coverage?.rolled),
    coverageTruncated: Boolean(data.retention?.truncated),
    coverageRetentionDays: data.retention?.truncated ? (data.retention.retentionDays ?? 90) : undefined,
  };
}

export async function fetchGroupedReport(
  dims: GroupingDim[],
  sinceIso: string,
  opts: ReportQueryOptions & { filters?: ReportFilters; limit?: number; offset?: number } = {},
): Promise<GroupedReportPage> {
  const qs = new URLSearchParams({ dims: dims.join(","), since_iso: sinceIso });
  if (opts.metrics) qs.set("metrics", "1");
  if (opts.limit) qs.set("limit", String(opts.limit));
  if (opts.offset) qs.set("offset", String(opts.offset));
  if (opts.untilIso) qs.set("until_iso", opts.untilIso);
  if (opts.timeBasis) qs.set("time_basis", opts.timeBasis);
  for (const [dim, value] of Object.entries(opts.filters ?? {})) {
    if (value) qs.set(`filter_${dim}`, value);
  }
  const data = await apiFetch<{
    ok: true;
    dims: GroupingDim[];
    rows: Array<Record<string, unknown>>;
    has_more?: boolean;
    conversion_metrics_available?: boolean;
    labels?: Record<string, Record<string, string>>;
    currencies?: string[];
    coverage?: { truncated?: boolean; retentionDays?: number };
  }>(`/api/report/group?${qs.toString()}`, { signal: opts.signal });
  const rows: GroupedRow[] = (data.rows ?? []).map((r) => ({
    values: (r.values as unknown[])?.map((v) => String(v ?? "")) ?? [],
    clicks: num(r.clicks),
    uniques: num(r.uniques),
    cost: num(r.cost),
    bots: num(r.bots),
    conversions: num(r.conversions),
    sales: num(r.sales),
    leads: num(r.leads),
    rejected: num(r.rejected),
    cpc: num(r.cpc),
    offers: num(r.offers),
    revenue: num(r.revenue),
    payout: num(r.payout),
    profit: num(r.profit),
    cr: num(r.cr),
    epc: num(r.epc),
    roi: num(r.roi),
    ...pickRumFields(r),
  }));
  return {
    rows,
    hasMore: data.has_more ?? false,
    conversionMetricsAvailable:
      data.conversion_metrics_available ?? (opts.metrics === true && hasConversionMetrics(dims, opts.filters)),
    labels: data.labels ?? {},
    currencies: data.currencies,
    ...reportCoverage(data),
  };
}

/** A partial report is explicit; failed or stalled pages never become successful totals. */
export async function fetchGroupedReportPages(
  dims: GroupingDim[],
  sinceIso: string,
  opts: ReportQueryOptions & { maxRows?: number; pageSize?: number } = {},
): Promise<{
  rows: GroupedRow[];
  truncated: boolean;
  conversionMetricsAvailable: boolean;
  labels: Record<string, Record<string, string>>;
  currencies?: string[];
  coverageTruncated: boolean;
  coverageRetentionDays?: number;
  rangeSource?: "d1" | "ae" | "d1+ae";
  rangeCoverageComplete?: boolean;
}> {
  // #1189 P1-g: For >90 day single-dimension unfiltered reports (e.g. All time / Last year),
  // read layered D1 click_stats_hourly + AE today via /api/report/range when eligible.
  const hasFilters = Object.values(opts.filters ?? {}).some(Boolean);
  if (dims.length === 1 && DIMS.includes(dims[0] as Dim) && !hasFilters && isOverAeRetentionWindow(sinceIso)) {
    const dim = dims[0] as Dim;
    const maxRows = opts.maxRows ?? 20_000;
    const pageSize = Math.min(opts.pageSize ?? 1000, 2000);
    let rows: GroupedRow[] = [];
    let hasMore = true;
    let source: "d1" | "ae" | "d1+ae" = "d1";
    let coverageComplete = true;
    let coverageTruncated = false;
    let coverageRetentionDays: number | undefined;
    while (hasMore && rows.length < maxRows) {
      opts.signal?.throwIfAborted();
      const page = await fetchRangeReport(dim, sinceIso, {
        untilIso: opts.untilIso,
        limit: Math.min(pageSize, maxRows - rows.length),
        offset: rows.length,
        signal: opts.signal,
      });
      opts.signal?.throwIfAborted();
      if (page.hasMore && page.rows.length === 0) break;
      rows = [...rows, ...page.rows];
      source = page.source;
      coverageComplete = coverageComplete && page.coverageComplete;
      coverageTruncated = coverageTruncated || page.coverageTruncated;
      if (page.coverageRetentionDays != null) coverageRetentionDays = page.coverageRetentionDays;
      hasMore = page.hasMore;
    }
    return {
      rows,
      truncated: hasMore,
      conversionMetricsAvailable: false,
      labels: {},
      coverageTruncated,
      coverageRetentionDays: coverageTruncated ? coverageRetentionDays : undefined,
      rangeSource: source,
      rangeCoverageComplete: coverageComplete,
    };
  }
  const maxRows = opts.maxRows ?? 20_000;
  const pageSize = opts.pageSize ?? 1000;
  let rows: GroupedRow[] = [];
  let hasMore = true;
  let conversionMetricsAvailable = hasConversionMetrics(dims, opts.filters);
  let coverageTruncated = false;
  let coverageRetentionDays: number | undefined;
  const labels: Record<string, Record<string, string>> = {};
  const currencySet = new Set<string>();
  while (hasMore && rows.length < maxRows) {
    opts.signal?.throwIfAborted();
    const page = await fetchGroupedReport(dims, sinceIso, {
      ...opts,
      limit: Math.min(pageSize, maxRows - rows.length),
      offset: rows.length,
    });
    opts.signal?.throwIfAborted();
    if (page.hasMore && page.rows.length === 0) throw new Error("Incomplete report page; retry the report.");
    rows = [...rows, ...page.rows];
    for (const [dim, values] of Object.entries(page.labels)) labels[dim] = { ...(labels[dim] ?? {}), ...values };
    for (const c of page.currencies ?? []) currencySet.add(c);
    hasMore = page.hasMore;
    conversionMetricsAvailable = conversionMetricsAvailable && page.conversionMetricsAvailable;
    coverageTruncated = coverageTruncated || page.coverageTruncated;
    if (page.coverageRetentionDays != null) coverageRetentionDays = page.coverageRetentionDays;
  }
  const currencies = currencySet.size > 0 ? [...currencySet] : undefined;
  return {
    rows,
    truncated: hasMore,
    conversionMetricsAvailable,
    labels,
    currencies,
    coverageTruncated,
    coverageRetentionDays: coverageTruncated ? coverageRetentionDays : undefined,
  };
}

// #53：日界预设与 Keitaro 报表口径一致（REPORT_TZ_OFFSET_MS = UTC+8，见 src/lib/time.ts）。
// Today/This week/Yesterday/Month 语义预设走 UTC+8 日界；Last N days 走固定长度相对窗口；
// 当前周期和滚动窗口都固定在当前 5 分钟桶，完整历史周期使用日历边界。
export const RANGES = [
  { key: "24h", dayKey: "today", label: "Today" },
  { key: "yesterday", dayKey: "yesterday", label: "Yesterday" },
  { key: "this_week", dayKey: "this_week", label: "This week" },
  { key: "3d", hours: 24 * 3, label: "Last 3 days" },
  { key: "7d", hours: 24 * 7, label: "Last 7 days" },
  { key: "14d", hours: 24 * 14, label: "Last 14 days" },
  { key: "30d", hours: 24 * 30, label: "Last 30 days" },
  { key: "this_month", dayKey: "this_month", label: "This month" },
  { key: "last_month", dayKey: "last_month", label: "Last month" },
  // #232 追加：年/全时段预设（Keitaro 对标 reports/date-presets 缺口）。窗口语义
  // 见 report-range.ts 头注释；键名沿用 range=<key> URL 契约，既有键不动。
  { key: "this_year", dayKey: "this_year", label: "This year" },
  { key: "last_year", dayKey: "last_year", label: "Last year" },
  { key: "all", dayKey: "all", label: "All time" },
] as const;

export type RangeKey = (typeof RANGES)[number]["key"];

/** #117：把任意 string 安全收窄为 RangeKey（合法预设返回原值，否则 null）——替代调用侧 `as never`。 */
export function presetRange(key: string | null | undefined): RangeKey | null {
  return (RANGES as readonly { key: string }[]).some((r) => r.key === key) ? (key as RangeKey) : null;
}

export function rangeHours(key: string | null): number {
  const r = RANGES.find((r) => r.key === key);
  return r && isHoursRange(r) ? r.hours : 24;
}

function isHoursRange(r: (typeof RANGES)[number]): r is Extract<(typeof RANGES)[number], { hours: number }> {
  return "hours" in r;
}

// PERF1：时间窗起点按 5 分钟向下取整，让同一窗口的请求共享 URL/查询键，
// 浏览器缓存与后端 KV 才能命中（否则每次进入页面 Date.now() 都不同）。
const SINCE_BUCKET_MS = 5 * 60_000;

export function sinceFromHours(hours: number, now = Date.now()): string {
  const start = now - hours * 3600_000;
  return new Date(Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
}

// #53：UTC+8 日界（与 src/lib/time.ts REPORT_TZ_OFFSET_MS / startOfReportDay 同口径）。
const REPORT_TZ_OFFSET_MS = 8 * 3600_000;

/** 本地（UTC+8）「今天 00:00」对应的 UTC 时刻，再按 5 分钟取整让缓存可命中。 */
export function startOfLocalDay(now = Date.now()): number {
  const local = now + REPORT_TZ_OFFSET_MS;
  const dayStartLocal = Math.floor(local / 86400_000) * 86400_000;
  return dayStartLocal - REPORT_TZ_OFFSET_MS;
}

/** #53：绝对日界窗口 [sinceIso, untilIso)——今天、昨天、本周、本月或上月。 */
export function dayKeyRange(key: string, now = Date.now()): { sinceIso: string; untilIso: string } {
  const todayStart = startOfLocalDay(now);
  const bucketIso = (ms: number) => new Date(Math.floor(ms / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
  const currentBucket = Math.floor(now / SINCE_BUCKET_MS) * SINCE_BUCKET_MS;
  const nonEmptyUntil = (since: number) => new Date(Math.max(currentBucket, since + 1)).toISOString();
  if (key === "today") {
    return { sinceIso: new Date(todayStart).toISOString(), untilIso: nonEmptyUntil(todayStart) };
  }
  if (key === "this_week") {
    const local = todayStart + REPORT_TZ_OFFSET_MS;
    const daysSinceMonday = (new Date(local).getUTCDay() + 6) % 7;
    const since = todayStart - daysSinceMonday * 86400_000;
    return {
      sinceIso: new Date(since).toISOString(),
      untilIso: nonEmptyUntil(since),
    };
  }
  if (key === "this_month") {
    const since = monthStartShift(todayStart, 0);
    return {
      sinceIso: new Date(since).toISOString(),
      untilIso: nonEmptyUntil(since),
    };
  }
  // last_month 的 until 必须是本月 1 日 00:00（review-gate P0：原实现复用「今天 00:00」，
  // 把本月已过天数混进上月复盘窗口——跨月对账数字错误）。
  if (key === "last_month") {
    return { sinceIso: bucketIso(monthStartShift(todayStart, 1)), untilIso: bucketIso(monthStartShift(todayStart, 0)) };
  }
  // #232 追加：年/全时段预设委托 report-range.ts（契约单一来源），既有键行为不变。
  if (key === "this_year" || key === "last_year" || key === "all") {
    return yearKeyRange(key, now);
  }
  const sinceMs = todayStart - 86400_000;
  return { sinceIso: new Date(sinceMs).toISOString(), untilIso: bucketIso(todayStart) };
}

/** UTC+8 本地月 1 日 00:00：shiftBack=0 本月，1 上月（往回 shiftBack 个月）。 */
function monthStartShift(todayStart: number, shiftBack: number): number {
  const local = todayStart + REPORT_TZ_OFFSET_MS;
  const d = new Date(local);
  // 用 Date 的 UTC 方法在「local 时轴」上计算年月（local = shifted，天序数一致）。
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const sinceLocal = Date.UTC(year, month - shiftBack, 1);
  return sinceLocal - REPORT_TZ_OFFSET_MS;
}

// ---------------------------------------------------------------------------
// #948：日界预设的时区感知纯函数（DST 感知；缺省口径对齐既有 UTC+8）。供接线层消费。
// ---------------------------------------------------------------------------

/** 某 UTC 时刻在该 IANA 时区「本地 00:00」对应的 UTC 时刻，再按 5 分钟取整（缓存可命中）。 */
export function startOfLocalDayTz(zone: string, now = Date.now()): number {
  const dayKey = isoToDayKeyTz(new Date(now).toISOString(), zone);
  const start = dayKey ? dayKeyStartUtcTz(dayKey, zone) : undefined;
  if (start == null) return startOfLocalDay(now);
  return Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS;
}

/** 前一自然日的本地 00:00（跨 DST 切日按本地日历减一天）。 */
function priorLocalDayStartTz(localMidnightMs: number, zone: string): number {
  const off = tzOffsetMs(zone, localMidnightMs);
  const local = new Date(localMidnightMs + off);
  const base = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - 1);
  return base - tzOffsetMs(zone, base + 12 * 3600_000);
}

/** 该时区本地「月 1 日 00:00」：shiftBack=0 本月，1 上月。 */
function monthStartShiftTz(todayStartMs: number, shiftBack: number, zone: string): number {
  const off = tzOffsetMs(zone, todayStartMs);
  const local = new Date(todayStartMs + off);
  const sinceLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - shiftBack, 1);
  return sinceLocal - tzOffsetMs(zone, sinceLocal + 12 * 3600_000);
}

/** #948：日界预设的时区感知版本（today/yesterday/this_week/this_month/last_month/年/all），DST 感知。 */
export function dayKeyRangeTz(key: string, zone: string, now = Date.now()): { sinceIso: string; untilIso: string } {
  const todayStart = startOfLocalDayTz(zone, now);
  const bucketIso = (ms: number) => new Date(Math.floor(ms / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
  const currentBucket = Math.floor(now / SINCE_BUCKET_MS) * SINCE_BUCKET_MS;
  const nonEmptyUntil = (since: number) => new Date(Math.max(currentBucket, since + 1)).toISOString();
  if (key === "today") {
    return { sinceIso: new Date(todayStart).toISOString(), untilIso: nonEmptyUntil(todayStart) };
  }
  if (key === "this_week") {
    const off = tzOffsetMs(zone, todayStart);
    const dow = new Date(todayStart + off).getUTCDay();
    let daysSinceMonday = (dow + 6) % 7;
    let since = todayStart;
    while (daysSinceMonday-- > 0) since = priorLocalDayStartTz(since, zone);
    return { sinceIso: new Date(since).toISOString(), untilIso: nonEmptyUntil(since) };
  }
  if (key === "this_month") {
    const since = monthStartShiftTz(todayStart, 0, zone);
    return { sinceIso: new Date(since).toISOString(), untilIso: nonEmptyUntil(since) };
  }
  if (key === "last_month") {
    return {
      sinceIso: bucketIso(monthStartShiftTz(todayStart, 1, zone)),
      untilIso: bucketIso(monthStartShiftTz(todayStart, 0, zone)),
    };
  }
  if (key === "this_year" || key === "last_year" || key === "all") {
    return yearKeyRange(key, now);
  }
  const yesterday = priorLocalDayStartTz(todayStart, zone);
  return { sinceIso: new Date(yesterday).toISOString(), untilIso: bucketIso(todayStart) };
}

export function isDim(v: string | null | undefined): v is Dim {
  return !!v && (DIMS as string[]).includes(v);
}

const WEEKDAY_LABEL: Record<string, string> = {
  "1": "Monday",
  "2": "Tuesday",
  "3": "Wednesday",
  "4": "Thursday",
  "5": "Friday",
  "6": "Saturday",
  "7": "Sunday",
};

/** 桶标签：服务端已按 reportTimezone 产出本地日历桶键（YYYY-MM-DD HH:MM:SS / YYYY-MM-01 / 1..7），直接切片渲染。 */
export function bucketLabel(bucket: string, kind: Bucket): string {
  if (kind === "weekday") return i18n.t(`report.weekday.${bucket}`, { defaultValue: WEEKDAY_LABEL[bucket] ?? bucket });
  if (kind === "month") return bucket.slice(0, 7);
  if (kind === "hour") return bucket.slice(11, 16);
  return bucket.slice(0, 10);
}

/** #1549: localized label for a RANGES preset (`report.range.<key>`), falling back to the source label. */
export function rangeLabel(key: string, fallback = ""): string {
  return i18n.t(`report.range.${key}`, { defaultValue: fallback || key });
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  CNY: "¥",
  CAD: "C$",
  AUD: "A$",
};

/** 金额格式：符号由 ISO-4217 币种决定；默认小数位来自 Settings → Main（moneyDecimals）。
 *  **非零保底**：任何非零值都不会被渲染成 0（位数自动抬升；抬到上限仍归零时改用科学计数法），
 *  见 money-precision.ts。显式传 digits 的调用方同样受保底保护。 */
export function fmtMoney(v: number, digits = getDisplayMoneyDecimals(), currency = getDisplayCurrency()): string {
  const code = (currency || "USD").toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code];
  const d = nonZeroDigits(v, digits);
  // 抬到上限仍会归零（如 1e-12）：用科学计数法，绝不谎报 0。
  const amount = roundsToZero(v, d) ? v.toExponential(2) : (v || 0).toFixed(d);
  return symbol ? `${symbol}${amount}` : `${code} ${amount}`;
}

/** 按指标精度契约格式化金额（推荐入口）：cost/cpc/epc 用 4 位起步，收入/佣金/利润用 2 位，
 *  契约外指标回退全局 moneyDecimals；一律套非零保底。 */
export function fmtMetricMoney(v: number, metric: MoneyMetric, currency = getDisplayCurrency()): string {
  return fmtMoney(v, moneyDigits(v, metric, getDisplayMoneyDecimals()), currency);
}

export function fmtPct(v: number): string {
  return `${((v || 0) * 100).toFixed(2)}%`;
}

export function fmtInt(v: number): string {
  return formatNumber(Math.round(v || 0));
}

/** 参考明细表的时间格式："YYYY-MM-DD HH:mm:ss"。时区以 Settings -> Main reportTimezone 为唯一真相源（缺省 UTC）。 */
export function fmtDateTime(v: string, zone = getDisplayTimezone()): string {
  const iso = logTimestampUtc(v);
  if (!iso) return "";
  return formatDateTime(iso, { zone });
}

/** Networks deliberately report by current D1 offer membership, including archived offers. */
export async function fetchNetworkReport(
  sinceIso: string,
  untilIso?: string,
  entityFilter?: EntityReportFilter,
): Promise<ReportRow[]> {
  const qs = buildQs({
    since_iso: sinceIso,
    until_iso: untilIso,
    entity_scope: entityFilter ? "networks" : undefined,
    fresh: entityFilter && isFreshReadWindow() ? "1" : undefined,
    q: entityFilter?.search?.trim() || undefined,
    state: entityFilter?.state,
    group: entityFilter?.group,
    source: entityFilter?.source,
    network: entityFilter?.network,
  });
  const data = await apiFetch<RawReportPayload>("/api/report/networks?" + qs);
  return (data.rows ?? []).map((r) => normalizeReportRow(r, "networkId"));
}

/** #465：落地页 LP 指标行（progression AE 聚合）。 */
export interface LandingProgressionRow {
  landingId: string;
  lpViews: number;
  lpClicks: number;
  lpCtr: number | null;
}

function landingCount(v: unknown): number | null {
  if (
    typeof v !== "number" &&
    (typeof v !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(v))
  )
    return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

/** 严格线解码：畸形兜底为 []，绝不把 SQL null 冒充 0。 */
export function decodeLandingProgression(value: unknown): { rows: LandingProgressionRow[]; unavailable: boolean } {
  if (value === null || typeof value !== "object" || !("rows" in (value as object)))
    return { rows: [], unavailable: false };
  const rows = (value as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return { rows: [], unavailable: false };
  const out: LandingProgressionRow[] = [];
  for (const raw of rows) {
    if (raw === null || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    if (rec.landingId === null || rec.landingId === undefined || rec.landingId === "") continue;
    const lpViews = landingCount(rec.lpViews);
    const lpClicks = landingCount(rec.lpClicks);
    if (lpViews === null || lpClicks === null) continue;
    let lpCtr: number | null = null;
    if (lpViews > 0) {
      if (typeof rec.lpCtr !== "number" || !Number.isFinite(rec.lpCtr)) continue;
      lpCtr = rec.lpCtr;
    }
    out.push({ landingId: String(rec.landingId), lpViews, lpClicks, lpCtr });
  }
  return { rows: out, unavailable: false };
}

/** 读取 /api/report/progression/landings 并按 landingId 建索引，供 Landings 列表并入。 */
export async function fetchLandingProgression(
  sinceIso: string,
  untilIso?: string,
  signal?: AbortSignal,
): Promise<Map<string, LandingProgressionRow>> {
  const qs = buildQs({ since_iso: sinceIso, until_iso: untilIso });
  const data = await apiFetch<unknown>(`/api/report/progression/landings?${qs}`, {
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  const decoded = decodeLandingProgression(data);
  return new Map(decoded.rows.map((row) => [row.landingId, row]));
}

export interface SavedReportPreset {
  id: string;
  name: string;
  dims: string[];
  filters: Record<string, string>;
  range: string | null;
  since: string | null;
  until: string | null;
  timeBasis: "click" | "conversion";
  columns?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SaveReportPresetInput {
  name: string;
  dims: string[];
  filters: Record<string, string>;
  range: string | null;
  since: string | null;
  until: string | null;
  timeBasis: "click" | "conversion";
  columns?: string[];
}

export async function fetchSavedReports(): Promise<SavedReportPreset[]> {
  const data = await apiFetch<{ ok: boolean; reports?: SavedReportPreset[] }>("/api/report/saved", {
    cache: "no-store",
  });
  return Array.isArray(data.reports) ? data.reports : [];
}

export async function saveReportPreset(input: SaveReportPresetInput): Promise<SavedReportPreset[]> {
  const data = await apiFetch<{ ok: boolean; reports?: SavedReportPreset[] }>("/api/report/saved", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return Array.isArray(data.reports) ? data.reports : [];
}

export async function deleteReportPreset(id: string): Promise<SavedReportPreset[]> {
  const data = await apiFetch<{ ok: boolean; reports?: SavedReportPreset[] }>(
    `/api/report/saved/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  return Array.isArray(data.reports) ? data.reports : [];
}
