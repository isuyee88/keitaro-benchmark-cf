// conversions 真写器（M4）：postback 幂等落库——唯一写者。
// 幂等键 = conversion_id（网络侧唯一事务 id）：`INSERT ... ON CONFLICT(conversion_id) DO NOTHING`。
// 重复 postback 命中既有行 → changes=0 → 返回 inserted:false（T04 幂等口径）。
// M4.1：同一次回传顺带 upsert `conversion_attribution`（click_id 主键），
//       归因是派生读模型，失败不回滚主写；重复回传可重建。
// 表结构见 docs/db-plan.md §3.7 / §3.8 / migrations/0002_conversions.sql。
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { normalizeStatus } from "./conversion";
import { MAX_POSTBACK_TARGETS } from "./outbound-url";
import { isLegalTransition, normalizeConversionStatus, type ConversionType } from "./settings";
import { offerCapacityEffect } from "../../shared/conversion-capacity";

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
  statusRaw?: string; // Unmodified partner status for audit/display.
  createdAt?: string; // Optional externally reported conversion timestamp (normalized ISO-8601).
}

export interface WriteResult {
  inserted: boolean; // true=新行落库；false=幂等命中（重复 postback）
  changes: number;
  attribution: "updated" | "skipped" | "failed";
}

/** conversions 幂等插入语句（供 insertConversion / 后续 Queues consumer 复用）。 */
export function conversionInsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[] = [],
): D1PreparedStatement {
  const mappedStatus = conversionTypes.some((item) => item.id === rec.status)
    ? rec.status
    : normalizeConversionStatus(rec.status, conversionTypes);
  const normalized = normalizeStatus(mappedStatus);
  const { status } = normalized;
  const conversion_type = conversionTypes.some((item) => item.id === mappedStatus)
    ? mappedStatus!
    : normalized.conversion_type;
  const originalStatus = rec.statusRaw ?? rec.status?.trim() ?? normalized.status_raw;
  const currency = (rec.currency ?? "USD").toUpperCase();
  // created_at 由表 DEFAULT 生成，不用客户端时间（避免多实例漂移）
  return db
    .prepare(
      `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type, created_at, capacity_counted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?)
       ON CONFLICT(conversion_id) DO NOTHING`,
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
      originalStatus,
      rec.revenue ?? 0,
      rec.payout ?? 0,
      rec.cost ?? 0,
      currency,
      rec.isUnique ? 1 : 0,
      conversion_type,
      rec.createdAt ?? null,
      offerCapacityEffect(mappedStatus === "approved" ? "approved" : conversion_type, conversionTypes) === "increase"
        ? 1
        : 0,
    );
}

export interface PostbackWriteResult extends WriteResult {
  transitionRejected: boolean;
  currentStatus: string | null;
}

export interface ConversionOutboxRequest {
  url: string;
  method: "GET" | "POST";
  body?: string;
  entityType?: "campaign_id" | "source_id" | "network_id";
  entityId?: string;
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
         updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(rec.clickId, rec.campaignId, rec.offerId, rec.flowId ?? null, rec.landingId ?? null, rec.sourceId ?? null);
}

/** 原子幂等写：一条 postback → 一行 conversions。重复 conversion_id 不覆盖（api-plan §5 Keitaro 覆盖语义不采纳）。
 *  @returns inserted=true 当且仅当本次真正插入新行（changes=1）。
 */
export async function insertConversion(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[] = [],
): Promise<WriteResult> {
  const res = await conversionInsertStatement(db, rec, conversionTypes).run();
  const changes = Number(res?.meta?.changes ?? 0);
  return { inserted: changes === 1, changes, attribution: "skipped" };
}

/** M4.1 写侧闭环：先幂等写 conversions（唯一真源），再 upsert 归因读模型。
 *  归因失败只标记 failed，不把已成功的转化回滚/伪装成失败；下一次重复回传会重试。
 */
