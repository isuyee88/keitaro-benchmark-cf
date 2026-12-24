/**
 * zone-conv-rollup.ts —— #986 zone×conv 归因物化读写（优化引擎 #987 的数据底座）。
 *
 * 按 (hour_utc, campaign_id, zone_id) 幂等 UPSERT 小时级 clicks / conversions / spend / revenue，
 * 并提供窗口聚合查询直接输出 OptimizerInputRow[]，让优化引擎可零 AE 扫描直接生成止损/扩量提案。
 */
import { prepareStmt, queryAll, type DbLike } from "../infra/db";
import { executeChunkedD1Batch, SQLITE_NOW_UTC } from "./hourly-snapshot-pipeline";
import type { OptimizerInputRow } from "./optimizer-engine";

export interface ZoneConvHourlyRow {
  hourUtc: string;
  campaignId: string;
  sourceId?: string;
  zoneId: string;
  clicks: number;
  conversions: number;
  spend: number;
  revenue: number;
}

const UPSERT_SQL = `INSERT INTO zone_conv_hourly (hour_utc, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${SQLITE_NOW_UTC})
ON CONFLICT(hour_utc, campaign_id, zone_id) DO UPDATE SET
  source_id = excluded.source_id,
  clicks = excluded.clicks,
  conversions = excluded.conversions,
  spend = excluded.spend,
  revenue = excluded.revenue,
  updated_at = excluded.updated_at`;

/** 幂等批量写入小时级 zone×conv 物化行（每批 ≤100 条对齐 D1 batch 限制，复用共享分片核心 #1746 C1-3）。 */
export async function upsertZoneConvHourly(db: DbLike, rows: readonly ZoneConvHourlyRow[]): Promise<number> {
  const result = await executeChunkedD1Batch(
    db,
    rows,
    (r) =>
      prepareStmt(db, UPSERT_SQL, [
        r.hourUtc,
        r.campaignId,
        r.sourceId ?? "",
        r.zoneId,
        Math.max(0, Math.round(r.clicks)),
        Math.max(0, Math.round(r.conversions)),
        Number.isFinite(r.spend) ? r.spend : 0,
        Number.isFinite(r.revenue) ? r.revenue : 0,
      ]),
    { chunkSize: 100 },
  );
  if (!result.ok) throw new Error(`zone_conv_hourly upsert failed: ${result.code}`);
  return result.written;
}

/** 按时间窗聚合 zone×conv 物化数据，直接产出优化引擎输入行（按 spend 降序）。 */
export async function readZoneOptimizerInputs(
  db: DbLike,
  opts: { sinceHourUtc: string; campaignId?: string; limit?: number; defaultPayout?: number },
): Promise<OptimizerInputRow[]> {
  const limit = Math.min(Math.max(1, opts.limit ?? 200), 500);
  const rows = opts.campaignId
    ? await queryAll<Record<string, unknown>>(
        db,
        `SELECT campaign_id, zone_id, SUM(clicks) AS clicks, SUM(conversions) AS conversions,
                SUM(spend) AS spend, SUM(revenue) AS revenue
           FROM zone_conv_hourly
          WHERE hour_utc >= ? AND campaign_id = ?
          GROUP BY campaign_id, zone_id
          ORDER BY spend DESC
          LIMIT ?`,
        [opts.sinceHourUtc, opts.campaignId, limit],
      )
    : await queryAll<Record<string, unknown>>(
        db,
        `SELECT campaign_id, zone_id, SUM(clicks) AS clicks, SUM(conversions) AS conversions,
                SUM(spend) AS spend, SUM(revenue) AS revenue
           FROM zone_conv_hourly
          WHERE hour_utc >= ?
          GROUP BY campaign_id, zone_id
          ORDER BY spend DESC
          LIMIT ?`,
        [opts.sinceHourUtc, limit],
      );
  return rows.map((r) => ({
    campaignId: String(r.campaign_id),
    targetType: "zone",
    targetId: String(r.zone_id),
    clicks: Number(r.clicks) || 0,
    conversions: Number(r.conversions) || 0,
    spend: Number(r.spend) || 0,
    revenue: Number(r.revenue) || 0,
    ...(opts.defaultPayout !== undefined ? { payout: opts.defaultPayout } : {}),
  }));
}
