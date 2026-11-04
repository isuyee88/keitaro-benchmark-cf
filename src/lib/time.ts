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
