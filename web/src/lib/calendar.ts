// calendar.ts —— #117 从 DateRange.tsx 抽出的日历纯函数（便于单测，不依赖 React/DOM）。
// 口径：报表时区 UTC+8（src/lib/time.ts REPORT_TZ_OFFSET_MS 镜像），周一起的 6x7 网格。
// #948/#942：新增时区感知原语（tzOffsetMs + dayKey 编码/解码 + 日序），供报表时区切换后自定义区间对齐；既有 UTC+8 函数不动。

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

/** Show exact bounds in the same timezone as the custom range inputs.
 * #1549: the trailing suffix is caller-translatable (`dateRange.customSuffix`); default stays English. */
export function formatCustomRange(sinceIso: string, untilIso: string, suffix = "(UTC+8; end exclusive)"): string {
  return `${isoToDateTimeLocal(sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(untilIso).replace("T", " ")} ${suffix}`;
}

/** URL since/until 参数还原 custom 区间；格式非法或 until < since 返回 null（回退默认，对齐 #47 语义）。
 *  #948：传 zone 时按该 IANA 时区的本地 00:00 取日界（DST 感知）；缺省 = 既有 UTC+8 legacy（字节不变）。 */
export function customRangeFromDayKeys(
  since: string | null,
  until: string | null,
  zone?: string,
): { sinceIso: string; untilIso: string } | null {
  if (!since || !until || !DAY_RE.test(since) || !DAY_RE.test(until)) return null;
  const isRealDay = (day: string) => {
    const timestamp = Date.parse(`${day}T00:00:00.000Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day;
  };
  if (!isRealDay(since) || !isRealDay(until)) return null;
  if (until < since) return null;
  const sinceMs = zone ? dayKeyStartUtcTz(since, zone) : Date.parse(since) - TZ_OFFSET_MS; // 该日 00:00
  const untilMs = zone ? dayKeyStartUtcTz(until, zone) : Date.parse(until) - TZ_OFFSET_MS;
  if (!Number.isFinite(sinceMs || 0) || !Number.isFinite(untilMs || 0)) return null;
  return {
    sinceIso: new Date(sinceMs!).toISOString(),
    untilIso: new Date(untilMs! + 86400_000).toISOString(), // 左闭右开：until = end+1 天 00:00
  };
}

/** Restore either the legacy day keys or exact ISO timestamps from URL parameters. */
export function customRangeFromQueryValues(
  since: string | null,
  until: string | null,
  zone?: string,
): { sinceIso: string; untilIso: string } | null {
  if (!since || !until) return null;
  if (DAY_RE.test(since) && DAY_RE.test(until)) return customRangeFromDayKeys(since, until, zone);
  const sinceMs = Date.parse(since);
  const untilMs = Date.parse(until);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs >= untilMs) return null;
  return { sinceIso: new Date(sinceMs).toISOString(), untilIso: new Date(untilMs).toISOString() };
}

/** 时区感知：某 UTC 时刻用该时区「该日正午」偏移归入的日键（与 isoToDayKeyTz 同口径）。 */
function dayKeyAtTz(ms: number, zone: string): string {
  return isoToDayKeyTz(new Date(ms).toISOString(), zone);
}

/** Preserve compact day keys for whole-day ranges; exact custom times remain ISO instants.
 *  #948：传 zone 时“整天”按该时区本地 00:00 判定并编码（DST 感知）。 */
export function customRangeToQueryValues(
  r: { sinceIso: string; untilIso: string },
  zone?: string,
): {
  since: string;
  until: string;
} {
  const sinceMs = Date.parse(r.sinceIso);
  const untilMs = Date.parse(r.untilIso);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs)) {
    return { since: new Date(sinceMs).toISOString(), until: new Date(untilMs).toISOString() };
  }
  if (zone) {
    const sinceKey = dayKeyAtTz(sinceMs, zone);
    // 整天：since 恰为该时区本地 00:00，且 untilIso 是 end+1 天本地 00:00。
    const wholeDay =
      sinceKey !== "" && dayKeyStartUtcTz(sinceKey, zone) === sinceMs && dayKeyAtTz(untilMs, zone) !== "";
    if (!wholeDay) {
      return { since: new Date(sinceMs).toISOString(), until: new Date(untilMs).toISOString() };
    }
    const untilEndIso = new Date(untilMs - 1).toISOString(); // 已是 end+1 天 00:00，end 日 = 前一瞬
    return { since: sinceKey, until: dayKeyAtTz(Date.parse(untilEndIso), zone) || sinceKey };
  }
  if ((sinceMs + TZ_OFFSET_MS) % 86400_000 === 0 && (untilMs + TZ_OFFSET_MS) % 86400_000 === 0) {
    return customRangeToDayKeys(r);
  }
  return { since: new Date(sinceMs).toISOString(), until: new Date(untilMs).toISOString() };
}

/** custom 区间编码为 URL 参数（DateRange 的 untilIso = end+1 天，编码时减回 end 日）。
 *  #948：传 zone 时按该时区日键编码（DST 感知）。 */
export function customRangeToDayKeys(
  r: { sinceIso: string; untilIso: string },
  zone?: string,
): { since: string; until: string } {
  if (zone) {
    const sinceKey = dayKeyAtTz(Date.parse(r.sinceIso), zone);
    const untilEndIso = new Date(Date.parse(r.untilIso) - 1).toISOString();
    return { since: sinceKey, until: dayKeyAtTz(Date.parse(untilEndIso), zone) || sinceKey };
  }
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

// ---------------------------------------------------------------------------
// #948：报表时区感知原语（纯函数；DST 感知）。既有 UTC+8 函数保持不动，供后续接线。
// ---------------------------------------------------------------------------

/** IANA 时区在某 UTC 时刻的偏移（毫秒，DST 感知）；非法区名回退 UTC+8（只读展示不抛错）。 */
export function tzOffsetMs(zone: string, atMs: number = Date.now()): number {
  try {
    const formatter = new Intl.DateTimeFormat("en", {
      timeZone: zone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const parts = formatter.formatToParts(new Date(atMs));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return Math.round(asUtc - Math.floor(atMs / 1000) * 1000);
  } catch {
    return TZ_OFFSET_MS;
  }
}

/** 时区感知：某日键(YYYY-MM-DD)该时区「本地 00:00」对应的 UTC 时刻；DST 切换日收敛到真实本地凌晨。非法日键 → null。 */
export function dayKeyStartUtcTz(day: string, zone: string): number | null {
  if (!DAY_RE.test(day)) return null;
  const base = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(base)) return null;
  // 先用该日正午的主导偏移猜本地凌晨；切换日 00:00 可能在切换前一侧，故再用该时刻取一次偏移收敛。
  let off = tzOffsetMs(zone, base + 12 * 3600_000);
  const start = base - off;
  off = tzOffsetMs(zone, start);
  return base - off;
}

/** 时区感知：ISO 时刻 → 该时区的日键(YYYY-MM-DD)（用该标的正午偏移，稳定跨 DST 切日）。非法 → ""。 */
export function isoToDayKeyTz(iso: string, zone: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + tzOffsetMs(zone, ms + 6 * 3600_000)).toISOString().slice(0, 10);
}

/** 时区感知：day 序数（该时区本地 00:00 起算）。 */
export function dayOrdinalTz(dayMs: number, zone: string, nowMs: number = Date.now()): number {
  return Math.floor((dayMs + tzOffsetMs(zone, nowMs)) / 86400_000);
}
