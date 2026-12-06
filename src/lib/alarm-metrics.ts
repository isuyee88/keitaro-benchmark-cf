// alarm-metrics.ts —— #953/#954：告警运行时所需的指标加载（AlarmRuntime.loadMetrics 的数据侧）。
// 先实现最不歧义、最可测的：转化骤降（当前窗口 vs 前一窗口的 conversion 计数，D1）。ROI（需 AE 成本）与
// cap（需目标 offer）为后续切片。窗口默认 24h。
import { queryOne, type DbLike } from "../infra/db";

export interface ConversionDropMetric {
  current: number;
  previous: number;
}

const WINDOW_MS = 24 * 3_600_000;

async function countConversions(db: DbLike, fromMs: number, toMs: number): Promise<number> {
  const row = await queryOne<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM conversions WHERE created_at >= ?1 AND created_at < ?2",
    [new Date(fromMs).toISOString(), new Date(toMs).toISOString()],
  );
  return Number(row?.n ?? 0);
}

/**
 * 加载「转化骤降」指标：current=近 windowMs 内转化数，previous=前一个 windowMs 内转化数。
 * 两端至少一个窗口无数据返回 null（无法判定骤降）。
 */
export async function loadConversionDropMetric(
  db: DbLike,
  nowMs = Date.now(),
  windowMs = WINDOW_MS,
): Promise<ConversionDropMetric | null> {
  const currentFrom = nowMs - windowMs;
  const prevFrom = nowMs - 2 * windowMs;
  const current = await countConversions(db, currentFrom, nowMs);
  const previous = await countConversions(db, prevFrom, currentFrom);
  return { current, previous };
}
