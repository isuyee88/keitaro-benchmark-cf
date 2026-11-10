// conversion-log.ts —— M4.1 转化明细读模型。
// 数据源：D1 conversions（唯一真源，postback 幂等写入）。
// 排序/游标：created_at DESC, id DESC；id 是自增主键，同毫秒并列也不重不漏。
// 归因标记：LEFT JOIN conversion_attribution，attributed=1 表示该点击已有归因映射。
// 只读、参数化，不拼接用户输入。

import type { ConversionType } from "./conversion";
import type { FilterRule } from "../../shared/table-filters";
import { conversionFilterSql } from "./table-filters";
import type { ConversionContextState, ContextValue, ContextProjectionOmission } from "../../shared/click-context";

export type ConversionStatus = "approved" | "rejected";
export type { ConversionType };
export type ConversionStatusFilter = ConversionStatus | ConversionType;

export interface ConversionLogFilters {
  contextSnapshotISO?: string;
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
  contextState: ConversionContextState;
  contextCapturedAt: string | null;
  requestContext: Record<string, ContextValue>;
  context: Record<string, ContextValue>;
  clickDimensions: Record<string, ContextValue>;
  subIds: string[];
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
  CASE WHEN a.click_id IS NULL THEN 0 ELSE 1 END AS attributed,
  CASE WHEN x.click_id IS NOT NULL THEN 'captured' WHEN j.state='captured' THEN 'pending' ELSE COALESCE(j.state,'legacy_unknown') END AS contextState,
  x.captured_at AS contextCapturedAt,
  x.network_json AS requestContextJson,
  x.client_json AS contextJson,
  x.dimensions_json AS clickDimensionsJson,
  x.sub_ids_json AS subIdsJson
FROM conversions c
LEFT JOIN conversion_attribution a ON a.click_id = c.click_id
LEFT JOIN conversion_click_context x ON x.click_id=c.click_id AND x.campaign_id=c.campaign_id${f.contextSnapshotISO ? " AND x.resolved_at <= ?" : ""}
LEFT JOIN ${f.contextSnapshotISO ? "(SELECT campaign_id,click_id,CASE WHEN state_updated_at > ? THEN 'pending' ELSE state END AS state FROM conversion_context_jobs WHERE created_at <= ?)" : "conversion_context_jobs"} j ON j.click_id=c.click_id AND j.campaign_id=c.campaign_id
WHERE ${where.join("\n  AND ")}
ORDER BY c.created_at DESC, c.id DESC
LIMIT ?`;
  params.push(f.limit + 1); // 多取 1 行判断 hasMore
  if (f.contextSnapshotISO) params.unshift(f.contextSnapshotISO, f.contextSnapshotISO, f.contextSnapshotISO);
  return { sql, params };
}

export function mapConversionRows(rows: Array<Record<string, unknown>>): ConversionLogRow[] {
  return rows.map((r) => ({
    contextState: ["captured", "pending", "not_linked", "expired", "unavailable"].includes(String(r.contextState))
      ? (r.contextState as ConversionContextState)
      : "legacy_unknown",
    contextCapturedAt: r.contextCapturedAt == null ? null : String(r.contextCapturedAt),
    requestContext: contextObject(r.requestContextJson),
    context: contextObject(r.contextJson),
    clickDimensions: contextObject(r.clickDimensionsJson),
    subIds: contextSubIds(r.subIdsJson),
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

function contextObject(value: unknown): Record<string, ContextValue> {
  try {
    const parsed = JSON.parse(String(value));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, ContextValue] =>
          entry[0] !== "__proto__" &&
          (typeof entry[1] === "string" ||
            typeof entry[1] === "boolean" ||
            (typeof entry[1] === "number" && Number.isFinite(entry[1])) ||
            (entry[0] === "projectionOmissions" &&
              Array.isArray(entry[1]) &&
              entry[1].every(
                (item: ContextProjectionOmission) =>
                  item &&
                  typeof item.field === "string" &&
                  ["oversize", "serialization", "not_projected"].includes(item.reason),
              ))),
      ),
    );
  } catch {
    return {};
  }
}
function contextSubIds(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) && parsed.length === 10 && parsed.every((v) => typeof v === "string") ? parsed : [];
  } catch {
    return [];
  }
}
