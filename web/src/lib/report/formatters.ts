/**
 * @module web/lib/report/formatters
 * Display formatting helpers for report time buckets, range labels,
 * precision-preserving currency values, percentages, integers, and timestamps.
 */

import { getDisplayCurrency, getDisplayMoneyDecimals } from "../display-currency";
import { formatDateTime, formatNumber } from "../display-format";
import { getDisplayTimezone } from "../display-timezone";
import i18n from "../i18n";
import { logTimestampUtc } from "../log-timestamp";
import { moneyDigits, nonZeroDigits, roundsToZero, type MoneyMetric } from "../money-precision";
import type { Bucket } from "./dimensions";

const WEEKDAY_LABEL: Record<string, string> = {
  "1": "Monday",
  "2": "Tuesday",
  "3": "Wednesday",
  "4": "Thursday",
  "5": "Friday",
  "6": "Saturday",
  "7": "Sunday",
};

/**
 * Formats a server-returned calendar bucket string for chart/table display.
 *
 * @param bucket - Raw bucket string from backend (`YYYY-MM-DD HH:MM:SS`, `YYYY-MM-01`, or `1..7`).
 * @param kind - Bucket granularity.
 * @returns Human-readable bucket label.
 */
export function bucketLabel(bucket: string, kind: Bucket): string {
  if (kind === "weekday") return i18n.t(`report.weekday.${bucket}`, { defaultValue: WEEKDAY_LABEL[bucket] ?? bucket });
  if (kind === "month") return bucket.slice(0, 7);
  if (kind === "hour") return bucket.slice(11, 16);
  return bucket.slice(0, 10);
}

/**
 * Returns the localized display label for a `RANGES` preset key (`#1549`).
 *
 * @param key - Range preset key.
 * @param fallback - Optional fallback label when translation is missing.
 * @returns Localized label string.
 */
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

/**
 * Formats a monetary value with ISO-4217 symbol/code and non-zero precision protection
 * (escalating decimals or falling back to scientific notation so non-zero values never render as `0`).
 *
 * @param v - Numeric monetary amount.
 * @param digits - Minimum decimal places (defaults to display settings).
 * @param currency - ISO-4217 currency code (defaults to display settings).
 * @returns Formatted currency string.
 */
export function fmtMoney(v: number, digits = getDisplayMoneyDecimals(), currency = getDisplayCurrency()): string {
  const code = (currency || "USD").toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code];
  const n = Number.isFinite(v) ? v : 0;
  const neg = n < 0;
  const abs = Math.abs(n);
  const d = nonZeroDigits(abs, digits);
  const amount = roundsToZero(abs, d) ? abs.toExponential(2) : abs.toFixed(d);
  const sign = neg ? "-" : "";
  return symbol ? `${sign}${symbol}${amount}` : `${sign}${code} ${amount}`;
}

/**
 * Formats a monetary value using the per-metric precision contract
 * (4+ decimals for `cost`/`cpc`/`epc`, 2+ for revenue/payout/profit).
 *
 * @param v - Numeric monetary amount.
 * @param metric - Metric identifier governing default precision.
 * @param currency - ISO-4217 currency code (defaults to display settings).
 * @returns Formatted currency string.
 */
export function fmtMetricMoney(v: number, metric: MoneyMetric, currency = getDisplayCurrency()): string {
  return fmtMoney(v, moneyDigits(v, metric, getDisplayMoneyDecimals()), currency);
}

/**
 * Formats a ratio (`0..1`) as a percentage with two decimal places.
 *
 * @param v - Ratio value (e.g. `0.1234` → `"12.34%"`).
 * @returns Formatted percentage string.
 */
export function fmtPct(v: number): string {
  return `${((v || 0) * 100).toFixed(2)}%`;
}

/**
 * Formats a numeric value rounded to the nearest locale-formatted integer.
 *
 * @param v - Numeric value.
 * @returns Locale-formatted integer string.
 */
export function fmtInt(v: number): string {
  return formatNumber(Math.round(v || 0));
}

/**
 * Formats a timestamp string as `"YYYY-MM-DD HH:mm:ss"` in the configured display timezone.
 *
 * @param v - Raw timestamp string.
 * @param zone - IANA timezone (defaults to display settings).
 * @returns Formatted date-time string, or `""` if invalid.
 */
export function fmtDateTime(v: string, zone = getDisplayTimezone()): string {
  const iso = logTimestampUtc(v);
  if (!iso) return "";
  return formatDateTime(iso, { zone });
}
