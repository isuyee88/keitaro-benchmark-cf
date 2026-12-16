import {
  DIMS,
  FILTERABLE_DIMS,
  GROUPING_DIMS,
  type Dim,
  type FilterableDim,
  type GroupingDim,
  type ReportFilters,
} from "./report";

/**
 * #141：报表查询状态入 URL。Dashboard 已有 dashboard-state 承载日期/比较/Campaign；
 * 本模块只补 Trends（分组粒度、筛选）与 CreateReport（applied 的分组/筛选）两个缺口。
 * 过滤键与报表 API 的 filter_<dim> 命名对齐，解析时按 DIMS 白名单丢弃未知维度，
 * 避免书签里的陈旧或恶意键进入查询。
 */

const FILTER_KEY_PREFIX = "filter_";

export function reportFiltersFromParams(params: URLSearchParams): ReportFilters {
  const filters: ReportFilters = {};
  for (const [key, value] of params.entries()) {
    if (!key.startsWith(FILTER_KEY_PREFIX)) continue;
    const dim = key.slice(FILTER_KEY_PREFIX.length) as FilterableDim;
    if (!value || !FILTERABLE_DIMS.includes(dim)) continue;
    filters[dim] = value;
  }
  return filters;
}

export function appendReportFilterParams(target: URLSearchParams, filters: ReportFilters): void {
  for (const dim of FILTERABLE_DIMS) {
    if (filters[dim]) target.set(FILTER_KEY_PREFIX + dim, filters[dim]!);
  }
}

function removeOwnedKeys(target: URLSearchParams): void {
  const keys = [...target.keys()].filter(
    (key) =>
      key === "segment" || key === "dims" || key === "dim" || key === "time_basis" || key.startsWith(FILTER_KEY_PREFIX),
  );
  for (const key of keys) target.delete(key);
}

/** Trends 应入 URL 的状态：分组粒度 + 维度分组（#498）+ 报表筛选（日期键由页面既有逻辑管理）。 */
export interface TrendsUrlState {
  segmentKey: string;
  filters: ReportFilters;
  /** #498：非时间分组维度（undefined/缺省 = 全局时间序列）。 */
  dim?: Dim | null;
  timeBasis?: "conversion" | "click";
}

export const TRENDS_SEGMENT_KEYS = ["months", "weekdays", "days", "hours"] as const;

export function parseTrendsQuery(params: URLSearchParams): TrendsUrlState {
  const segment = params.get("segment") as (typeof TRENDS_SEGMENT_KEYS)[number] | null;
  const rawDim = params.get("dim") as Dim | null;
  const rawTimeBasis = params.get("time_basis");
  return {
    segmentKey: segment && TRENDS_SEGMENT_KEYS.includes(segment) ? segment : "days",
    filters: reportFiltersFromParams(params),
    dim: rawDim && DIMS.includes(rawDim) ? rawDim : undefined,
    timeBasis: rawTimeBasis === "click" || rawTimeBasis === "conversion" ? rawTimeBasis : undefined,
  };
}

/** 只替换 Trends 自有键；书签可能带无关重复键。 */
export function trendsQueryParams(existing: URLSearchParams, state: TrendsUrlState): URLSearchParams {
  const next = new URLSearchParams(existing);
  removeOwnedKeys(next);
  if (state.segmentKey !== "days") next.set("segment", state.segmentKey);
  if (state.dim) next.set("dim", state.dim);
  if (state.timeBasis === "click") next.set("time_basis", "click");
  appendReportFilterParams(next, state.filters);
  return next;
}

/** CreateReport applied 状态：分组维度（≤5，白名单去重，含 #492 时间分组维度）+ 筛选。日期键由页面既有逻辑管理。 */
export interface CreateReportUrlState {
  dims: GroupingDim[];
  filters: ReportFilters;
  timeBasis?: "conversion" | "click";
}

export function parseCreateReportQuery(params: URLSearchParams): CreateReportUrlState | null {
  const raw = params.get("dims") ?? "";
  const dims: GroupingDim[] = [];
  for (const token of raw.split(",")) {
    const dim = token as GroupingDim;
    if (GROUPING_DIMS.includes(dim) && !dims.includes(dim)) dims.push(dim);
    if (dims.length >= 5) break;
  }
  if (dims.length === 0) return null;
  const rawTimeBasis = params.get("time_basis");
  return {
    dims,
    filters: reportFiltersFromParams(params),
    timeBasis: rawTimeBasis === "click" || rawTimeBasis === "conversion" ? rawTimeBasis : undefined,
  };
}

/** 只替换 CreateReport 自有键；无 applied 时清空自有键回到空白报表。 */
export function createReportQueryParams(
  existing: URLSearchParams,
  state: CreateReportUrlState | null,
): URLSearchParams {
  const next = new URLSearchParams(existing);
  removeOwnedKeys(next);
  if (state && state.dims.length > 0) {
    next.set("dims", state.dims.join(","));
    if (state.timeBasis === "click") next.set("time_basis", "click");
    appendReportFilterParams(next, state.filters);
  }
  return next;
}

/**
 * #141 余项：日志页排序入 URL。键名 sort/order 与 clicks 服务端排序契约一致，
 * 页面 URL 可原样透传给 API；key 必须命中调用方传入的白名单（非白名单/非法方向
 * 一律回落 null=默认排序），陈旧书签不会把 400 带进查询。表示层状态，忽略即可，
 * 不像 filters 走 fail-closed。
 */
export interface LogSortState {
  key: string;
  dir: "asc" | "desc";
}

export function parseLogSortParams(params: URLSearchParams, sortableKeys: readonly string[]): LogSortState | null {
  const key = params.get("sort");
  if (!key || !sortableKeys.includes(key)) return null;
  const dir = params.get("order");
  if (dir !== null && dir !== "asc" && dir !== "desc") return null;
  // order 缺省 = asc，与 clicks 路由「order 空默认 asc」的约定一致。
  return { key, dir: dir === "desc" ? "desc" : "asc" };
}

/** 写入或清除 sort/order 两个自有键；其余参数保持原样（filters/range 等由各自模块负责）。 */
export function appendLogSortParams(target: URLSearchParams, sort: LogSortState | null): URLSearchParams {
  if (sort) {
    target.set("sort", sort.key);
    target.set("order", sort.dir);
  } else {
    target.delete("sort");
    target.delete("order");
  }
  return target;
}

/**
 * #141/#170：日志/报表列表"可见列"入 URL。键 cols 为逗号分隔列白名单；白名单外的
 * 陈旧/恶意键忽略（表示层状态，不必 fail-closed）。便于分享/书签复现列表视口。
 */
export function parseVisibleColsParam(params: URLSearchParams, validKeys: readonly string[]): string[] | null {
  const raw = params.get("cols");
  if (!raw) return null;
  const cols = raw
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token && validKeys.includes(token));
  const seen = new Set(cols);
  return [...seen];
}

/** 写入或清除 cols 键；传入 null/空数组即清除（回落到默认/本地存储）。 */
export function appendVisibleColsParams(target: URLSearchParams, cols: string[] | null): URLSearchParams {
  if (cols && cols.length > 0) target.set("cols", cols.join(","));
  else target.delete("cols");
  return target;
}
