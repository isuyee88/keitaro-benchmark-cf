// attribution.ts —— M3.4 归因读模型（无写）。
// 目标：凭 clickId 回查该次点击的 offer/landing/flow/source 归属。
// 两路：
//   1) AE 单条回查：`WHERE blob1 = $clickId`（b1=clickId 关联键），按 ts 升序取最早一次。
//   2) D1 转化映射读封装：读取 conversion_attribution；兼容缺表环境，返回 null。
// 归因规则（docs/m3-plan.md §5）：click↔conversion 以 clickId 为关联键；clickId 是点击唯一真源。
// 两个查询 mapRows 归一化自 binding 返回的扁平行。
import { CLICK_AE_DATASETS, clickAeTable, type ClickAeDataset } from "./ae-dataset";

export interface AttributionRow {
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  isUnique: number;
  ts: string | null;
}

export interface AttributionQuery {
  sql: string;
  params: Record<string, string>;
}

// 1) AE 回查单条：b1=clickId，取最早一条（该点击的首次记录）。
// Analytics SQL 方言：自动带账户 scope（无 accountTag），必须给时间下界。
export function clickMatchQuery(
  clickId: string,
  sinceISO: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): AttributionQuery {
  const sql = `
SELECT
  blob1                       AS clickId,
  index1                      AS campaignId,
  blob2                       AS offerId,
  blob3                       AS flowId,
  blob4                       AS landingId,
  blob5                       AS sourceId,
  double1                     AS isUnique,
  blob12                      AS ts
FROM ${clickAeTable(dataset)}
WHERE blob1 = $clickId
  AND timestamp >= $since
ORDER BY timestamp ASC
LIMIT 1`;
  return { sql, params: { clickId, since: sinceISO } };
}

export async function queryClickMatch<T = AttributionRow>(ai: AnalyticsSQLBinding, q: AttributionQuery): Promise<T[]> {
  const r = await ai.query<T & Record<string, unknown>>({ query: q.sql, params: q.params });
  return r?.data ?? [];
}

export function mapClickRows(rows: unknown[]): AttributionRow[] {
  return rows.map((r: any) => ({
    clickId: r.clickId,
    campaignId: r.campaignId,
    offerId: r.offerId,
    flowId: r.flowId || null,
    landingId: r.landingId || null,
    sourceId: r.sourceId || null, // 空串/缺省 → null（口径统一，报表同）
    isUnique: +r.isUnique || 0,
    ts: r.ts ?? null,
  }));
}

// 2) D1 转化映射读封装：只读；缺表时返回 null，由写入链路维护归因映射。
// 读成功须带外层校验：table 存在则按 conversion_id 归一当前已入库的归因（含 clickId→campaign/offer）。
export async function readConversionAttribution(db: D1Database, clickId: string): Promise<AttributionRow[] | null> {
  // 探测 sqlite_master；缺表环境返回 null。
  try {
    const probe = await db
      .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='conversion_attribution'")
      .first<{ c: number }>();
    if (Number(probe?.c) !== 1) return null;
  } catch {
    return null; // D1 查询异常按「归因不可用」处理，不抛断链路
  }
  // 表已存在（M4）：按 clickId 读实时归因（无写）。
  const rows = await db
    .prepare(
      `SELECT click_id AS clickId, campaign_id AS campaignId, offer_id AS offerId,
              flow_id AS flowId, landing_id AS landingId, source_id AS sourceId
       FROM conversion_attribution WHERE click_id = ? LIMIT 1`,
    )
    .bind(clickId)
    .all<AttributionRow>();
  return (rows.results ?? []).map((r) => ({ ...r, isUnique: 0, ts: null }));
}
