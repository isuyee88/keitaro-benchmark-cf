// offer-capacity-count-reconcile.ts —— #379 物化容量计数器的每日对账（漂移自愈安全网）。
// 写路径（src/lib/conversions.ts）在转化提交的同批次原子累加，但状态翻转/漏写/回溯修改等
// 仍然可能让物化计数器偏离 "conversions WHERE capacity_counted=1" 的真实口径。
// 本模块在每日调度槽重算每个有 counted 转化的 Offer 的计数器，全量替换该 Offer 一行：
//   - total_used = 该 Offer 名下 capacity_counted=1 总数（lifetime）。
//   - day_key     = 对账时刻该 Offer conversion_timezone 的民事日（与点击门一致）。
//   - day_used    = 该民事日内 capacity_counted=1 的转化数。
// 为约束资源：按 Offer 分页（LIMIT/OFFSET）；数值无漂移时跳过写入；孤儿计数器（无 counted 转化）清零。
import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import { offerCapacityDay } from "./offer-capacity";

export interface CapacityCountReconcileOptions {
  nowMs?: number;
  pageSize?: number;
  maxPages?: number;
  orphanMaxPages?: number;
  deadlineMs?: number;
  signal?: AbortSignal;
}

export interface CapacityCountReconcileResult {
  offers: number; // 见过的有 counted 转化的 Offer 数
  updated: number; // 实际改写（漂移被修正）的 Offer 数
  unchanged: number; // 无漂移、跳过写的 Offer 数
  reset: number; // 被清零的孤儿计数器 Offer 数
  pages: number;
  truncated?: boolean; // 触发 maxPages / deadlineMs / signal 时为 true，游标留在 app_meta 供下轮续扫
}

const COUNTED_CURSOR_KEY = "capacity_reconcile:counted_cursor";
const ORPHAN_CURSOR_KEY = "capacity_reconcile:orphan_cursor";
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_DEADLINE_MS = 15_000;

/** #632 原子重算：聚合与写回同一条语句（写回时刻重算，杜绝"旧聚合覆盖并发已提交回传"）。
 *  双守卫（都在 D1 写入边界求值）：
 *   ① 时区快照未变（conversion_timezone 与对账读取时一致）——时区编辑后的旧窗口不得覆盖新事实；
 *   ② 日桶不回退（day_key IS NULL OR 对账日 >= 已提交桶日）——对账跨日执行时保留新日已写入的桶。
 *  注意：INSERT … SELECT 的 UPSERT 写法要求 SELECT 带 WHERE 子句以消歧（SQLite 语义）。 */
const RECONCILE_UPSERT_SQL = `INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
  SELECT ?, COUNT(*), ?, COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0), ?
  FROM conversions WHERE offer_id = ? AND capacity_counted = 1
  ON CONFLICT(offer_id) DO UPDATE SET
    total_used = excluded.total_used,
    day_key = excluded.day_key,
    day_used = excluded.day_used,
    updated_at = excluded.updated_at
  WHERE (SELECT conversion_timezone FROM offers WHERE id = ?) IS ?
    AND (offer_capacity_counters.day_key IS NULL OR ? >= offer_capacity_counters.day_key)`;

/** 有 counted 转化的 Offer 的 keyset 游标分页（持久化在 app_meta）。 */
const COUNTED_OFFERS_PAGE_SQL = `SELECT offer_id
  FROM (SELECT offer_id FROM conversions WHERE capacity_counted = 1 AND offer_id > ? GROUP BY offer_id)
  ORDER BY offer_id LIMIT ?`;

async function readCursor(db: D1Database, key: string): Promise<string> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_meta WHERE key = ?", [key]);
    return typeof row?.value === "string" ? row.value : "";
  } catch {
    return "";
  }
}

