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
  /** Server-side maintenance ID search (`q`); it is part of the shared URL query state. */
  search: string;
  error?: string;
}

export const MAX_LOG_PAGE_INDEX = 1000;
/** Mirrors `src/lib/log-search.ts` (the worker rejects longer `q` values with HTTP 400). */
export const MAX_LOG_SEARCH_LENGTH = 64;
const MAX_CURSOR_FRAGMENT_LENGTH = 1_400_000; // 1,000 cursors with a bounded timestamp and 128-code-unit click ID.

/** Both log scopes keep their documented default observation window in one place. */
export function defaultRangeForScope(scope: FilterScope): DateRangeValue & { kind: "preset" } {
  return { kind: "preset", key: scope === "conversions" ? "7d" : "24h" };
}

export interface LogCursor {
  before: string;
  beforeId?: string | number;
  contextSnapshotIso?: string;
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
  return readLogSnapshotValue(params.get("snapshot"), now);
}

export function readLogSnapshotValue(raw: string | null, now = Date.now()): number | undefined {
  if (!raw || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return undefined;
  const iso = logTimestampUtc(raw);
  const timestamp = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(timestamp) && timestamp <= now + 300_000 ? timestamp : undefined;
}

export function parseClickCursor(value: unknown): ClickCursor | undefined {
  if (
    !isRecord(value) ||
    !isIsoDate(value.before) ||
    typeof value.beforeId !== "string" ||
    value.beforeId.length === 0 ||
    value.beforeId.length > 128
  )
    return undefined;
  return { before: value.before, beforeId: value.beforeId };
}

export function parseConversionCursor(
  value: unknown,
): (ConversionCursor & { contextSnapshotIso?: string }) | undefined {
  if (
    !isRecord(value) ||
    typeof value.before !== "string" ||
    typeof value.beforeId !== "number" ||
    !Number.isSafeInteger(value.beforeId) ||
    value.beforeId <= 0
  )
    return undefined;
  // D1 compares created_at as text, so the cutoff must use the same UTC ISO format.
  const before = logTimestampUtc(value.before);
  if (!before) return undefined;
  const { beforeId, contextSnapshotIso } = value;
  if (contextSnapshotIso === undefined) return { before, beforeId };
  if (
    !isIsoDate(contextSnapshotIso) ||
    !/^\d{4}-\d{2}-\d{2}T/.test(contextSnapshotIso) ||
    !(Date.parse(logTimestampUtc(contextSnapshotIso)!) <= Date.now() + 300_000)
  )
    return undefined;
  return { before, beforeId, contextSnapshotIso: logTimestampUtc(contextSnapshotIso)! };
}

export function readLogPageState<C>(
  params: URLSearchParams,
  parseCursor: (value: unknown) => C | undefined,
  allowEmptyCursor = false,
): LogPageState<C> {
  const rawPage = Number(params.get("page"));
  const page = Number.isInteger(rawPage) && rawPage > 0 && rawPage <= MAX_LOG_PAGE_INDEX ? rawPage : 0;
  const rawCursors = params.get("cursors");
  if (rawCursors === null && allowEmptyCursor) return { page, cursors: Array<C | undefined>(page + 1).fill(undefined) };
  try {
    const parsed: unknown = JSON.parse(rawCursors ?? "[null]");
    if (!Array.isArray(parsed) || parsed.length !== page + 1 || parsed[0] !== null)
      return { page: 0, cursors: [undefined] };
    const cursors: Array<C | undefined> = [undefined];
    for (const rawCursor of parsed.slice(1)) {
      if (rawCursor === null && allowEmptyCursor) {
        cursors.push(undefined);
      } else {
        const cursor = parseCursor(rawCursor);
        if (cursor === undefined) return { page: 0, cursors: [undefined] };
        cursors.push(cursor);
      }
    }
    return { page, cursors };
  } catch {
    return { page: 0, cursors: [undefined] };
  }
}

export function writeLogPageState<C extends LogCursor>(
  current: URLSearchParams,
  state: LogPageState<C>,
): URLSearchParams {
  const next = new URLSearchParams(current);
  next.delete("page");
  next.delete("cursors");
  if (
    Number.isInteger(state.page) &&
    state.page > 0 &&
    state.page <= MAX_LOG_PAGE_INDEX &&
    state.cursors.length === state.page + 1
  ) {
    next.set("page", String(state.page));
    if (state.cursors.some(Boolean)) {
      next.set(
        "cursors",
        JSON.stringify(
          state.cursors.map((cursor) => (cursor ? { before: cursor.before, beforeId: cursor.beforeId } : null)),
        ),
      );
    }
  }
  return next;
}

/** Cursor history is bookmarkable without being sent in the HTTP request target. */
export function readLogLocation(search: string, hash: string): URLSearchParams {
  const params = new URLSearchParams(search);
  if (!hash.startsWith("#cursors=")) return params;
  const cursors = hash.length <= MAX_CURSOR_FRAGMENT_LENGTH ? new URLSearchParams(hash.slice(1)).get("cursors") : null;
  params.set("cursors", cursors ?? "");
  return params;
}

export function writeLogLocation(params: URLSearchParams): { search: string; hash: string } {
  const query = new URLSearchParams(params);
  const cursors = query.get("cursors");
  query.delete("cursors");
  return {
    search: query.size ? "?" + query.toString() : "",
    hash: cursors ? "#" + new URLSearchParams({ cursors }).toString() : "",
  };
}

export function resetLogObservation(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of ["page", "cursors", "snapshot", "context_snapshot"]) next.delete(key);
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

export const DEFAULT_LOG_PAGE_SIZE = 25;
export const LOG_PAGE_SIZES = [25, 50, 100] as const;

export function readLogQuery(params: URLSearchParams, scope: FilterScope): LogQuerySelection {
  const fallback: LogQuerySelection = {
    dateRange: defaultRangeForScope(scope),
    filters: [],
    pageSize: DEFAULT_LOG_PAGE_SIZE,
    search: "",
  };
  try {
    const filters = parseFilterRules(params.get("filters") ?? undefined, scope);
    // Match the worker contract (one trimmed value, max 64 code units) instead of silently
    // sending a search the API will reject.
    if (params.getAll("q").length > 1) throw new Error("Invalid log search");
    const search = (params.get("q") ?? "").trim();
    if (search.length > MAX_LOG_SEARCH_LENGTH) throw new Error("Invalid log search");
    const size = params.get("size");
    const pageSize = size === null ? DEFAULT_LOG_PAGE_SIZE : Number(size);
    if (!(LOG_PAGE_SIZES as readonly number[]).includes(pageSize)) throw new Error("Invalid log page size");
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
      const key = presetRange(params.get("range") ?? defaultRangeForScope(scope).key);
      if (!key) throw new Error("Invalid log date preset");
      dateRange = { kind: "preset", key };
    }
    return { dateRange, filters, pageSize, search };
  } catch (error) {
    // Do not silently drop malformed filters and accidentally query a broader population.
    return { ...fallback, error: error instanceof Error ? error.message : "Invalid log query" };
  }
}

export function writeLogQuery(current: URLSearchParams, selection: LogQuerySelection): URLSearchParams {
  const next = resetLogObservation(current);
  for (const key of ["range", "since", "until", "filters", "size", "q"]) next.delete(key);
  if (selection.dateRange.kind === "custom") {
    next.set("since", selection.dateRange.range.sinceIso);
    next.set("until", selection.dateRange.range.untilIso);
  } else {
    next.set("range", selection.dateRange.key);
  }
  if (selection.filters.length) next.set("filters", JSON.stringify(selection.filters));
  if (selection.pageSize !== DEFAULT_LOG_PAGE_SIZE) next.set("size", String(selection.pageSize));
  const search = selection.search.trim().slice(0, MAX_LOG_SEARCH_LENGTH);
  if (search) next.set("q", search);
  return next;
}
