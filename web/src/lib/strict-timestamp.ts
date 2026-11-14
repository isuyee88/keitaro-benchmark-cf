// strict-timestamp.ts —— #288 报表时间戳的共享严格解析。
// Why：fmtDateTime（report.ts）与 logDatePart（log-columns.ts）此前各自实现——
// 一个朴素字符串切片、一个宽松 Date.parse，对时区偏移/非法日期/美式格式口径不一。
// 本模块提供唯一解析契约，两个消费方从同一结果取件，
// 保证明细表与 CSV 的 ts 列和 year/month/day/hour 列必然一致。

/** 平年各月天数；闰年的 02-29 由 daysInMonth 单独放行。 */
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number =>
  month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];

// 只接受完整日期时间："YYYY-MM-DD" + "T"或空格 + "HH:mm:ss" + 可选小数秒 + 可选 Z/±HH:MM 偏移。
// 刻意不用 Date.parse / new Date(string)：它们实现相关且宽松，会放行 "2026-11-10"（仅日期）、
// "11/10/2026 12:00:00"（美式）等变体，正是 #288 要堵住的缺口。
const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))?$/;

/** 严格解析后的 UTC 部件：dateTime 供展示，year/month/day/hour 供日志分列。 */
export interface UtcTimestampParts {
  /** "YYYY-MM-DD HH:mm:ss"（UTC）。 */
  dateTime: string;
  year: string;
  month: string;
  day: string;
  hour: string;
}

/**
 * 把报表时间戳严格解析成 UTC 部件；不合格返回 null（调用方统一显示 "—"）。
 * - 无偏移视为 UTC（与后端存储口径一致）；±HH:MM 换算成 UTC，跨日/跨年由毫秒算术自然进位；
 * - 小数秒截断到秒；月/日（含闰年）/时/分/秒/偏移（绝对值 <24h）逐项校验，不靠 Date 的隐式回绕。
 */
export function parseStrictTimestamp(v: string): UtcTimestampParts | null {
  const match = TIMESTAMP_RE.exec(v);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, sign, offsetHourText, offsetMinuteText] =
    match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) return null;
  let offsetMinutes = 0;
  if (sign) {
    const offsetHour = Number(offsetHourText);
    const offsetMinute = Number(offsetMinuteText);
    if (offsetMinute > 59 || offsetHour * 60 + offsetMinute >= 24 * 60) return null;
    offsetMinutes = (sign === "-" ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  // Date.UTC（数字入参）与 toISOString 均为纯 UTC 运算、不经过本地时区，可安全用于偏移换算。
  const utcMs =
    Date.UTC(year, month - 1, day, Number(hourText), Number(minuteText), Number(secondText)) - offsetMinutes * 60_000;
  const iso = new Date(utcMs).toISOString();
  return {
    dateTime: `${iso.slice(0, 10)} ${iso.slice(11, 19)}`,
    year: iso.slice(0, 4),
    month: iso.slice(5, 7),
    day: iso.slice(8, 10),
    hour: iso.slice(11, 13),
  };
}
