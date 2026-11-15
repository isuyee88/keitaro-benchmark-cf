// report-range.ts —— #232 报表日期预设统一契约（年/全时段扩展）。
// Why 单独成模块：report.ts 的 RANGES/dayKeyRange 承载既有 9 预设（UTC+8 口径，#53 收口），
// 本模块只追加 This year / Last year / All time 三个预设的纯函数边界计算，供 report.ts
// 以追加方式接入（依赖方向单向 report → report-range → calendar，不形成循环）。
//
// #232 时区/边界契约（各报表页统一口径，单一来源）：
// - 报表口径固定 UTC+8（TZ_OFFSET_MS 与 src/lib/time.ts REPORT_TZ_OFFSET_MS 同值镜像，
//   calendar.ts 同源）。固定偏移不存在夏令时跳变，因此 Today/Yesterday/This week/月/年
//   等日界预设跨 DST、跨日、跨闰年均无歧义；用户级可配置 IANA 时区属 #232 权限模型后续。
// - Last N days 为滚动窗口（N×24h，如 Last 7 days 恒 = 168h），不是日历日——与 Keitaro
//   参考端相对窗口语义一致，且完全不依赖时区的 DST 规则。
// - 周起始契约：This week 以周一为一周起点（report.ts dayKeyRange 的 daysSinceMonday），
//   对齐 Keitaro 账户偏好默认 First day of week = Monday；可配置周起始属后续。
// - 所有窗口为左闭右开 [sinceIso, untilIso)；当前周期预设（today/this_week/this_month/
//   this_year/all）的 until = 当前 5 分钟桶（与 report.ts SINCE_BUCKET_MS 缓存口径一致），
//   完整历史周期（yesterday/last_month/last_year）的 until = 下一周期起点。
// - URL 键名沿用既有 range=<key>（#47/#141 契约），新键 this_year/last_year/all 不改写键名。
import { TZ_OFFSET_MS } from "./calendar";

// 与 report.ts SINCE_BUCKET_MS 同值副本（5 分钟桶）。Why 本地副本：避免为复用常量而
// 让 report-range 反向 import report.ts 形成循环依赖；两处由各自单测锁定同值语义。
const SINCE_BUCKET_MS = 5 * 60_000;

/** 追加预设：沿用 RANGES 条目形状（key=URL 键、dayKey=日界键、label=UI 文案）。 */
export const EXTRA_REPORT_RANGES = [
  { key: "this_year", dayKey: "this_year", label: "This year" },
  { key: "last_year", dayKey: "last_year", label: "Last year" },
  { key: "all", dayKey: "all", label: "All time" },
] as const;

export type ExtraRangeKey = (typeof EXTRA_REPORT_RANGES)[number]["key"];

/** UTC+8 本地某年 1 月 1 日 00:00 对应的 UTC 时刻。 */
function yearStartUtc(year: number): number {
  return Date.UTC(year, 0, 1) - TZ_OFFSET_MS;
}

/**
 * 年/全时段预设的窗口计算（与 report.ts dayKeyRange 同一返回契约）。
 * - this_year：[本地今年1月1日00:00, 当前 5 分钟桶)；年初边界产生 since+1 的非空窗口。
 * - last_year：[去年1月1日, 今年1月1日) 本地——until 是今年起点，不混入今年已过天数
 *   （同 review-gate 对 last_month 的 P0 修法）。
 * - all：[epoch, 当前 5 分钟桶)——Keitaro All time = 无下界全时段；epoch 作为稳定下界
 *   让 since_iso 恒有值（排序/缓存键稳定），不依赖数据最早时间。
 */
export function yearKeyRange(key: string, now = Date.now()): { sinceIso: string; untilIso: string } {
  const bucket = Math.floor(now / SINCE_BUCKET_MS) * SINCE_BUCKET_MS;
  const localYear = new Date(now + TZ_OFFSET_MS).getUTCFullYear();
  if (key === "this_year") {
    const since = yearStartUtc(localYear);
    return { sinceIso: new Date(since).toISOString(), untilIso: new Date(Math.max(bucket, since + 1)).toISOString() };
  }
  if (key === "last_year") {
    return {
      sinceIso: new Date(yearStartUtc(localYear - 1)).toISOString(),
      untilIso: new Date(yearStartUtc(localYear)).toISOString(),
    };
  }
  if (key === "all") {
    return { sinceIso: "1970-01-01T00:00:00.000Z", untilIso: new Date(bucket).toISOString() };
  }
  throw new Error(`Unknown extra report range: ${key}`);
}
