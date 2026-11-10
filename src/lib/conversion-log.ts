// conversion-log.ts —— M4.1 转化明细读模型。
// 数据源：D1 conversions（唯一真源，postback 幂等写入）。
// 排序/游标：created_at DESC, id DESC；id 是自增主键，同毫秒并列也不重不漏。
// 归因标记：LEFT JOIN conversion_attribution，attributed=1 表示该点击已有归因映射。
// 只读、参数化，不拼接用户输入。

import type { ConversionType } from "./conversion";
import type { FilterRule } from "../../shared/table-filters";
import { conversionFilterSql } from "./table-filters";

export type ConversionStatus = "approved" | "rejected";
export type { ConversionType };
export type ConversionStatusFilter = ConversionStatus | ConversionType;

export interface ConversionLogFilters {
  sinceISO: string;
  untilISO?: string; // #53 可选窗口上界（左闭右开）
  beforeISO?: string;
  beforeId?: number;
  campaignId?: string;
  offerId?: string;
  status?: ConversionStatusFilter;
  conversionId?: string;
  filters?: readonly FilterRule[];
  limit: number;
}

export interface ConversionLogQuery {
  sql: string;
  params: Array<string | number>;
}

export interface ConversionLogRow {
  id: number;
  conversionId: string;
  clickId: string;
  campaignId: string | null;
  offerId: string | null;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  status: string;
  conversionType: string;
  statusRaw: string;
  revenue: number;
  payout: number;
  cost: number;
  currency: string;
  isUnique: boolean;
  createdAt: string;
  attributed: boolean;
}

export function conversionLogQuery(f: ConversionLogFilters): ConversionLogQuery {
  const where = ["c.created_at >= ?"];
  const params: Array<string | number> = [f.sinceISO];

  if (f.campaignId) {
    where.push("c.campaign_id = ?");
    params.push(f.campaignId);
  }
  if (f.offerId) {
    where.push("c.offer_id = ?");
    params.push(f.offerId);
  }
  if (f.status) {
    // 桶值查 status；具体类型查 conversion_type（两者都参数化，不拼接输入）。
    if (f.status === "approved" || f.status === "rejected") {
      where.push("c.status = ?");
    } else {
      where.push("c.conversion_type = ?");
    }
    params.push(f.status);
  }
  if (f.conversionId) {
    where.push("c.conversion_id = ?");
    params.push(f.conversionId);
  }
  if (f.untilISO) {
    // #53：until 插在 conversionId 后、before 游标前（params 序列敏感，勿动）。
    where.push("c.created_at < ?");
    params.push(f.untilISO);
  }
  if (f.beforeISO) {
    if (f.beforeId != null) {
      // 复合游标：先比较时间，再以 id 兜底同毫秒并列。
      where.push("(c.created_at < ? OR (c.created_at = ? AND c.id < ?))");
      params.push(f.beforeISO, f.beforeISO, f.beforeId);
    } else {
      where.push("c.created_at < ?");
      params.push(f.beforeISO);
    }
  }

  const compiled = conversionFilterSql(f.filters ?? []);
  where.push(...compiled.where);
  params.push(...compiled.params);
  const sql = `
SELECT
  c.id            AS id,
  c.conversion_id AS conversionId,
  c.click_id      AS clickId,
  c.campaign_id   AS campaignId,
  c.offer_id      AS offerId,
  c.flow_id       AS flowId,
  c.landing_id    AS landingId,
  c.source_id     AS sourceId,
  c.status        AS status,
  c.conversion_type AS conversionType,
  c.status_raw    AS statusRaw,
  c.revenue       AS revenue,
  c.payout        AS payout,
  c.cost          AS cost,
  c.currency      AS currency,
  c.is_unique     AS isUnique,
  c.created_at    AS createdAt,
  CASE WHEN a.click_id IS NULL THEN 0 ELSE 1 END AS attributed
FROM conversions c
LEFT JOIN conversion_attribution a ON a.click_id = c.click_id
WHERE ${where.join("\n  AND ")}
ORDER BY c.created_at DESC, c.id DESC
LIMIT ?`;
  params.push(f.limit + 1); // 多取 1 行判断 hasMore
  return { sql, params };
}

export function mapConversionRows(rows: Array<Record<string, unknown>>): ConversionLogRow[] {
  return rows.map((r) => ({
    id: Number(r.id),
    conversionId: String(r.conversionId ?? ""),
    clickId: String(r.clickId ?? ""),
    campaignId: r.campaignId == null ? null : String(r.campaignId),
    offerId: r.offerId == null ? null : String(r.offerId),
    flowId: r.flowId == null ? null : String(r.flowId),
    landingId: r.landingId == null ? null : String(r.landingId),
    sourceId: r.sourceId == null ? null : String(r.sourceId),
    status: String(r.status ?? ""),
    conversionType: String(r.conversionType ?? r.status ?? ""),
    statusRaw: String(r.statusRaw ?? ""),
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
    cost: Number(r.cost) || 0,
    currency: String(r.currency ?? "USD"),
    isUnique: Number(r.isUnique) === 1,
    createdAt: String(r.createdAt ?? ""),
    attributed: Number(r.attributed) === 1,
  }));
}
