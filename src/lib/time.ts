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

/** 报表日界的起点（本地 00:00 → UTC ISO）。例：北京时间 11-04 00:00 = 11-03T16:00:00Z。 */
export function startOfReportDay(ms: number): string {
  const local = ms + REPORT_TZ_OFFSET_MS;
  const day = Math.floor(local / 86_400_000) * 86_400_000;
  return new Date(day - REPORT_TZ_OFFSET_MS).toISOString();
}
