// display-format.ts —— #1549 全站统一日期/时间/数字格式化契约。
//
// 唯一口径（F-CROSS-13 / F-DASH-26 / F-LOG-10 联动）：
//   - 日期时间一律按 Settings → Main 的 reportTimezone（`getDisplayTimezone()`，缺省 UTC）格式化，
//     固定 `YYYY-MM-DD HH:mm:ss`（可排序、跨页/详情/导出/审计/CSV 一致）；非法/空输入返回空串，
//     绝不伪装成有效时间。调用方可将原始 ISO 放进 title/tooltip 以便对照 UTC。
//   - 数字按当前 i18n locale（`zh-CN` / `en-US`）分组/格式化，不再使用无 locale 的
//     `toLocaleString()`（浏览器区域设置会与界面语言不一致）。
//   - 需要明确 UTC 的调用方显式传 `{ zone: "UTC" }`；默认跟随展示时区。
import i18n from "./i18n";
import { getDisplayTimezone } from "./display-timezone";
import { logTimestampUtc } from "./log-timestamp";

export type FormatLocale = "en-US" | "zh-CN";

/** 当前界面语言对应的数字/日期 locale。 */
export function currentFormatLocale(): FormatLocale {
  const language = (i18n.language || i18n.resolvedLanguage || "en-US").toLowerCase();
  return language.startsWith("zh") ? "zh-CN" : "en-US";
}

/** Locale-aware number formatting; NaN/Infinity render as an empty string. */
export function formatNumber(
  value: number,
  options: Intl.NumberFormatOptions = {},
  locale: string = currentFormatLocale(),
): string {
  if (!Number.isFinite(value)) return "";
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return String(value);
  }
}

export interface DateTimeFormatOptions {
  /** IANA timezone; defaults to the Settings → Main report timezone (UTC fallback). */
  zone?: string;
}

/**
 * The single display format for timestamps across logs, reports, archive, exports and audit:
 * `YYYY-MM-DD HH:mm:ss` in the display timezone. Returns `""` for missing/invalid input.
 */
export function formatDateTime(iso: string | null | undefined, options: DateTimeFormatOptions = {}): string {
  if (!iso) return "";
  // Reject impossible calendar/clock values (e.g. Feb 30) instead of letting Date.parse roll them over.
  const normalized = logTimestampUtc(iso);
  if (!normalized) return "";
  const instant = Date.parse(normalized);
  if (!Number.isFinite(instant)) return "";
  const zone = options.zone ?? getDisplayTimezone();
  try {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: zone,
      hour12: false,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(instant));
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    // Intl 对 <1000 年返回非补零形式（如 "99"），补零到 4 位以对齐 ISO 切片的 4 位年份语义。
    const year = part("year").padStart(4, "0");
    return `${year}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;
  } catch {
    return iso.slice(0, 19).replace("T", " ");
  }
}

/** Calendar date (`YYYY-MM-DD`) in the display timezone; `""` for invalid input. */
export function formatDate(iso: string | null | undefined, options: DateTimeFormatOptions = {}): string {
  const full = formatDateTime(iso, options);
  return full ? full.slice(0, 10) : "";
}

/** True when a timestamp can be rendered by `formatDateTime`. */
export function isFormattableTimestamp(iso: string | null | undefined): boolean {
  return Boolean(formatDateTime(iso, { zone: "UTC" }));
}
