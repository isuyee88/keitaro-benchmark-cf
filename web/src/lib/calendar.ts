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
