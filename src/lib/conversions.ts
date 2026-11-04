// conversions 真写器（M4）：postback 幂等落库——唯一写者。
// 幂等键 = conversion_id（网络侧唯一事务 id）：`INSERT ... ON CONFLICT(conversion_id) DO NOTHING`。
// 重复 postback 命中既有行 → changes=0 → 返回 inserted:false（T04 幂等口径）。
// M4.1：同一次回传顺带 upsert `conversion_attribution`（click_id 主键），
//       归因是派生读模型，失败不回滚主写；重复回传可重建。
// 表结构见 docs/db-plan.md §3.7 / §3.8 / migrations/0002_conversions.sql。
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { normalizeStatus } from "./conversion";

export interface ConversionRecord {
  conversionId: string;
  clickId: string;
  campaignId?: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  revenue?: number; // undefined → 存 0
  payout?: number;
  cost?: number; // 投流成本（F5；来源见 issue #8）
  currency?: string; // ISO-4217 三字母；undefined → 'USD'
  isUnique?: boolean; // 转化唯一标记（F5；由回传显式声明，默认 false）
  status?: string; // 原始 status，入库前归一
}

export interface WriteResult {
  inserted: boolean; // true=新行落库；false=幂等命中（重复 postback）
  changes: number;
  attribution: "updated" | "skipped" | "failed";
}

/** conversions 幂等插入语句（供 insertConversion / 后续 Queues consumer 复用）。 */
export function conversionInsertStatement(db: D1Database, rec: ConversionRecord): D1PreparedStatement {
  const { status, status_raw, conversion_type } = normalizeStatus(rec.status);
  const currency = (rec.currency ?? "USD").toUpperCase();
  // created_at 由表 DEFAULT 生成，不用客户端时间（避免多实例漂移）
  return db
    .prepare(
      `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversion_id) DO NOTHING`
    )
    .bind(
      rec.conversionId,
      rec.clickId,
      rec.campaignId ?? null,
      rec.offerId ?? null,
      rec.flowId ?? null,
      rec.landingId ?? null,
      rec.sourceId ?? null,
      status,
      status_raw,
      rec.revenue ?? 0,
      rec.payout ?? 0,
      rec.cost ?? 0,
      currency,
      rec.isUnique ? 1 : 0,
      conversion_type
    );
}

/** 归因 upsert 语句；campaign/offer 是表 NOT NULL 字段，缺失则跳过归因（不伪造）。 */
export function attributionUpsertStatement(db: D1Database, rec: ConversionRecord): D1PreparedStatement | null {
  if (!rec.campaignId || !rec.offerId) return null;
  // 归因是 click 级读模型：campaign/offer 以首写为准（与 conversions 的 DO NOTHING 对齐，
  // 避免重复回传把两表维度写成不一致）；可选维度用 COALESCE 补齐，不用空值抹掉已有值。
  return db
    .prepare(
      `INSERT INTO conversion_attribution
        (click_id, campaign_id, offer_id, flow_id, landing_id, source_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(click_id) DO UPDATE SET
         campaign_id = COALESCE(conversion_attribution.campaign_id, excluded.campaign_id),
         offer_id    = COALESCE(conversion_attribution.offer_id, excluded.offer_id),
         flow_id     = COALESCE(excluded.flow_id, conversion_attribution.flow_id),
         landing_id  = COALESCE(excluded.landing_id, conversion_attribution.landing_id),
         source_id   = COALESCE(excluded.source_id, conversion_attribution.source_id),
         updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
    )
    .bind(
      rec.clickId,
      rec.campaignId,
      rec.offerId,
      rec.flowId ?? null,
      rec.landingId ?? null,
      rec.sourceId ?? null
    );
}

/** 原子幂等写：一条 postback → 一行 conversions。重复 conversion_id 不覆盖（api-plan §5 Keitaro 覆盖语义不采纳）。
 *  @returns inserted=true 当且仅当本次真正插入新行（changes=1）。
 */
export async function insertConversion(db: D1Database, rec: ConversionRecord): Promise<WriteResult> {
  const res = await conversionInsertStatement(db, rec).run();
  const changes = Number(res?.meta?.changes ?? 0);
  return { inserted: changes === 1, changes, attribution: "skipped" };
}

/** M4.1 写侧闭环：先幂等写 conversions（唯一真源），再 upsert 归因读模型。
 *  归因失败只标记 failed，不把已成功的转化回滚/伪装成失败；下一次重复回传会重试。
 */
export async function writeConversion(db: D1Database, rec: ConversionRecord): Promise<WriteResult> {
  const result = await insertConversion(db, rec);
  const attribution = attributionUpsertStatement(db, rec);
  if (!attribution) return { ...result, attribution: "skipped" };

  try {
    await attribution.run();
    return { ...result, attribution: "updated" };
  } catch {
    return { ...result, attribution: "failed" };
  }
}
