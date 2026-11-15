import { DIMS, type Dim, type ReportFilters } from "./report";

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
    const dim = key.slice(FILTER_KEY_PREFIX.length) as Dim;
    if (!value || !DIMS.includes(dim)) continue;
    filters[dim] = value;
  }
  return filters;
}

export function appendReportFilterParams(target: URLSearchParams, filters: ReportFilters): void {
  for (const dim of DIMS) {
    if (filters[dim]) target.set(FILTER_KEY_PREFIX + dim, filters[dim]!);
  }
}

function removeOwnedKeys(target: URLSearchParams): void {
  const keys = [...target.keys()].filter(
    (key) => key === "segment" || key === "dims" || key.startsWith(FILTER_KEY_PREFIX),
  );
  for (const key of keys) target.delete(key);
}

/** Trends 应入 URL 的状态：分组粒度 + 报表筛选（日期键由页面既有逻辑管理）。 */
export interface TrendsUrlState {
  segmentKey: string;
  filters: ReportFilters;
}

export const TRENDS_SEGMENT_KEYS = ["months", "weekdays", "days", "hours"] as const;

export function parseTrendsQuery(params: URLSearchParams): TrendsUrlState {
  const segment = params.get("segment") as (typeof TRENDS_SEGMENT_KEYS)[number] | null;
  return {
    segmentKey: segment && TRENDS_SEGMENT_KEYS.includes(segment) ? segment : "days",
    filters: reportFiltersFromParams(params),
  };
}

/** 只替换 Trends 自有键；书签可能带无关重复键。 */
export function trendsQueryParams(existing: URLSearchParams, state: TrendsUrlState): URLSearchParams {
  const next = new URLSearchParams(existing);
  removeOwnedKeys(next);
  if (state.segmentKey !== "days") next.set("segment", state.segmentKey);
  appendReportFilterParams(next, state.filters);
  return next;
}

/** CreateReport applied 状态：分组维度（≤5，白名单去重）+ 筛选。日期键由页面既有逻辑管理。 */
export interface CreateReportUrlState {
  dims: Dim[];
  filters: ReportFilters;
}

export function parseCreateReportQuery(params: URLSearchParams): CreateReportUrlState | null {
  const raw = params.get("dims") ?? "";
  const dims: Dim[] = [];
  for (const token of raw.split(",")) {
    const dim = token as Dim;
    if (DIMS.includes(dim) && !dims.includes(dim)) dims.push(dim);
    if (dims.length >= 5) break;
  }
  if (dims.length === 0) return null;
  return { dims, filters: reportFiltersFromParams(params) };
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
    appendReportFilterParams(next, state.filters);
  }
  return next;
}
