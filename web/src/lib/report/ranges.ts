/**
 * @module web/lib/report/ranges
 * Report date range presets, 5-minute cache-aligned relative windows,
 * UTC+8 calendar day boundaries (`#53`), and DST-aware IANA timezone boundaries (`#948`).
 */

import { dayKeyStartUtcTz, isoToDayKeyTz, tzOffsetMs } from "../calendar";
import { yearKeyRange } from "../report-range";

/** Supported report date range presets (`range=<key>` URL contract). */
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
  { key: "this_year", dayKey: "this_year", label: "This year" },
  { key: "last_year", dayKey: "last_year", label: "Last year" },
  { key: "all", dayKey: "all", label: "All time" },
] as const;

/** Union of valid {@link RANGES} preset keys. */
export type RangeKey = (typeof RANGES)[number]["key"];

/**
 * Safely narrows an arbitrary string to {@link RangeKey}, returning `null` if unknown.
 *
 * @param key - Candidate range key string.
 * @returns Validated {@link RangeKey} or `null`.
 */
export function presetRange(key: string | null | undefined): RangeKey | null {
  return (RANGES as readonly { key: string }[]).some((r) => r.key === key) ? (key as RangeKey) : null;
}

function isHoursRange(r: (typeof RANGES)[number]): r is Extract<(typeof RANGES)[number], { hours: number }> {
  return "hours" in r;
}

/**
 * Returns the hour duration for rolling-window presets, defaulting to `24`.
 *
 * @param key - Range preset key.
 * @returns Number of hours for the preset.
 */
export function rangeHours(key: string | null): number {
  const r = RANGES.find((r) => r.key === key);
  return r && isHoursRange(r) ? r.hours : 24;
}

const SINCE_BUCKET_MS = 5 * 60_000;
const REPORT_TZ_OFFSET_MS = 8 * 3600_000;

/**
 * Computes a 5-minute-floored ISO-8601 UTC start timestamp `hours` before `now`
 * so concurrent requests share browser/KV cache keys.
 *
 * @param hours - Lookback duration in hours.
 * @param now - Reference epoch milliseconds (defaults to `Date.now()`).
 * @returns ISO-8601 UTC timestamp string.
 */
export function sinceFromHours(hours: number, now = Date.now()): string {
  const start = now - hours * 3600_000;
  return new Date(Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
}

/**
 * Returns the UTC epoch milliseconds corresponding to `00:00` of `now` in UTC+8.
 *
 * @param now - Reference epoch milliseconds (defaults to `Date.now()`).
 * @returns UTC epoch milliseconds for the start of the UTC+8 day.
 */
export function startOfLocalDay(now = Date.now()): number {
  const local = now + REPORT_TZ_OFFSET_MS;
  const dayStartLocal = Math.floor(local / 86400_000) * 86400_000;
  return dayStartLocal - REPORT_TZ_OFFSET_MS;
}

function monthStartShift(todayStart: number, shiftBack: number): number {
  const local = todayStart + REPORT_TZ_OFFSET_MS;
  const d = new Date(local);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const sinceLocal = Date.UTC(year, month - shiftBack, 1);
  return sinceLocal - REPORT_TZ_OFFSET_MS;
}

/**
 * Computes `[sinceIso, untilIso)` calendar boundaries in UTC+8 for named presets
 * (`today`, `yesterday`, `this_week`, `this_month`, `last_month`, `this_year`, `last_year`, `all`).
 *
 * @param key - Named day-boundary preset key.
 * @param now - Reference epoch milliseconds (defaults to `Date.now()`).
 * @returns Half-open `[sinceIso, untilIso)` ISO-8601 window.
 */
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
  if (key === "last_month") {
    return { sinceIso: bucketIso(monthStartShift(todayStart, 1)), untilIso: bucketIso(monthStartShift(todayStart, 0)) };
  }
  if (key === "this_year" || key === "last_year" || key === "all") {
    return yearKeyRange(key, now);
  }
  const sinceMs = todayStart - 86400_000;
  return { sinceIso: new Date(sinceMs).toISOString(), untilIso: bucketIso(todayStart) };
}

/**
 * Returns the 5-minute-floored UTC epoch milliseconds corresponding to `00:00`
 * in the given IANA timezone (`#948`).
 *
 * @param zone - IANA timezone identifier (e.g. `"America/New_York"`).
 * @param now - Reference epoch milliseconds (defaults to `Date.now()`).
 * @returns UTC epoch milliseconds for local midnight.
 */
export function startOfLocalDayTz(zone: string, now = Date.now()): number {
  const dayKey = isoToDayKeyTz(new Date(now).toISOString(), zone);
  const start = dayKey ? dayKeyStartUtcTz(dayKey, zone) : undefined;
  if (start == null) return startOfLocalDay(now);
  return Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS;
}

function priorLocalDayStartTz(localMidnightMs: number, zone: string): number {
  const off = tzOffsetMs(zone, localMidnightMs);
  const local = new Date(localMidnightMs + off);
  const base = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - 1);
  return base - tzOffsetMs(zone, base + 12 * 3600_000);
}

function monthStartShiftTz(todayStartMs: number, shiftBack: number, zone: string): number {
  const off = tzOffsetMs(zone, todayStartMs);
  const local = new Date(todayStartMs + off);
  const sinceLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - shiftBack, 1);
  return sinceLocal - tzOffsetMs(zone, sinceLocal + 12 * 3600_000);
}

/**
 * DST-aware version of {@link dayKeyRange} using an explicit IANA timezone (`#948`).
 *
 * @param key - Named day-boundary preset key.
 * @param zone - IANA timezone identifier.
 * @param now - Reference epoch milliseconds (defaults to `Date.now()`).
 * @returns Half-open `[sinceIso, untilIso)` ISO-8601 window.
 */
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
