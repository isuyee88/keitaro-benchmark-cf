import type { DateRangeValue } from "../components/DateRange";
import { parseFilterRules, type FilterRule, type FilterScope } from "../../../shared/table-filters";
import { dayKeyRange, presetRange, RANGES } from "./report";

export interface LogQuerySelection {
  dateRange: DateRangeValue;
  filters: FilterRule[];
  pageSize: number;
  error?: string;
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
  const fallback: LogQuerySelection = { dateRange: { kind: "preset", key: "24h" }, filters: [], pageSize: 25 };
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
      const key = presetRange(params.get("range") ?? "24h");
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
  for (const key of ["range", "since", "until", "filters", "size"]) next.delete(key);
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
