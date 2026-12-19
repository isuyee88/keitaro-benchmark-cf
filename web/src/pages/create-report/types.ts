/**
 * @module web/src/pages/create-report/types
 * Shared types, constants, filter-encoding helpers, and local-config persistence for CreateReport.
 */
import type { ReactNode } from "react";
import type { TFunction } from "i18next";

import type { DateRangeValue } from "../../components/DateRange";
import { customRangeToQueryValues } from "../../lib/calendar";
import type { MetricAst } from "../../lib/custom-metrics";
import {
  TIME_DIMS,
  type fetchGroupedReportPages,
  groupingDimLabel,
  isGroupingDim,
  presetRange,
  type ConversionTimeBasis,
  type Dim,
  type FilterableDim,
  type GroupedRow,
  type GroupingDim,
  type RangeKey,
  type ReportFilters,
} from "../../lib/report";
import { DEFAULT_REPORT_METRIC_KEYS, REPORT_METRICS } from "../../lib/report-catalog";
import { createReportQueryParams } from "../../lib/report-url-state";
import { RUM_ONLY_DIMENSIONS, RUM_SHARED_DIMENSIONS } from "../../../../shared/report-capabilities";

/** Resolved result type of `fetchGroupedReportPages`. */
export type GroupedReportData = Awaited<ReturnType<typeof fetchGroupedReportPages>>;

/** Rendered metric column definition for CreateReport table and CSV export. */
export interface MetricColumn {
  key: string;
  ast?: MetricAst | null;
  label: string;
  /** CSV export plain text (display uses `render`, which may include conditional formatting). */
  text: (r: GroupedRow) => string;
  render: (r: GroupedRow) => ReactNode;
  /** #1148 Sort value extractor (built-in columns use compute, custom columns use metricValue). */
  sortValue: (r: GroupedRow) => number | string | null;
}

/** Supported server-side filter operators for CreateReport chip filters (`<op>:<value>`). */
export type ReportFilterOperator = "eq" | "neq" | "in" | "not_in";

/** Applied report query configuration (URL-derived or restored from last-config snapshot). */
export interface AppliedReportConfig {
  dims: GroupingDim[];
  dateRange: DateRangeValue;
  filters: ReportFilters;
  timeBasis?: ConversionTimeBasis;
}

/** Quick-filter chip descriptor rendered in the CreateReport chips bar. */
export interface ChipDefinition {
  i18nKey: string;
  dim?: FilterableDim;
  disabled?: boolean;
}

/** Available filter operators in the chip popover selector. */
export const REPORT_FILTER_OPERATORS: ReadonlyArray<{ value: ReportFilterOperator; i18nKey: string }> = [
  { value: "eq", i18nKey: "report.chip.eq" },
  { value: "neq", i18nKey: "report.chip.neq" },
  { value: "in", i18nKey: "report.chip.in" },
  { value: "not_in", i18nKey: "report.chip.not_in" },
];

