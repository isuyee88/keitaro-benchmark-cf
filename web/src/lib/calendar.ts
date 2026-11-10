// calendar.ts —— #117 从 DateRange.tsx 抽出的日历纯函数（便于单测，不依赖 React/DOM）。
// 口径：报表时区 UTC+8（src/lib/time.ts REPORT_TZ_OFFSET_MS 镜像），周一起的 6x7 网格。

export const TZ_OFFSET_MS = 8 * 3600_000; // 报表口径 UTC+8

/** 日历单元格：day 序数（UTC+8 轴），禁选未来/上界之后。 */
export interface DayCell {
  dayMs: number; // UTC+8 轴 day 起点（本地 00:00）
  label: number; // 1..31
  muted: boolean; // 非当月
}

/** UTC+8 轴年月 → anchor（本地 1 日 00:00 的 UTC 时刻）。month 取 0-11，可越界（13/-1 = 次年1月/上一年12月）。 */
export function monthAnchorUtc(year: number, month: number): number {
  return Date.UTC(year, month, 1) - TZ_OFFSET_MS;
}

// #120：custom 区间 URL 序列化。since/until 存 UTC+8 日界日期（YYYY-MM-DD），
// 与 #47 的 range=<key> 共存（custom 写 since/until、preset 写 range，二者互斥不并存）。
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Convert a datetime-local value to an ISO instant using the reporting UTC+8 timezone. */
export function dateTimeLocalToIso(value: string): string | null {
  const match = LOCAL_DATE_TIME_RE.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const ms = Date.UTC(year, month - 1, day, hour, minute) - TZ_OFFSET_MS;
  const local = new Date(ms + TZ_OFFSET_MS);
  if (
    local.getUTCFullYear() !== year ||
    local.getUTCMonth() !== month - 1 ||
    local.getUTCDate() !== day ||
    local.getUTCHours() !== hour ||
    local.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return new Date(ms).toISOString();
}

/** Format an ISO instant for a datetime-local input in the reporting UTC+8 timezone. */
export function isoToDateTimeLocal(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 16);
}

/** Show exact bounds in the same timezone as the custom range inputs. */
export function formatCustomRange(sinceIso: string, untilIso: string): string {
  return `${isoToDateTimeLocal(sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(untilIso).replace("T", " ")} (UTC+8; end exclusive)`;
}

/** URL since/until 参数还原 custom 区间；格式非法或 until < since 返回 null（回退默认，对齐 #47 语义）。 */
export function customRangeFromDayKeys(
  since: string | null,
  until: string | null,
): { sinceIso: string; untilIso: string } | null {
  if (!since || !until || !DAY_RE.test(since) || !DAY_RE.test(until)) return null;
  const isRealDay = (day: string) => {
    const timestamp = Date.parse(`${day}T00:00:00.000Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day;
  };
  if (!isRealDay(since) || !isRealDay(until)) return null;
  if (until < since) return null;
  const sinceMs = Date.parse(since) - TZ_OFFSET_MS; // 该日 00:00 UTC+8（DateRange applyPick 的 dayMs 同构）
  const untilMs = Date.parse(until) - TZ_OFFSET_MS;
  return {
    sinceIso: new Date(sinceMs).toISOString(),
    untilIso: new Date(untilMs + 86400_000).toISOString(), // 左闭右开：until = end+1 天 00:00
  };
}

/** Restore either the legacy day keys or exact ISO timestamps from URL parameters. */
export function customRangeFromQueryValues(
  since: string | null,
  until: string | null,
): { sinceIso: string; untilIso: string } | null {
  if (!since || !until) return null;
  if (DAY_RE.test(since) && DAY_RE.test(until)) return customRangeFromDayKeys(since, until);
  const sinceMs = Date.parse(since);
  const untilMs = Date.parse(until);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs >= untilMs) return null;
  return { sinceIso: new Date(sinceMs).toISOString(), untilIso: new Date(untilMs).toISOString() };
}

/** Preserve compact day keys for whole-day ranges; exact custom times remain ISO instants. */
export function customRangeToQueryValues(r: { sinceIso: string; untilIso: string }): {
  since: string;
  until: string;
} {
  const sinceMs = Date.parse(r.sinceIso);
  const untilMs = Date.parse(r.untilIso);
  if (
    Number.isFinite(sinceMs) &&
    Number.isFinite(untilMs) &&
    (sinceMs + TZ_OFFSET_MS) % 86400_000 === 0 &&
    (untilMs + TZ_OFFSET_MS) % 86400_000 === 0
  ) {
    return customRangeToDayKeys(r);
  }
  return { since: new Date(sinceMs).toISOString(), until: new Date(untilMs).toISOString() };
}

/** custom 区间编码为 URL 参数（DateRange 的 untilIso = end+1 天，编码时减回 end 日）。 */
export function customRangeToDayKeys(r: { sinceIso: string; untilIso: string }): { since: string; until: string } {
  return {
    since: new Date(Date.parse(r.sinceIso) + TZ_OFFSET_MS).toISOString().slice(0, 10),
    until: new Date(Date.parse(r.untilIso) + TZ_OFFSET_MS - 86400_000).toISOString().slice(0, 10),
  };
}

/** UTC+8 轴 day 起点（本地 00:00）的 day 序数。 */
export function dayOrdinal(dayMs: number): number {
  return Math.floor((dayMs + TZ_OFFSET_MS) / 86400_000);
}

/** anchor 的下一个月 anchor。 */
export function nextMonth(anchor: number): number {
  const d = new Date(anchor + TZ_OFFSET_MS);
  return monthAnchorUtc(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

/** 生成 [monthAnchor, monthAnchor+1月) 的 6x7 网格（周一起），muted 标注当月外天。 */
export function monthGrid(monthAnchor: number): DayCell[] {
  const localAnchor = monthAnchor + TZ_OFFSET_MS;
  const firstDow = new Date(localAnchor).getUTCDay(); // 0=Sunday
  const lead = (firstDow + 6) % 7; // 周一起的补位数
  const gridStart = monthAnchor - lead * 86400_000;
  const cells: DayCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dayMs = gridStart + i * 86400_000;
    cells.push({
      dayMs,
      label: new Date(dayMs + TZ_OFFSET_MS).getUTCDate(),
      muted: i < lead || new Date(dayMs + TZ_OFFSET_MS).getUTCMonth() !== new Date(localAnchor).getUTCMonth(),
    });
  }
  return cells;
}
