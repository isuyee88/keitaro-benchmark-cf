// conversion-log.ts —— M4.1 转化明细读模型。
// 数据源：D1 conversions（唯一真源，postback 幂等写入）。
// 排序/游标：created_at DESC, id DESC；id 是自增主键，同毫秒并列也不重不漏。
// 归因标记：LEFT JOIN conversion_attribution，attributed=1 表示该点击已有归因映射。
// 只读、参数化，不拼接用户输入。

import type { ConversionType } from "./conversion";
import type { FilterRule } from "../../shared/table-filters";
import { conversionFilterSql } from "./table-filters";
import type { ConversionContextState, ContextValue, ContextProjectionOmission } from "../../shared/click-context";
import { buildConversionContextView, type ConversionContextAvailability } from "./conversion-context-view";
import type { EntityRowLabels } from "./entity-labels";

export type ConversionStatus = "approved" | "rejected";
export type { ConversionType };
export type ConversionStatusFilter = ConversionStatus | ConversionType;

export interface ConversionLogFilters {
  idSearch?: string;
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
  /**
   * #141-B 服务端排序（白名单键）。给出即进入 OFFSET 分页模式（调用方路由须剔除
   * before/before_id——复合游标只对默认 created_at 排序有效）。
   */
  sortCol?: ConversionSortKey;
  sortDir?: "asc" | "desc";
  /** #141-B：OFFSET 分页偏移（已校验非负整数，路由负责）。绑定参数，不做字面量内插。 */
  offset?: number;
  /**
   * #1198 D12 F4（读侧过期过滤）：conversion_click_context 的读侧截止（epoch ms）。
   * 缺省取查询时刻 Date.now()：已过保留期（expires_at <= now）的上下文不再返回给报表，
   * 使过期数据不再被当作有效数据消费。仅在 live（非 contextSnapshotISO）模式生效——
   * 历史快照是过去时刻的重建，其过期判定由当时的 resolved_at 决定，不叠加 now。
   */
  expiresAfterMs?: number;
}

export interface ConversionLogQuery {
  sql: string;
  params: Array<string | number>;
}

// #141-B 排序白名单：API sort key → D1 列。拼 ORDER BY 前必须经此映射（未知列由路由 400），
// 禁止把用户输入带进 ORDER BY；contextState/subIds 等派生表达式列不进白名单（诊断列，非事实排序口径）。
const ATTRIBUTED_SQL = "CASE WHEN a.click_id IS NULL THEN 0 ELSE 1 END";
export const CONVERSION_SORT_COLUMNS = {
  conversionId: "c.conversion_id",
  clickId: "c.click_id",
  campaignId: "c.campaign_id",
  offerId: "c.offer_id",
  flowId: "c.flow_id",
  landingId: "c.landing_id",
  sourceId: "c.source_id",
  status: "c.status",
  conversionType: "c.conversion_type",
  statusRaw: "c.status_raw",
  revenue: "c.revenue",
  payout: "c.payout",
  cost: "c.cost",
  currency: "c.currency",
  isUnique: "c.is_unique",
  createdAt: "c.created_at",
  attributed: ATTRIBUTED_SQL,
} as const;
export type ConversionSortKey = keyof typeof CONVERSION_SORT_COLUMNS;

