// offer-capacity-count-reconcile.ts —— #379 物化容量计数器的每日对账（漂移自愈安全网）。
// 写路径（src/lib/conversions.ts）在转化提交的同批次原子累加，但状态翻转/漏写/回溯修改等
// 仍然可能让物化计数器偏离 "conversions WHERE capacity_counted=1" 的真实口径。
// 本模块在每日调度槽重算每个有 counted 转化的 Offer 的计数器，全量替换该 Offer 一行：
//   - total_used = 该 Offer 名下 capacity_counted=1 总数（lifetime）。
//   - day_key     = 对账时刻该 Offer conversion_timezone 的民事日（与点击门一致）。
//   - day_used    = 该民事日内 capacity_counted=1 的转化数。
// 为约束资源：按 Offer 分页（LIMIT/OFFSET）；数值无漂移时跳过写入；孤儿计数器（无 counted 转化）清零。
import type { D1Database } from "@cloudflare/workers-types";
import { offerCapacityDay } from "./offer-capacity";

export interface CapacityCountReconcileOptions {
  nowMs?: number;
  pageSize?: number;
  maxPages?: number;
}

export interface CapacityCountReconcileResult {
  offers: number; // 见过的有 counted 转化的 Offer 数
  updated: number; // 实际改写（漂移被修正）的 Offer 数
  unchanged: number; // 无漂移、跳过写的 Offer 数
  reset: number; // 被清零的孤儿计数器 Offer 数
  pages: number;
}

/** 有 counted 转化的 Offer 的主键分页游标。 */
const COUNTED_OFFERS_PAGE_SQL = `SELECT offer_id
  FROM (SELECT offer_id FROM conversions WHERE capacity_counted = 1 GROUP BY offer_id)
  ORDER BY offer_id LIMIT ? OFFSET ?`;

async function reconcileOneOffer(
  db: D1Database,
  offerId: string,
  nowMs: number,
): Promise<"updated" | "unchanged" | "skipped"> {
  const offer = await db
    .prepare("SELECT conversion_timezone FROM offers WHERE id = ?")
    .bind(offerId)
    .first<{ conversion_timezone: string | null }>();
  // Orphan offer（offer 行已被删除/归档）：不伪造计数器，跳过。conversion_timezone 为 NULL 表示 UTC。
  if (!offer) return "skipped";
  const timezone = offer.conversion_timezone || "UTC";
  const window = offerCapacityDay(timezone, nowMs);
  // 聚合真实口径（created_at 半开区间与后台 USAGE_SQL 同口径）。
  const agg = await db
    .prepare(
      `SELECT COUNT(*) AS total_used,
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS day_used
       FROM conversions WHERE offer_id = ? AND capacity_counted = 1`,
    )
    .bind(window.since, window.until, offerId)
    .first<{ total_used: number; day_used: number }>();
  if (!agg) return "skipped";
  const totalUsed = Number(agg.total_used);
  const dayUsed = Number(agg.day_used);
  const existing = await db
    .prepare("SELECT total_used, day_key, day_used FROM offer_capacity_counters WHERE offer_id = ?")
    .bind(offerId)
    .first<{ total_used: number; day_key: string | null; day_used: number }>();
  // 无漂移：跳过写，保持幂等、少写配额。
  if (
    existing &&
    Number(existing.total_used) === totalUsed &&
    existing.day_key === window.localDate &&
    Number(existing.day_used) === dayUsed
  )
    return "unchanged";
  await db
    .prepare(
      `INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(offer_id) DO UPDATE SET
         total_used = excluded.total_used,
         day_key = excluded.day_key,
         day_used = excluded.day_used,
         updated_at = excluded.updated_at`,
    )
    .bind(offerId, totalUsed, window.localDate, dayUsed, new Date(nowMs).toISOString())
    .run();
  return "updated";
}

/**
 * 重算并校正物化容量计数器。按 Offer 分页处理；无漂移跳过写；孤儿计数器清零。
 * 在每日调度槽调用（见 src/cron.ts），失败由调用方记日志，不阻断其余 cron 任务。
 */
export async function reconcileCapacityCounters(
  db: D1Database,
  opts: CapacityCountReconcileOptions = {},
): Promise<CapacityCountReconcileResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const pageSize = opts.pageSize ?? 100;
  const maxPages = opts.maxPages ?? 2_000;
  const result: CapacityCountReconcileResult = { offers: 0, updated: 0, unchanged: 0, reset: 0, pages: 0 };
  const counted = new Set<string>();
  let offset = 0;
  while (result.pages < maxPages) {
    const page = await db.prepare(COUNTED_OFFERS_PAGE_SQL).bind(pageSize, offset).all<{ offer_id: string }>();
    const rows = page?.results ?? [];
    for (const row of rows) {
      const offerId = String(row.offer_id);
      if (!offerId) continue;
      counted.add(offerId);
      result.offers += 1;
      const outcome = await reconcileOneOffer(db, offerId, nowMs);
      if (outcome === "updated") result.updated += 1;
      else if (outcome === "unchanged") result.unchanged += 1;
    }
    result.pages += 1;
    offset += Math.max(rows.length, 1);
    if (rows.length < pageSize) break;
  }
  // 孤儿计数器清零：计数器中存在但当下没有任何 counted 转化的 Offer，避免旧的 day_used 造成过早耗尽。
  let counterOffset = 0;
  const orphanPageSize = 100;
  for (;;) {
    const page = await db
      .prepare("SELECT offer_id, total_used, day_used FROM offer_capacity_counters ORDER BY offer_id LIMIT ? OFFSET ?")
      .bind(orphanPageSize, counterOffset)
      .all<{ offer_id: string; total_used: number; day_used: number }>();
    const rows = page?.results ?? [];
    for (const row of rows) {
      const offerId = String(row.offer_id);
      if (counted.has(offerId)) continue;
      if (Number(row.total_used) !== 0 || Number(row.day_used) !== 0) {
        await db
          .prepare(
            "UPDATE offer_capacity_counters SET total_used = 0, day_key = NULL, day_used = 0, updated_at = ? WHERE offer_id = ?",
          )
          .bind(new Date(nowMs).toISOString(), offerId)
          .run();
        result.reset += 1;
      }
    }
    counterOffset += Math.max(rows.length, 1);
    if (rows.length < orphanPageSize) break;
  }
  return result;
}
