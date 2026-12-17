// alarm-metrics.ts —— #953/#954 + #1185 D4 F4：告警运行时所需的指标加载（AlarmRuntime.loadMetrics 的数据侧）。
// 指标：转化骤降（当前窗口 vs 前一窗口的 conversion 计数，D1）、ROI（D1 收入 + 注入的 AE 成本）、
// capHit（O(1) 读 offer_capacity_counters.day_used / offers.daily_cap）。窗口默认 24h。
// 作用域：account=全账户（历史行为）；campaign=conversions.campaign_id + AE index1；offer=conversions.offer_id + AE blob2。
// 所有作用域过滤均走参数绑定，不拼接用户输入。
import { queryOne, type DbLike } from "../infra/db";
import { queryReport, summaryClicksQuery } from "./report";
import { type ClickAeDataset } from "./ae-dataset";
import type { AlarmScope } from "./alarm-rules";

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

/** AE 成本过滤：campaign → index1；offer → blob2；两者皆无 → 全账户（排除名单拦截点击）。 */
export interface ClickCostFilter {
  campaignId?: string;
  offerId?: string;
}

const WINDOW_MS = 24 * 3_600_000;

/** 作用域 → conversions 过滤列白名单（account 无过滤）。 */
function scopeColumn(scope?: AlarmScope): "campaign_id" | "offer_id" | null {
  if (!scope) return null;
  if (scope.scopeType === "campaign") return "campaign_id";
  if (scope.scopeType === "offer") return "offer_id";
  return null;
}

function scopedWhere(scope?: AlarmScope, startIndex = 3): { clause: string; params: unknown[] } {
  const col = scopeColumn(scope);
  if (!col || !scope) return { clause: "", params: [] };
  return { clause: ` AND ${col} = ?${startIndex}`, params: [scope.scopeId] };
}

async function countConversions(db: DbLike, fromMs: number, toMs: number, scope?: AlarmScope): Promise<number> {
  const filter = scopedWhere(scope);
  const row = await queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM conversions WHERE created_at >= ?1 AND created_at < ?2${filter.clause}`,
    [new Date(fromMs).toISOString(), new Date(toMs).toISOString(), ...filter.params],
  );
  return Number(row?.n ?? 0);
}

/**
 * 加载「转化骤降」指标：current=近 windowMs 内转化数，previous=前一个 windowMs 内转化数。
 * 传入 scope 时仅统计该 campaign / offer 的转化；account 或未传 = 全账户。
 */
export async function loadConversionDropMetric(
  db: DbLike,
  nowMs = Date.now(),
  windowMs = WINDOW_MS,
  scope?: AlarmScope,
): Promise<ConversionDropMetric | null> {
  const currentFrom = nowMs - windowMs;
  const prevFrom = nowMs - 2 * windowMs;
  const current = await countConversions(db, currentFrom, nowMs, scope);
  const previous = await countConversions(db, prevFrom, currentFrom, scope);
  return { current, previous };
}

/**
 * 加载「ROI」指标：roi = (收入 - 成本) / 成本（近 windowMs 窗口）。
 * 收入取 conversions 中 status='approved' 的 SUM(revenue)（D1，按 scope 过滤）；
 * 成本由调用方从 AE（点击成本，按 scope 过滤）注入 —— 成本缺失/null → roi=null（不可判定）。
 */
export async function loadRoiMetric(
  db: DbLike,
  cost: number | null,
  nowMs = Date.now(),
  windowMs = WINDOW_MS,
  scope?: AlarmScope,
): Promise<RoiMetric> {
  const filter = scopedWhere(scope);
  const row = await queryOne<{ r: number }>(
    db,
    `SELECT COALESCE(SUM(revenue),0) AS r FROM conversions
      WHERE created_at >= ?1 AND created_at < ?2 AND status='approved'${filter.clause}`,
    [new Date(nowMs - windowMs).toISOString(), new Date(nowMs).toISOString(), ...filter.params],
  );
  const revenue = Number(row?.r ?? 0);
  if (cost == null) return { roi: null };
  const roi = (revenue - cost) / (cost > 0 ? cost : 1);
  return { roi: Number.isFinite(roi) ? roi : null };
}

/**
 * 加载近窗口点击成本（AE，复用 summaryClicksQuery 的 proven `SUM(double2)` 口径）。
 * filters.campaignId → index1 过滤；filters.offerId → blob2 过滤；无过滤 = 全账户。
 * AE 不可用/无数据 → null。
 */
export async function loadClickCost(
  ai: AnalyticsSQLBinding,
  dataset: ClickAeDataset,
  sinceISO: string,
  untilISO: string,
  filters?: ClickCostFilter,
): Promise<number | null> {
  const q = summaryClicksQuery(sinceISO, untilISO, filters?.campaignId, dataset, filters?.offerId);
  const rows = await queryReport<{ cost?: number | string }>(ai, q);
  if (!rows.length) return null;
  const cost = Number(rows[0]?.cost ?? 0);
  return Number.isFinite(cost) ? cost : null;
}

const CAP_SELECT = `SELECT COALESCE(c.day_used, 0) AS day_used, o.daily_cap AS daily_cap
       FROM offers o
       LEFT JOIN offer_capacity_counters c ON c.offer_id = CAST(o.id AS TEXT)
      WHERE o.archived_at IS NULL
        AND o.conversion_cap_enabled = 1
        AND o.daily_cap IS NOT NULL
        AND o.daily_cap > 0`;

function toCapHitMetric(row: { day_used: number | null; daily_cap: number | null } | null): CapHitMetric | null {
  if (!row || row.daily_cap == null || row.daily_cap <= 0) return null;
  const capUsed = Number(row.day_used ?? 0);
  const capLimit = Number(row.daily_cap);
  if (!Number.isFinite(capUsed) || !Number.isFinite(capLimit) || capLimit <= 0) return null;
  return { capUsed, capLimit };
}

/**
 * 加载「Offer 日容量」指标（O(1) 读 `offer_capacity_counters.day_used` 与 `offers.daily_cap`）。
 * - 传 offerId（offer 作用域）：读取该 Offer 的 day_used / daily_cap；归档/未启用 cap → null。
 * - 不传（legacy account 作用域）：取已开启日 cap 的 Offer 中使用率最高者；无数据 → null。
 * - campaign 作用域不支持 capHit（API 拒绝；运行时不会调用本函数）。
 */
export async function loadCapHitMetric(db: DbLike, offerId?: string): Promise<CapHitMetric | null> {
  if (offerId) {
    const row = await queryOne<{ day_used: number | null; daily_cap: number | null }>(
      db,
      `${CAP_SELECT}
        AND CAST(o.id AS TEXT) = ?1
      LIMIT 1`,
      [offerId],
    );
    return toCapHitMetric(row);
  }
  const row = await queryOne<{ day_used: number | null; daily_cap: number | null }>(
    db,
    `${CAP_SELECT}
      ORDER BY (CAST(COALESCE(c.day_used, 0) AS REAL) / o.daily_cap) DESC
      LIMIT 1`,
  );
  return toCapHitMetric(row);
}
