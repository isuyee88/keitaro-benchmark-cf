// alarm-metrics.ts —— #953/#954：告警运行时所需的指标加载（AlarmRuntime.loadMetrics 的数据侧）。
// 先实现最不歧义、最可测的：转化骤降（当前窗口 vs 前一窗口的 conversion 计数，D1）、ROI（D1 收入 +
// 注入的 AE 成本）。cap（需目标 offer）为后续切片。窗口默认 24h。
import { queryOne, type DbLike } from "../infra/db";
import { queryReport, summaryClicksQuery } from "./report";
import { type ClickAeDataset } from "./ae-dataset";

export interface ConversionDropMetric {
  current: number;
  previous: number;
}

export interface RoiMetric {
  roi: number | null;
}

export interface CapHitMetric {
  capUsed: number;
  capLimit: number;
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

/**
 * 加载「ROI」指标：roi = (收入 - 成本) / 成本（近 windowMs 窗口）。
 * 收入取 conversions 中 status='approved' 的 SUM(revenue)（D1）；成本由调用方从 AE（点击成本）注入，
 * 以便本模块可测且与 AE 取数解耦。成本缺失/null → roi=null（不可判定）。
 */
export async function loadRoiMetric(
  db: DbLike,
  cost: number | null,
  nowMs = Date.now(),
  windowMs = WINDOW_MS,
): Promise<RoiMetric> {
  const row = await queryOne<{ r: number }>(
    db,
    "SELECT COALESCE(SUM(revenue),0) AS r FROM conversions WHERE created_at >= ?1 AND created_at < ?2 AND status='approved'",
    [new Date(nowMs - windowMs).toISOString(), new Date(nowMs).toISOString()],
  );
  const revenue = Number(row?.r ?? 0);
  if (cost == null) return { roi: null };
  const roi = (revenue - cost) / (cost > 0 ? cost : 1);
  return { roi: Number.isFinite(roi) ? roi : null };
}

/**
 * 加载近窗口点击成本（AE，复用 summaryClicksQuery 的 proven `SUM(double2)` 口径）。
 * AE 不可用/无数据 → null。
 */
export async function loadClickCost(
  ai: AnalyticsSQLBinding,
  dataset: ClickAeDataset,
  sinceISO: string,
  untilISO: string,
): Promise<number | null> {
  const q = summaryClicksQuery(sinceISO, untilISO, undefined, dataset);
  const rows = await queryReport<{ cost?: number | string }>(ai, q);
  if (!rows.length) return null;
  const cost = Number(rows[0]?.cost ?? 0);
  return Number.isFinite(cost) ? cost : null;
}

/**
 * 加载「Offer 日容量」指标：O(1) 读取 `offer_capacity_counters.day_used` 与 `offers.daily_cap`
 * （取已开启日 cap 的 Offer 中使用率 `day_used / daily_cap` 最高者）。无数据时安全返回 null。
 */
export async function loadCapHitMetric(db: DbLike): Promise<CapHitMetric | null> {
  const row = await queryOne<{ day_used: number | null; daily_cap: number | null }>(
    db,
    `SELECT COALESCE(c.day_used, 0) AS day_used, o.daily_cap AS daily_cap
       FROM offers o
       LEFT JOIN offer_capacity_counters c ON c.offer_id = CAST(o.id AS TEXT)
      WHERE o.archived_at IS NULL
        AND o.conversion_cap_enabled = 1
        AND o.daily_cap IS NOT NULL
        AND o.daily_cap > 0
      ORDER BY (CAST(COALESCE(c.day_used, 0) AS REAL) / o.daily_cap) DESC
      LIMIT 1`,
  );
  if (!row || row.daily_cap == null || row.daily_cap <= 0) return null;
  const capUsed = Number(row.day_used ?? 0);
  const capLimit = Number(row.daily_cap);
  if (!Number.isFinite(capUsed) || !Number.isFinite(capLimit) || capLimit <= 0) return null;
  return { capUsed, capLimit };
}
