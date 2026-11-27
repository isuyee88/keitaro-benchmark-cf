import type { DateRangeValue } from "../components/DateRange";
import { parseFilterRules, type FilterRule, type FilterScope } from "../../../shared/table-filters";
import { dayKeyRange, presetRange, RANGES } from "./report";
import type { ClickCursor } from "./clicks";
import type { ConversionCursor } from "./conversions";
import { logTimestampUtc } from "./log-timestamp";

export interface LogQuerySelection {
  dateRange: DateRangeValue;
  filters: FilterRule[];
  pageSize: number;
  error?: string;
}

export interface LogPageState<C> {
  page: number;
  cursors: Array<C | undefined>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && logTimestampUtc(value) !== null;
}

/** A bookmark freezes the observation window, even when reopened on another day. */
export function readLogSnapshot(params: URLSearchParams, now = Date.now()): number | undefined {
  const raw = params.get("snapshot");
  if (!raw || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return undefined;
  const iso = logTimestampUtc(raw);
  const timestamp = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(timestamp) && timestamp <= now + 300_000 ? timestamp : undefined;
}

export function isClickCursor(value: unknown): value is ClickCursor {
  return (
    isRecord(value) &&
    isIsoDate(value.before) &&
    typeof value.beforeId === "string" &&
    value.beforeId.length > 0 &&
    value.beforeId.length <= 128
  );
}

export function isConversionCursor(value: unknown): value is ConversionCursor {
  const contextSnapshotIso = isRecord(value) ? value.contextSnapshotIso : undefined;
  return (
    isRecord(value) &&
    isIsoDate(value.before) &&
    typeof value.beforeId === "number" &&
    Number.isSafeInteger(value.beforeId) &&
    value.beforeId > 0 &&
    (contextSnapshotIso === undefined ||
      (typeof contextSnapshotIso === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(contextSnapshotIso) &&
        isIsoDate(contextSnapshotIso) &&
        Date.parse(contextSnapshotIso) <= Date.now() + 300_000))
  );
}

export function readLogPageState<C>(
  params: URLSearchParams,
  isCursor: (value: unknown) => value is C,
  allowEmptyCursor = false,
): LogPageState<C> {
  const rawPage = Number(params.get("page"));
  const page = Number.isInteger(rawPage) && rawPage > 0 && rawPage <= 1000 ? rawPage : 0;
  try {
    const parsed: unknown = JSON.parse(params.get("cursors") ?? "[null]");
    if (
      !Array.isArray(parsed) ||
      parsed.length !== page + 1 ||
      parsed[0] !== null ||
      parsed.slice(1).some((cursor) => (cursor === null ? !allowEmptyCursor : !isCursor(cursor)))
    )
      return { page: 0, cursors: [undefined] };
    return { page, cursors: parsed.map((cursor) => (cursor == null ? undefined : (cursor as C))) };
  } catch {
    return { page: 0, cursors: [undefined] };
  }
}

export function writeLogPageState<C>(current: URLSearchParams, state: LogPageState<C>): URLSearchParams {
  const next = new URLSearchParams(current);
  next.delete("page");
  next.delete("cursors");
  if (state.page > 0 && state.cursors.length === state.page + 1) {
    next.set("page", String(state.page));
    next.set("cursors", JSON.stringify(state.cursors.map((cursor) => cursor ?? null)));
  }
  return next;
}

/** Logs use an exact observation window; aggregate report cache buckets stay unchanged. */
export function logRangeBounds(value: DateRangeValue, snapshot: number): { since: string; until: string } {
  if (value.kind === "custom") return { since: value.range.sinceIso, until: value.range.untilIso };
  const range = RANGES.find((candidate) => candidate.key === value.key)!;
  if ("hours" in range) {
    return {
      since: new Date(snapshot - range.hours * 3600_000).toISOString(),
      until: new Date(snapshot).toISOString(),
    };
  }
  const bounds = dayKeyRange(range.dayKey, snapshot);
  const live = ["today", "this_week", "this_month"].includes(range.dayKey);
  // At precisely the start of a new day, use the smallest valid half-open window.
  return {
    since: bounds.sinceIso,
    until: live ? new Date(Math.max(snapshot, Date.parse(bounds.sinceIso) + 1)).toISOString() : bounds.untilIso,
  };
}

export function readLogQuery(params: URLSearchParams, scope: FilterScope): LogQuerySelection {
  const defaultRange = scope === "conversions" ? "7d" : "24h";
  const fallback: LogQuerySelection = { dateRange: { kind: "preset", key: defaultRange }, filters: [], pageSize: 25 };
  try {
    const filters = parseFilterRules(params.get("filters") ?? undefined, scope);
    const size = params.get("size");
    const pageSize = size === null ? 25 : Number(size);
    if (![25, 100].includes(pageSize)) throw new Error("Invalid log page size");
    const since = params.get("since");
    const until = params.get("until");
    let dateRange: DateRangeValue;
    if (since !== null || until !== null) {
      const start = since ? Date.parse(since) : NaN;
      const end = until ? Date.parse(until) : NaN;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error("Invalid log date range");
      dateRange = {
        kind: "custom",
        range: { sinceIso: new Date(start).toISOString(), untilIso: new Date(end).toISOString() },
      };
    } else {
      const key = presetRange(params.get("range") ?? defaultRange);
      if (!key) throw new Error("Invalid log date preset");
      dateRange = { kind: "preset", key };
    }
    return { dateRange, filters, pageSize };
  } catch (error) {
    // Do not silently drop malformed filters and accidentally query a broader population.
    return { ...fallback, error: error instanceof Error ? error.message : "Invalid log query" };
  }
}

export function writeLogQuery(current: URLSearchParams, selection: LogQuerySelection): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const key of ["range", "since", "until", "filters", "size", "page", "cursors", "snapshot"]) next.delete(key);
  if (selection.dateRange.kind === "custom") {
    next.set("since", selection.dateRange.range.sinceIso);
    next.set("until", selection.dateRange.range.untilIso);
  } else {
    next.set("range", selection.dateRange.key);
  }
  if (selection.filters.length) next.set("filters", JSON.stringify(selection.filters));
  if (selection.pageSize !== 25) next.set("size", String(selection.pageSize));
  return next;
}
