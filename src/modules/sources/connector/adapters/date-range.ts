/**
 * adapters/date-range.ts —— 适配器共用日期窗口校验与分段（ISO YYYY-MM-DD，UTC 日界）。
 *
 * 各平台对单次查询窗口有硬上限：MGID granular statistics max 90 天；TikTok `stat_time_day`
 * 维度 max 30 天；Outbrain 仅保留 3 年历史。超窗口时按平台上限分段拉取，外层仍受
 * `ADAPTER_MAX_PAGES` 与 `maxRows` 双重约束（见 http.ts 与各适配器注释）。
 */
import type { CostSyncRange } from "../types";
import { isoDateOrEmpty } from "../normalize";

const DAY_MS = 86_400_000;

export function isValidIsoDate(value: unknown): value is string {
  return typeof value === "string" && isoDateOrEmpty(value) === value;
}

/** 校验同步窗口：必须是真实存在的 YYYY-MM-DD 且 from <= to；非法直接拒绝，不猜测。 */
export function assertIsoDateRange(range: CostSyncRange): CostSyncRange {
  if (!isValidIsoDate(range.from) || !isValidIsoDate(range.to) || range.from > range.to) {
    throw new Error("invalid date range (expected YYYY-MM-DD with from <= to)");
  }
  return range;
}

/** 把闭区间窗口切成每段最多 `maxDays` 天（含首尾）的连续子窗口；maxDays 上限 366。 */
export function chunkDateRange(range: CostSyncRange, maxDays: number): CostSyncRange[] {
  const safe = assertIsoDateRange(range);
  const span = Math.max(1, Math.min(366, Math.floor(maxDays)));
  const fromMs = Date.parse(`${safe.from}T00:00:00.000Z`);
  const toMs = Date.parse(`${safe.to}T00:00:00.000Z`);
  const chunks: CostSyncRange[] = [];
  for (let start = fromMs; start <= toMs; start += span * DAY_MS) {
    const end = Math.min(start + (span - 1) * DAY_MS, toMs);
    chunks.push({ from: new Date(start).toISOString().slice(0, 10), to: new Date(end).toISOString().slice(0, 10) });
  }
  return chunks;
}