/** Quick-filter chips shown in the CreateReport toolbar. */
export const CHIPS: ChipDefinition[] = [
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

/** Default visible metric keys for a fresh CreateReport session. */
export const DEFAULT_VISIBLE = [...DEFAULT_REPORT_METRIC_KEYS] as string[];

/** Column persistence configuration for CreateReport. */
export const COLUMN_PREFERENCES = {
  storageKey: "create-report.columns.v1",
  defaultColumns: DEFAULT_VISIBLE,
  availableColumns: REPORT_METRICS.map((column) => column.key),
  allowAdditionalKey: (key: string) => key.startsWith("custom:") && key.length > 7,
};

/** Page size per grouped-report API request (#36). */
export const REPORT_PAGE_LIMIT = 2000;

/** Maximum rows fetched across paginated requests before truncation notice (#36). */
export const REPORT_MAX_ROWS = 20_000;

/** LocalStorage key for persisting the last executed CreateReport configuration (#492). */
export const LAST_CONFIG_KEY = "create-report.last-config.v1";

/** Parses an encoded filter string (`<op>:<value>`) into operator and raw value. */
export function splitReportFilter(raw: string | undefined): { op: ReportFilterOperator; value: string } {
  if (raw) {
    const idx = raw.indexOf(":");
    if (idx > 0) {
      const op = raw.slice(0, idx).toLowerCase();
      if (REPORT_FILTER_OPERATORS.some((candidate) => candidate.value === op)) {
        return { op: op as ReportFilterOperator, value: raw.slice(idx + 1) };
      }
    }
  }
  return { op: "eq", value: raw ?? "" };
}

/** Encodes a filter operator and value into the server query format. */
export function encodeReportFilter(op: ReportFilterOperator, value: string): string {
  return op === "eq" ? value : `${op}:${value}`;
}

/** Returns true if the grouping dimension is compatible with RUM-only queries. */
export function isRumCompatibleDim(dim: GroupingDim): boolean {
  return (
    RUM_ONLY_DIMENSIONS.has(dim) || RUM_SHARED_DIMENSIONS.has(dim) || (TIME_DIMS as readonly string[]).includes(dim)
  );
}

/** Returns true if the filter dimension is compatible with RUM-only queries. */
export function isRumCompatibleFilterDim(dim: FilterableDim): boolean {
  return RUM_ONLY_DIMENSIONS.has(dim) || RUM_SHARED_DIMENSIONS.has(dim);
}

/** Resolves the localized display label for a grouping dimension. */
export function dimLabel(d: GroupingDim, t: TFunction): string {
  return t(`report.dim.${d}`, { defaultValue: groupingDimLabel(d) });
}

/** Formats a grouping dimension cell value (localizing weekday numbers 1–7). */
export function groupingValueText(d: GroupingDim, value: string, t: TFunction): string {
  if (d === "weekday" && /^[1-7]$/.test(value)) {
    return t(`report.weekday.${value}`, { defaultValue: value });
  }
  return value;
}

/** Builds URLSearchParams for an executed CreateReport configuration. */
export function buildReportSearchParams(
  dims: GroupingDim[],
  filters: ReportFilters,
  dateRange: DateRangeValue,
  timeBasis: ConversionTimeBasis,
): URLSearchParams {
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
  return next;
}

/** Persists the executed CreateReport configuration to localStorage (#492). */
export function persistLastConfig(
  dims: GroupingDim[],
  filters: ReportFilters,
  dateRange: DateRangeValue,
  timeBasis: ConversionTimeBasis,
): void {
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
    /* Ignore storage quota / private mode failures */
  }
}

function parseStoredFilters(raw: unknown): ReportFilters {
  const filters: ReportFilters = {};
  if (!raw || typeof raw !== "object") return filters;
  for (const [dim, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isGroupingDim(dim) && typeof value === "string" && value) filters[dim as Dim] = value;
  }
  return filters;
}

function parseStoredDateRange(range: unknown, since: unknown, until: unknown): DateRangeValue {
  const preset = typeof range === "string" ? presetRange(range) : null;
  if (preset) return { kind: "preset", key: preset };
  if (typeof since === "string" && typeof until === "string") {
    const start = Date.parse(since);
    const end = Date.parse(until);
    if (Number.isFinite(start) && Number.isFinite(end) && start < end) {
      return {
        kind: "custom",
        range: { sinceIso: new Date(start).toISOString(), untilIso: new Date(end).toISOString() },
      };
    }
  }
  return { kind: "preset", key: "24h" as RangeKey };
}

/** Reads the last saved CreateReport configuration from localStorage (#492). */
export function readLastConfig(): AppliedReportConfig | null {
  try {
    const raw = localStorage.getItem(LAST_CONFIG_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const storedDims = Array.isArray(record.dims) ? record.dims.filter(isGroupingDim) : [];
    const dims = [...new Set(storedDims)].slice(0, 5) as GroupingDim[];
    if (dims.length === 0) return null;
    const filters = parseStoredFilters(record.filters);
    const dateRange = parseStoredDateRange(record.range, record.since, record.until);
    const timeBasis: ConversionTimeBasis | undefined =
      record.timeBasis === "click" || record.timeBasis === "conversion" ? record.timeBasis : undefined;
    return { dims, filters, dateRange, timeBasis };
  } catch {
    return null;
  }
}

/** Computes a deterministic cache/pagination signature for an applied report config (#141/E12). */
export function computeUrlSignature(applied: AppliedReportConfig | null): string {
  if (!applied) return "";
  const date =
    applied.dateRange.kind === "custom"
      ? `${applied.dateRange.range.sinceIso}/${applied.dateRange.range.untilIso}`
      : applied.dateRange.key;
  const stableFilters = Object.keys(applied.filters)
    .sort()
    .map((dim) => [dim, applied.filters[dim as Dim]]);
  return `${applied.dims.join(",")}|${JSON.stringify(stableFilters)}|${date}|${applied.timeBasis ?? "conversion"}`;
}

/** Returns a stable date key string for an applied report config. */
export function computeAppliedDateKey(applied: AppliedReportConfig | null): string {
  if (!applied) return "";
  return applied.dateRange.kind === "custom"
    ? `${applied.dateRange.range.sinceIso}/${applied.dateRange.range.untilIso}`
    : applied.dateRange.key;
}