export interface ConversionLogRow {
  /** Current entity names, attached by the route after mapping the D1 page. */
  labels?: EntityRowLabels;
  contextState: ConversionContextState;
  /** #281 三态（有数据/未采集/不可用）：API 与 UI 一致的服务端语义。 */
  contextAvailability: ConversionContextAvailability;
  /** #281 缺失原因：privacy_disabled=采集通道被隐私开关关闭；其余为 null。 */
  contextStateReason: string | null;
  contextCapturedAt: string | null;
  clickDatetime: string | null;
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

/** 基础等值/搜索谓词：idSearch、campaign/offer、status（桶值 vs 具体类型）、conversionId、until。 */
function basicConversionLogPredicates(f: ConversionLogFilters, where: string[], params: Array<string | number>): void {
  if (f.idSearch) {
    where.push("instr(lower(c.conversion_id), lower(?)) > 0");
    params.push(f.idSearch);
  }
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
    where.push(f.status === "approved" || f.status === "rejected" ? "c.status = ?" : "c.conversion_type = ?");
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
}

/** 游标谓词：before 时间、或 (time, id) 复合兜底同毫秒并列。 */
function cursorConversionLogPredicates(f: ConversionLogFilters, where: string[], params: Array<string | number>): void {
  if (!f.beforeISO) return;
  if (f.beforeId != null) {
    where.push("(c.created_at < ? OR (c.created_at = ? AND c.id < ?))");
    params.push(f.beforeISO, f.beforeISO, f.beforeId);
  } else {
    where.push("c.created_at < ?");
    params.push(f.beforeISO);
  }
}

/** #141-B 排序子句：白名单列 + 同向 (created_at, id) 兜底构成全序；默认 created_at DESC, id DESC。 */
function conversionLogOrderBy(f: ConversionLogFilters): string {
  if (!f.sortCol) return "ORDER BY c.created_at DESC, c.id DESC";
  const dir = f.sortDir === "desc" ? "DESC" : "ASC";
  return `ORDER BY ${CONVERSION_SORT_COLUMNS[f.sortCol]} ${dir}, c.created_at ${dir}, c.id ${dir}`;
}

export function conversionLogQuery(f: ConversionLogFilters): ConversionLogQuery {
  const where = ["c.created_at >= ?"];
  const params: Array<string | number> = [f.sinceISO];
  // #1198 D12 F4：live 模式下默认按查询时刻过滤已过保留期的上下文快照。
  const expiresAfterMs = f.contextSnapshotISO ? null : (f.expiresAfterMs ?? Date.now());
  basicConversionLogPredicates(f, where, params);
  cursorConversionLogPredicates(f, where, params);

  const compiled = conversionFilterSql(f.filters ?? []);
  where.push(...compiled.where);
  params.push(...compiled.params);
  const orderBy = conversionLogOrderBy(f);
  const offsetSql = f.sortCol && f.offset ? "\nOFFSET ?" : "";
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
  c.click_datetime AS clickDatetime,
  c.country       AS country,
  c.device        AS device,
  c.os            AS os,
  c.browser       AS browser,
  c.sub_id_1      AS subId1,
  c.sub_id_2      AS subId2,
  c.sub_id_3      AS subId3,
  c.sub_id_4      AS subId4,
  c.sub_id_5      AS subId5,
  c.mobile_operator AS mobileOperator,
  c.site          AS site,
  ${ATTRIBUTED_SQL} AS attributed,
  CASE WHEN x.click_id IS NOT NULL THEN 'captured' WHEN j.state='captured' THEN 'pending' ELSE COALESCE(j.state,'legacy_unknown') END AS contextState,
  x.captured_at AS contextCapturedAt,
  x.network_json AS requestContextJson,
  x.client_json AS contextJson,
  x.dimensions_json AS clickDimensionsJson,
  x.sub_ids_json AS subIdsJson
FROM conversions c
LEFT JOIN conversion_attribution a ON a.click_id = c.click_id
LEFT JOIN conversion_click_context x ON x.click_id=c.click_id AND x.campaign_id=c.campaign_id${f.contextSnapshotISO ? " AND x.resolved_at <= ?" : ""}${f.contextSnapshotISO ? "" : " AND x.expires_at > ?"}
LEFT JOIN ${f.contextSnapshotISO ? "(SELECT campaign_id,click_id,CASE WHEN state_updated_at > ? THEN 'pending' ELSE state END AS state FROM conversion_context_jobs WHERE created_at <= ?)" : "conversion_context_jobs"} j ON j.click_id=c.click_id AND j.campaign_id=c.campaign_id
WHERE ${where.join("\n  AND ")}
${orderBy}
LIMIT ?${offsetSql}`;
  params.push(f.limit + 1); // 多取 1 行判断 hasMore
  if (f.sortCol && f.offset) params.push(f.offset);
  if (f.contextSnapshotISO) params.unshift(f.contextSnapshotISO, f.contextSnapshotISO, f.contextSnapshotISO);
  // live 模式：x 过期过滤参数位于 SQL 首个 `?`（x JOIN 内），须置于参数最前。
  else if (expiresAfterMs != null) params.unshift(expiresAfterMs);
  return { sql, params };
}

/** 空 → 空串；否则 String（去字段级 ?? 的复杂度计数）。 */
const s = (v: unknown): string => (v == null ? "" : String(v));
/** 空 → null；否则 String（可空字段）。 */
const opt = (v: unknown): string | null => (v == null ? null : String(v));

function resolveRowContext(r: Record<string, unknown>, collecting: boolean) {
  const rawState: ConversionContextState = ["captured", "pending", "not_linked", "expired", "unavailable"].includes(
    String(r.contextState),
  )
    ? (r.contextState as ConversionContextState)
    : "legacy_unknown";
  const fallback = fallbackContextFromConversionRow(r);
  const useFallback =
    rawState !== "captured" && fallback.hasAny && (rawState === "legacy_unknown" || rawState === "unavailable");
  const view = buildConversionContextView(useFallback ? "captured" : rawState, collecting);
  const parsedSubIds = contextSubIds(r.subIdsJson);
  return {
    contextState: view.state,
    contextAvailability: view.availability,
    contextStateReason: view.reason,
    contextCapturedAt: opt(r.contextCapturedAt) ?? (useFallback ? (opt(r.clickDatetime) ?? opt(r.createdAt)) : null),
    requestContext: mergeContextFallback(contextObject(r.requestContextJson), fallback.requestContext),
    context: contextObject(r.contextJson),
    clickDimensions: mergeContextFallback(contextObject(r.clickDimensionsJson), fallback.clickDimensions),
    subIds: parsedSubIds.length > 0 ? parsedSubIds : fallback.subIds,
  };
}

export function mapConversionRows(
  rows: Array<Record<string, unknown>>,
  opts: { collecting?: boolean } = {},
): ConversionLogRow[] {
  const collecting = opts.collecting ?? true;
  return rows.map((r) => ({
    ...resolveRowContext(r, collecting),
    clickDatetime: opt(r.clickDatetime),
    id: Number(r.id),
    conversionId: s(r.conversionId),
    clickId: s(r.clickId),
    campaignId: opt(r.campaignId),
    offerId: opt(r.offerId),
    flowId: opt(r.flowId),
    landingId: opt(r.landingId),
    sourceId: opt(r.sourceId),
    status: s(r.status),
    conversionType: s(r.conversionType) || s(r.status),
    statusRaw: s(r.statusRaw),
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
    cost: Number(r.cost) || 0,
    currency: s(r.currency) || "USD",
    isUnique: Number(r.isUnique) === 1,
    createdAt: s(r.createdAt),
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

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/** 当 DO 原始上下文关闭或不可用时，从 conversions 表已回填的 AE 维度列合成访客上下文。 */
function fallbackContextFromConversionRow(r: Record<string, unknown>): {
  hasAny: boolean;
  clickDimensions: Record<string, ContextValue>;
  requestContext: Record<string, ContextValue>;
  subIds: string[];
} {
  const clickDimensions: Record<string, ContextValue> = {};
  for (const key of ["country", "device", "os", "browser"] as const) {
    const val = nonEmptyText(r[key]);
    if (val) clickDimensions[key] = val;
  }
  const requestContext: Record<string, ContextValue> = {};
  const mobileOperator = nonEmptyText(r.mobileOperator);
  const site = nonEmptyText(r.site);
  if (mobileOperator) requestContext.mobileOperator = mobileOperator;
  if (site) requestContext.site = site;

  const rawSubs = [r.subId1, r.subId2, r.subId3, r.subId4, r.subId5].map((v) => nonEmptyText(v) ?? "");
  const hasSubs = rawSubs.some((v) => v.length > 0);
  const subIds = hasSubs ? [...rawSubs, "", "", "", "", ""] : [];
  const hasAny = Object.keys(clickDimensions).length > 0 || Object.keys(requestContext).length > 0 || hasSubs;
  return { hasAny, clickDimensions, requestContext, subIds };
}

function mergeContextFallback(
  primary: Record<string, ContextValue>,
  fallback: Record<string, ContextValue>,
): Record<string, ContextValue> {
  if (Object.keys(fallback).length === 0) return primary;
  if (Object.keys(primary).length === 0) return fallback;
  return { ...fallback, ...primary };
}
