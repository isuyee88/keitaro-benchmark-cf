/**
 * @module web/lib/report/queries-grouped
 * API client functions for multi-dimension grouped reports (`/api/report/group`)
 * and layered historical range reports (`/api/report/range`).
 */

import { hasConversionMetrics } from "../../../../shared/report-capabilities";
import { apiFetch } from "../api";
import { DIMS, type Dim, type GroupingDim } from "./dimensions";
import { num, pickRumFields, reportCoverage } from "./normalize";
import type { GroupedReportPage, GroupedRow, RangeReportPage, ReportFilters, ReportQueryOptions } from "./types";

/** Duration of Analytics Engine click retention in milliseconds (90 days). */
export const AE_RETENTION_WINDOW_MS = 90 * 86_400_000;

/**
 * Returns `true` when `sinceIso` predates the 90-day AE retention window
 * (eligible for layered `/api/report/range` queries).
 *
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param nowMs - Reference epoch milliseconds (defaults to `Date.now()`).
 * @returns `true` if `sinceIso` is older than 90 days.
 */
export function isOverAeRetentionWindow(sinceIso: string, nowMs = Date.now()): boolean {
  const sinceMs = Date.parse(sinceIso);
  return Number.isFinite(sinceMs) && sinceMs < nowMs - AE_RETENTION_WINDOW_MS;
}

/**
 * Fetches a layered historical report (`GET /api/report/range`) backed by D1 `click_stats_hourly` + AE today (`#1189`).
 *
 * @param dim - Single dimension key.
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param opts - Optional upper bound, pagination, and abort signal.
 * @returns Normalized {@link RangeReportPage}.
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

/**
 * Fetches a single page of a multi-dimension grouped report (`GET /api/report/group`).
 *
 * @param dims - Ordered list of grouping dimensions (up to 5).
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param opts - Query options, filters, and pagination parameters.
 * @returns Normalized {@link GroupedReportPage}.
 */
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

async function fetchRangeReportPages(
  dim: Dim,
  sinceIso: string,
  opts: ReportQueryOptions & { maxRows?: number; pageSize?: number },
) {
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

/**
 * Fetches all pages of a grouped report up to `maxRows`, automatically routing
 * eligible `>90`-day unfiltered single-dimension queries to `/api/report/range`.
 *
 * @param dims - Ordered list of grouping dimensions.
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param opts - Query options, `maxRows` cap, and `pageSize`.
 * @returns Aggregated rows, truncation flag, labels, currencies, and coverage metadata.
 */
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
  const hasFilters = Object.values(opts.filters ?? {}).some(Boolean);
  if (dims.length === 1 && DIMS.includes(dims[0] as Dim) && !hasFilters && isOverAeRetentionWindow(sinceIso)) {
    return fetchRangeReportPages(dims[0] as Dim, sinceIso, opts);
  }
  return fetchAllGroupedPages(dims, sinceIso, opts);
}

function mergePageMetadata(
  page: GroupedReportPage,
  labels: Record<string, Record<string, string>>,
  currencySet: Set<string>,
) {
  for (const [dim, values] of Object.entries(page.labels)) labels[dim] = { ...(labels[dim] ?? {}), ...values };
  for (const c of page.currencies ?? []) currencySet.add(c);
}

async function fetchAllGroupedPages(
  dims: GroupingDim[],
  sinceIso: string,
  opts: ReportQueryOptions & { maxRows?: number; pageSize?: number },
) {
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
    mergePageMetadata(page, labels, currencySet);
    hasMore = page.hasMore;
    conversionMetricsAvailable = conversionMetricsAvailable && page.conversionMetricsAvailable;
    coverageTruncated = coverageTruncated || page.coverageTruncated;
    if (page.coverageRetentionDays != null) coverageRetentionDays = page.coverageRetentionDays;
  }
  return {
    rows,
    truncated: hasMore,
    conversionMetricsAvailable,
    labels,
    currencies: currencySet.size > 0 ? [...currencySet] : undefined,
    coverageTruncated,
    coverageRetentionDays: coverageTruncated ? coverageRetentionDays : undefined,
  };
}