async function writeCursor(db: D1Database, key: string, value: string): Promise<void> {
  try {
    await executeSql(
      db,
      `INSERT INTO app_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  } catch {
    /* 游标写失败不阻断本轮对账结果 */
  }
}

async function reconcileOneOffer(
  db: D1Database,
  offerId: string,
  nowMs: number,
): Promise<"updated" | "unchanged" | "skipped"> {
  const offer = await queryOne<{ conversion_timezone: string | null }>(
    db,
    "SELECT conversion_timezone FROM offers WHERE id = ?",
    [offerId],
  );
  // Orphan offer（offer 行已被删除/归档）：不伪造计数器，跳过。conversion_timezone 为 NULL 表示 UTC。
  if (!offer) return "skipped";
  const timezone = offer.conversion_timezone || "UTC";
  const window = offerCapacityDay(timezone, nowMs);
  // 聚合真实口径（created_at 半开区间与后台 USAGE_SQL 同口径）。
  const agg = await queryOne<{ total_used: number; day_used: number }>(
    db,
    `SELECT COUNT(*) AS total_used,
      COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS day_used
     FROM conversions WHERE offer_id = ? AND capacity_counted = 1`,
    [window.since, window.until, offerId],
  );
  if (!agg) return "skipped";
  const totalUsed = Number(agg.total_used);
  const dayUsed = Number(agg.day_used);
  const existing = await queryOne<{ total_used: number; day_key: string | null; day_used: number }>(
    db,
    "SELECT total_used, day_key, day_used FROM offer_capacity_counters WHERE offer_id = ?",
    [offerId],
  );
  // 无漂移：跳过写，保持幂等、少写配额。
  if (
    existing &&
    Number(existing.total_used) === totalUsed &&
    existing.day_key === window.localDate &&
    Number(existing.day_used) === dayUsed
  )
    return "unchanged";
  // #632：漂移修正走单条原子重算（聚合在写回语句内重新执行），并发已提交的回传不会被旧值覆盖。
  // 时区/日桶守卫不满足时 UPDATE 为 0：明确跳过（保留更新的事实，交给下一轮完整对账收敛）。
  const applied = await executeSql(db, RECONCILE_UPSERT_SQL, [
    offerId,
    window.localDate,
    window.since,
    window.until,
    new Date(nowMs).toISOString(),
    offerId,
    offerId,
    offer.conversion_timezone ?? null,
    window.localDate,
  ]);
  if (applied.changes === 0) return "skipped";
  return "updated";
}

/** 分页扫描 counted 转化并逐 Offer 对账（带 app_meta 游标 + deadlineMs + maxPages 有界保护）。 */
async function scanCountedOffers(
  db: D1Database,
  nowMs: number,
  pageSize: number,
  maxPages: number,
  deadlineAt: number,
  signal: AbortSignal | undefined,
  result: CapacityCountReconcileResult,
  counted: Set<string>,
): Promise<boolean> {
  let cursor = await readCursor(db, COUNTED_CURSOR_KEY);
  let completed = false;
  while (result.pages < maxPages && Date.now() < deadlineAt && !signal?.aborted) {
    const rows = await queryAll<{ offer_id: string }>(db, COUNTED_OFFERS_PAGE_SQL, [cursor, pageSize]);
    for (const row of rows) {
      if (Date.now() >= deadlineAt || signal?.aborted) {
        await writeCursor(db, COUNTED_CURSOR_KEY, cursor);
        return false;
      }
      const offerId = String(row.offer_id);
      if (!offerId) continue;
      counted.add(offerId);
      result.offers += 1;
      const outcome = await reconcileOneOffer(db, offerId, nowMs);
      if (outcome === "updated") result.updated += 1;
      else if (outcome === "unchanged") result.unchanged += 1;
      cursor = offerId;
    }
    result.pages += 1;
    if (rows.length < pageSize) {
      completed = true;
      break;
    }
  }
  await writeCursor(db, COUNTED_CURSOR_KEY, completed ? "" : cursor);
  return completed;
}

/** 孤儿计数器清零：不再有 counted 转化的 Offer 逐行 NOT EXISTS 原子复核置零（带 app_meta 游标 + 有界页数/时间预算）。 */
async function clearOrphanCounters(
  db: D1Database,
  nowMs: number,
  orphanMaxPages: number,
  deadlineAt: number,
  signal: AbortSignal | undefined,
  counted: Set<string>,
  result: CapacityCountReconcileResult,
): Promise<boolean> {
  let cursor = await readCursor(db, ORPHAN_CURSOR_KEY);
  const orphanPageSize = 100;
  let orphanPages = 0;
  let completed = false;
  while (orphanPages < orphanMaxPages && Date.now() < deadlineAt && !signal?.aborted) {
    const rows = await queryAll<{ offer_id: string; total_used: number; day_used: number }>(
      db,
      "SELECT offer_id, total_used, day_used FROM offer_capacity_counters WHERE offer_id > ? ORDER BY offer_id LIMIT ?",
      [cursor, orphanPageSize],
    );
    for (const row of rows) {
      if (Date.now() >= deadlineAt || signal?.aborted) {
        await writeCursor(db, ORPHAN_CURSOR_KEY, cursor);
        return false;
      }
      const offerId = String(row.offer_id);
      if (!counted.has(offerId) && (Number(row.total_used) !== 0 || Number(row.day_used) !== 0)) {
        // #632 分页/预算安全：逐行 NOT EXISTS 原子复核；本轮未扫描到的页或扫描快照后新增的
        // counted 转化不会被误清零；reset 仅在确实归零时计数。
        const reset = await executeSql(
          db,
          `UPDATE offer_capacity_counters
             SET total_used = 0, day_key = NULL, day_used = 0, updated_at = ?
             WHERE offer_id = ?
               AND NOT EXISTS (SELECT 1 FROM conversions WHERE offer_id = ? AND capacity_counted = 1)`,
          [new Date(nowMs).toISOString(), offerId, offerId],
        );
        if (reset.changes > 0) result.reset += 1;
      }
      cursor = offerId;
    }
    orphanPages += 1;
    if (rows.length < orphanPageSize) {
      completed = true;
      break;
    }
  }
  await writeCursor(db, ORPHAN_CURSOR_KEY, completed ? "" : cursor);
  return completed;
}

/**
 * 重算并校正物化容量计数器。按 Offer 有界游标分页处理；无漂移跳过写；孤儿计数器清零。
 * 在每日调度槽调用（见 src/cron.ts），失败由调用方记日志，不阻断其余 cron 任务。
 */
export async function reconcileCapacityCounters(
  db: D1Database,
  opts: CapacityCountReconcileOptions = {},
): Promise<CapacityCountReconcileResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const pageSize = opts.pageSize ?? 100;
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
  const orphanMaxPages = opts.orphanMaxPages ?? DEFAULT_MAX_PAGES;
  const deadlineMs = opts.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const deadlineAt = Date.now() + Math.max(1, deadlineMs);
  const result: CapacityCountReconcileResult = { offers: 0, updated: 0, unchanged: 0, reset: 0, pages: 0 };
  const counted = new Set<string>();
  const countedDone = await scanCountedOffers(db, nowMs, pageSize, maxPages, deadlineAt, opts.signal, result, counted);
  const orphanDone = await clearOrphanCounters(db, nowMs, orphanMaxPages, deadlineAt, opts.signal, counted, result);
  if (!countedDone || !orphanDone) result.truncated = true;
  return result;
}
