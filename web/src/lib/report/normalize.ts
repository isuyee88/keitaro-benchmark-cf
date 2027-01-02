/**
 * @module web/lib/report/normalize
 * Pure normalization, wire-decoding, and query-string helpers for report payloads.
 */

import { hasConversionMetrics } from "../../../../shared/report-capabilities";
import i18n from "../i18n";
import type { Dim } from "./dimensions";
import type {
  LandingProgressionRow,
  RawReportPayload,
  ReportCoverageResult,
  ReportQueryOptions,
  ReportRow,
  TimeSeriesReportPage,
} from "./types";

/**
 * Coerces an unknown value to a finite number, defaulting to `0`.
 *
 * @param v - Raw input value.
 * @returns Finite number or `0`.
 */
export function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function optNum(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Extracts optional RUM vitals and `ttbAvg` fields from a raw report row.
 *
 * @param r - Raw record from API response.
 * @returns Object containing only defined RUM/TTB numeric fields.
 */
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

export function pickBehaviorFields(r: Record<string, unknown>) {
  const avgDwellMs = optNum(r.avgDwellMs);
  const avgScrollPct = optNum(r.avgScrollPct);
  const scrollOffer1Rate = optNum(r.scrollOffer1Rate);
  const interactiveRate = optNum(r.interactiveRate);
  const zoomRate = optNum(r.zoomRate);
  const behaviorSamples = optNum(r.behaviorSamples);
  const lpClicks = optNum(r.lpClicks);
  const rawLpCtr = optNum(r.lpCtr);
  // placement_stats returns lpCtr as 0..1 ratio; workbench entity-metrics expects 0..100 pct.
  const lpCtr =
    rawLpCtr !== undefined && behaviorSamples !== undefined && optNum(r.lpViews) === undefined
      ? Math.round(rawLpCtr * 1000) / 10
      : rawLpCtr;
  return {
    ...(avgDwellMs !== undefined ? { avgDwellMs: Math.round(avgDwellMs) } : {}),
    ...(avgScrollPct !== undefined ? { avgScrollPct } : {}),
    ...(scrollOffer1Rate !== undefined ? { scrollOffer1Rate } : {}),
    ...(interactiveRate !== undefined ? { interactiveRate } : {}),
    ...(zoomRate !== undefined ? { zoomRate } : {}),
    ...(behaviorSamples !== undefined ? { behaviorSamples: Math.round(behaviorSamples) } : {}),
    ...(lpClicks !== undefined ? { lpClicks: Math.round(lpClicks) } : {}),
    ...(lpCtr !== undefined ? { lpCtr } : {}),
  };
}

/**
 * Extracts AE 90-day retention truncation metadata from a raw report payload (`#662`).
 *
 * @param data - Object containing optional `coverage` metadata.
 * @returns Normalized {@link ReportCoverageResult}.
 */
export function reportCoverage(data: {
  coverage?: { truncated?: boolean; retentionDays?: number };
}): ReportCoverageResult {
  const truncated = data.coverage?.truncated === true;
  const retentionDays =
    truncated && typeof data.coverage?.retentionDays === "number" ? data.coverage.retentionDays : undefined;
  return { coverageTruncated: truncated, coverageRetentionDays: retentionDays };
}

/**
 * Normalizes a raw backend report row into a complete {@link ReportRow} with `0` defaults.
 *
 * @param r - Raw record from `/api/report/over` or `/api/report/networks`.
 * @param dim - Dimension key (or `"networkId"`) used for the row `name`.
 * @returns Normalized {@link ReportRow}.
 */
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
    ...pickBehaviorFields(r),
  };
}

/**
 * Serializes non-empty string parameters into a URL query string.
 *
 * @param params - Key-value map of optional query parameters.
 * @returns Encoded query string without leading `?`.
 */
export function buildQs(params: Record<string, string | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") qs.set(k, v);
  return qs.toString();
}

/**
 * Normalizes all rows in a dimension report payload.
 *
 * @param data - Raw report payload containing `rows`.
 * @param dim - Dimension key for row labels.
 * @returns Array of normalized {@link ReportRow} items.
 */
export function normalizeDimensionReportRows(data: Pick<RawReportPayload, "rows">, dim: Dim): ReportRow[] {
  return (data.rows ?? []).map((r) => normalizeReportRow(r, dim));
}

/**
 * Normalizes a raw time-series report payload into a sorted {@link TimeSeriesReportPage}.
 *
 * @param data - Raw report payload with rows, capability flags, currencies, and coverage.
 * @param opts - Query options used to infer conversion availability when omitted.
 * @returns Normalized {@link TimeSeriesReportPage}.
 */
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

function landingCount(v: unknown): number | null {
  if (
    typeof v !== "number" &&
    (typeof v !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(v))
  )
    return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

function decodeLandingRow(raw: unknown): LandingProgressionRow | null {
  if (raw === null || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.landingId === null || rec.landingId === undefined || rec.landingId === "") return null;
  const lpViews = landingCount(rec.lpViews);
  const lpClicks = landingCount(rec.lpClicks);
  if (lpViews === null || lpClicks === null) return null;
  let lpCtr: number | null = null;
  if (lpViews > 0) {
    if (typeof rec.lpCtr !== "number" || !Number.isFinite(rec.lpCtr)) return null;
    lpCtr = rec.lpCtr;
  }
  return { landingId: String(rec.landingId), lpViews, lpClicks, lpCtr };
}

/**
 * Strictly decodes `/api/report/progression/landings` wire payloads, discarding malformed rows
 * without coercing SQL `null` to `0`.
 *
 * @param value - Unknown JSON payload.
 * @returns Decoded {@link LandingProgressionRow} array and availability flag.
 */
export function decodeLandingProgression(value: unknown): { rows: LandingProgressionRow[]; unavailable: boolean } {
  if (value === null || typeof value !== "object" || !("rows" in (value as object)))
    return { rows: [], unavailable: false };
  const rows = (value as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return { rows: [], unavailable: false };
  const out: LandingProgressionRow[] = [];
  for (const raw of rows) {
    const decoded = decodeLandingRow(raw);
    if (decoded) out.push(decoded);
  }
  return { rows: out, unavailable: false };
}