export async function writeConversion(
  db: D1Database,
  rec: ConversionRecord,
  outboxRequests: ConversionOutboxRequest[] = [],
  conversionTypes: ConversionType[] = [],
): Promise<WriteResult> {
  let result: WriteResult;
  if (outboxRequests.length === 0) {
    result = await insertConversion(db, rec, conversionTypes);
  } else {
    const statements: D1PreparedStatement[] = [conversionInsertStatement(db, rec, conversionTypes)];
    for (const [targetIndex, request] of outboxRequests.entries()) {
      statements.push(
        db
          .prepare(
            `INSERT INTO postback_outbox
              (conversion_id, target_index, method, url, body, entity_type, entity_id, state, available_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE changes() = 1
             ON CONFLICT(conversion_id, target_index) DO NOTHING`,
          )
          .bind(
            rec.conversionId,
            targetIndex,
            request.method,
            request.url,
            request.body ?? null,
            request.entityType ?? null,
            request.entityId ?? null,
          ),
      );
    }
    const batch = await db.batch(statements);
    const changes = Number(batch[0]?.meta?.changes ?? 0);
    result = { inserted: changes === 1, changes, attribution: "skipped" };
  }

  const attribution = attributionUpsertStatement(db, rec);
  if (!attribution) return { ...result, attribution: "skipped" };

  try {
    await attribution.run();
    return { ...result, attribution: "updated" };
  } catch {
    return { ...result, attribution: "failed" };
  }
}

function postbackTransitionCondition(
  conversionTypes: ConversionType[],
  newStatus: string,
): { sql: string; bindings: string[] } {
  const knownStatuses = [...new Set(conversionTypes.map((item) => item.id))];
  if (knownStatuses.length === 0) return { sql: "1 = 1", bindings: [] };

  const allowedPreviousStatuses = knownStatuses.filter((status) =>
    isLegalTransition(conversionTypes, status, newStatus),
  );
  const knownPlaceholders = knownStatuses.map(() => "?").join(", ");
  const allowedClause =
    allowedPreviousStatuses.length > 0
      ? ` OR conversions.conversion_type IN (${allowedPreviousStatuses.map(() => "?").join(", ")})`
      : "";

  return {
    sql: `(conversions.conversion_type IS NULL OR conversions.conversion_type NOT IN (${knownPlaceholders})${allowedClause})`,
    bindings: [...knownStatuses, ...allowedPreviousStatuses],
  };
}

function postbackConversionUpsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[],
): D1PreparedStatement {
  const normalized = normalizeStatus(rec.status);
  const { status, status_raw } = normalized;
  const conversion_type = conversionTypes.some((item) => item.id === rec.status)
    ? rec.status!
    : normalized.conversion_type;
  const capacityEffect = offerCapacityEffect(rec.status === "approved" ? "approved" : conversion_type, conversionTypes);
  const originalStatus = rec.statusRaw ?? status_raw;
  const currency = (rec.currency ?? "USD").toUpperCase();
  const createdAt = rec.createdAt ?? null;
  const transition = postbackTransitionCondition(conversionTypes, rec.status ?? "");
  const statement = db
    .prepare(
      `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type, created_at, capacity_counted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?)
       ON CONFLICT(conversion_id) DO UPDATE SET
         click_id = excluded.click_id,
         campaign_id = excluded.campaign_id,
         offer_id = excluded.offer_id,
         flow_id = excluded.flow_id,
         landing_id = excluded.landing_id,
         source_id = excluded.source_id,
         status = excluded.status,
         status_raw = excluded.status_raw,
         revenue = excluded.revenue,
         payout = excluded.payout,
         cost = excluded.cost,
         currency = excluded.currency,
         is_unique = excluded.is_unique,
         capacity_counted = CASE
           WHEN conversions.conversion_type IS excluded.conversion_type OR ? = 'ignore'
           THEN conversions.capacity_counted ELSE excluded.capacity_counted END,
         conversion_type = excluded.conversion_type,
         created_at = CASE WHEN ? IS NOT NULL THEN excluded.created_at ELSE conversions.created_at END,
         outbound_version = conversions.outbound_version + 1
       WHERE (conversions.click_id IS NOT excluded.click_id
          OR conversions.campaign_id IS NOT excluded.campaign_id
          OR conversions.offer_id IS NOT excluded.offer_id
          OR conversions.flow_id IS NOT excluded.flow_id
          OR conversions.landing_id IS NOT excluded.landing_id
          OR conversions.source_id IS NOT excluded.source_id
          OR conversions.status IS NOT excluded.status
          OR conversions.status_raw IS NOT excluded.status_raw
          OR conversions.revenue IS NOT excluded.revenue
          OR conversions.payout IS NOT excluded.payout
          OR conversions.cost IS NOT excluded.cost
          OR conversions.currency IS NOT excluded.currency
          OR conversions.is_unique IS NOT excluded.is_unique
          OR conversions.conversion_type IS NOT excluded.conversion_type
          OR (? IS NOT NULL AND conversions.created_at IS NOT excluded.created_at))
         AND ${transition.sql}`,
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
      originalStatus,
      rec.revenue ?? 0,
      rec.payout ?? 0,
      rec.cost ?? 0,
      currency,
      rec.isUnique ? 1 : 0,
      conversion_type,
      createdAt,
      capacityEffect === "increase" ? 1 : 0,
      capacityEffect,
      createdAt,
      createdAt,
      ...transition.bindings,
    );
  return statement;
}

/** Keitaro postback semantics: same tid updates changed values; an exact replay is a no-op. */
export async function writePostbackConversion(
  db: D1Database,
  rec: ConversionRecord,
  outboxRequests: ConversionOutboxRequest[] = [],
  conversionTypes: ConversionType[] = [],
): Promise<PostbackWriteResult> {
  const statements: D1PreparedStatement[] = [postbackConversionUpsertStatement(db, rec, conversionTypes)];
  for (const [targetIndex, request] of outboxRequests.entries()) {
    statements.push(
      db
        .prepare(
          `INSERT INTO postback_outbox
            (conversion_id, target_index, method, url, body, entity_type, entity_id, state, available_at, updated_at)
           SELECT conversion_id, outbound_version * ? + ?, ?, ?, ?, ?, ?, 'pending',
                  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           FROM conversions
           WHERE conversion_id = ? AND changes() = 1
           ON CONFLICT(conversion_id, target_index) DO NOTHING`,
        )
        .bind(
          MAX_POSTBACK_TARGETS,
          targetIndex,
          request.method,
          request.url,
          request.body ?? null,
          request.entityType ?? null,
          request.entityId ?? null,
          rec.conversionId,
        ),
    );
  }
  statements.push(
    db
      .prepare("SELECT outbound_version, conversion_type FROM conversions WHERE conversion_id = ?")
      .bind(rec.conversionId),
  );

  const batch = await db.batch(statements);
  const changes = Number(batch[0]?.meta?.changes ?? 0);
  const persisted = batch.at(-1)?.results?.[0] as
    { outbound_version?: number; conversion_type?: string | null } | undefined;
  const currentStatus = persisted?.conversion_type ?? null;
  const transitionRejected =
    changes === 0 &&
    currentStatus !== (rec.status ?? "") &&
    !isLegalTransition(conversionTypes, currentStatus, rec.status ?? "");
  const version = persisted?.outbound_version ?? null;
  const result: PostbackWriteResult = {
    inserted: changes === 1 && version === 0,
    changes,
    attribution: "skipped",
    transitionRejected,
    currentStatus,
  };
  if (transitionRejected) return result;
  const attribution = attributionUpsertStatement(db, rec);
  if (!attribution) return result;
  try {
    await attribution.run();
    return { ...result, attribution: "updated" };
  } catch {
    return { ...result, attribution: "failed" };
  }
}
