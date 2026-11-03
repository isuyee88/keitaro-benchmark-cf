// conversions 真写器（M4）：postback 幂等落库——唯一写者。
// 幂等键 = conversion_id（网络侧唯一事务 id）：`INSERT ... ON CONFLICT(conversion_id) DO NOTHING`。
// 重复 postback 命中既有行 → changes=0 → 返回 inserted:false（T04 幂等口径）。
// 表结构见 docs/db-plan.md §3.7 / migrations/0002_conversions.sql。
import type { D1Database } from "@cloudflare/workers-types";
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
  status?: string; // 原始 status，入库前归一
}

export interface WriteResult {
  inserted: boolean; // true=新行落库；false=幂等命中（重复 postback）
  changes: number;
}

/** 原子幂等写：一条 postback → 一行 conversions。重复 conversion_id 不覆盖（api-plan §5 Keitaro 覆盖语义不采纳）。
 *  @returns inserted=true 当且仅当本次真正插入新行（changes=1）。
 */
export async function insertConversion(db: D1Database, rec: ConversionRecord): Promise<WriteResult> {
  const { status, status_raw } = normalizeStatus(rec.status);
  // created_at 由表 DEFAULT 生成，不用客户端时间（避免多实例漂移）
  const res = await db
    .prepare(
      `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      rec.payout ?? 0
    )
    .run();
  const changes = Number(res?.meta?.changes ?? 0);
  return { inserted: changes === 1, changes };
}