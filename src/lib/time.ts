// time.ts —— 报表时间窗下界的确定性归一（PERF1 缓存命中率）。
// 客户端未显式传 since_iso 时，若每次请求都用 Date.now()，KV/浏览器缓存键每次都变，
// 缓存等于失效。这里把「近 N 小时」的起点按 5 分钟向下取整：同一个 5 分钟窗口内
// 所有请求共享同一个 since，KV 命中率与浏览器缓存命中率同时提升；代价是窗口最多早 5 分钟。
export const SINCE_BUCKET_MS = 5 * 60_000;

/** 近 hours 小时的窗口起点（UTC ISO，5 分钟粒度）。now 可注入以便测试。 */
export function defaultSince(hours = 24, now = Date.now()): string {
  const start = now - hours * 3600_000;
  return new Date(Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
}

/** 显式 since_iso 必须是非空、长度受限、可解析的 ISO 时间；防超长缓存键/参数。 */
export function isValidSince(value: string | undefined): boolean {
  if (!value) return true;
  return value.length <= 64 && !Number.isNaN(Date.parse(value));
}

export function sinceFromQuery(value: string | undefined, hours = 24): string {
  return value || defaultSince(hours);
}

/** 向下取整到整点（UTC）。汇总/历史读取以小时为最小粒度。 */
export function floorHour(ms: number): number {
  return Math.floor(ms / 3600_000) * 3600_000;
}

/** 汇总/报表使用的「今天」时区偏移：Asia/Shanghai（UTC+8，无夏令时）。 */
export const REPORT_TZ_OFFSET_MS = 8 * 3600_000;

/** 某 IANA 时区在 nowMs 时刻相对 UTC 的毫秒偏移（用 Intl 计算，Workers 支持）。 */
export function utcOffsetMs(tzIana: string, nowMs: number): number {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tzIana,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const parts = formatter.formatToParts(new Date(nowMs));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return asUtc - Math.floor(nowMs / 1000) * 1000;
  } catch {
    return REPORT_TZ_OFFSET_MS; // 非法/未知 IANA → 回退 UTC+8（与现状一致，不破坏）。
  }
}

/** 报表日界的起点（本地 00:00 → UTC ISO）。例：北京时间 11-04 00:00 = 11-03T16:00:00Z。默认 Asia/Shanghai。 */
export function startOfReportDay(ms: number, tzIana = "Asia/Shanghai"): string {
  const offset = utcOffsetMs(tzIana, ms);
  const local = ms + offset;
  const day = Math.floor(local / 86_400_000) * 86_400_000;
  return new Date(day - offset).toISOString();
}
