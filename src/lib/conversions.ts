// conversions 真写器：导入保留幂等插入；postback 允许相同 tid 更新状态/金额等可变值。
// tid/click 的既有归因不可重绑；完全相同的 postback 重放 changes=0。
// 转化、归因与出站 outbox 在同一 D1 batch 提交，写入失败全部回滚。
// 表结构见 docs/db-plan.md §3.7 / §3.8 / migrations/0002_conversions.sql。
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { normalizeStatus } from "./conversion";
import { MAX_POSTBACK_TARGETS } from "./outbound-url";
import { isLegalTransition, normalizeConversionStatus, type ConversionType } from "./settings";
import { offerCapacityEffect } from "../../shared/conversion-capacity";
import { conversionContextJobStatement } from "./conversion-context";
import { offerCapacityDay } from "./offer-capacity";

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
  clickDatetime?: string; // Original issuedAt from a verified click credential; never callback time.
}

export interface WriteResult {
  inserted: boolean; // true=新行落库；false=幂等命中（重复 postback）
  changes: number;
  attribution: "updated" | "skipped";
}

export class AttributionConflictError extends Error {
  constructor() {
    super("conversion attribution conflict");
    this.name = "AttributionConflictError";
  }
}
const ATTRIBUTION_FIELDS = {
  campaignId: "campaign_id",
  offerId: "offer_id",
  flowId: "flow_id",
  landingId: "landing_id",
  sourceId: "source_id",
} as const;
/** Evaluated inside the same D1 batch as both writes: a pre-read alone would race. */
function attributionConflict(rec: ConversionRecord): { sql: string; bindings: (string | null)[] } {
  const populated = Object.entries(ATTRIBUTION_FIELDS).filter(([field]) =>
    Boolean(rec[field as keyof typeof ATTRIBUTION_FIELDS]),
  );
  const mismatch =
    populated.map(([, column]) => `(${column} IS NOT NULL AND ${column} != '' AND ${column} != ?)`).join(" OR ") ||
    "0 = 1";
  const values = populated.map(([field]) => rec[field as keyof typeof ATTRIBUTION_FIELDS] ?? null);
  return {
    sql: `EXISTS (SELECT 1 FROM conversions WHERE (conversion_id = ? AND click_id != ?) OR ((conversion_id = ? OR click_id = ?) AND (${mismatch}))) OR EXISTS (SELECT 1 FROM conversion_attribution WHERE click_id = ? AND (${mismatch}))`,
    bindings: [rec.conversionId, rec.clickId, rec.conversionId, rec.clickId, ...values, rec.clickId, ...values],
  };
}
function persistedStatement(db: D1Database, rec: ConversionRecord): D1PreparedStatement {
  const conflict = attributionConflict(rec);
  return db
    .prepare(
      `SELECT (SELECT outbound_version FROM conversions WHERE conversion_id = ?) AS outbound_version,
    (SELECT conversion_type FROM conversions WHERE conversion_id = ?) AS conversion_type,
    (${conflict.sql}) AS attribution_conflict`,
    )
    .bind(rec.conversionId, rec.conversionId, ...conflict.bindings);
}
/** conversions 幂等插入语句（供 insertConversion / 后续 Queues consumer 复用）。 */
export function conversionInsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[] = [],
): D1PreparedStatement {
  const conflict = attributionConflict(rec);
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
  // Validated imported timestamps are retained; otherwise use the database clock.
  return db
    .prepare(
      `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type, created_at, capacity_counted, audit_source, audit_write_token)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?, 'import', ?
       WHERE NOT (${conflict.sql})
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
      crypto.randomUUID(),
      ...conflict.bindings,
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

/** Gate the whole target set on the conversion write, not on the preceding target's changes(). */
function conversionOutboxStatement(
  db: D1Database,
  conversionId: string,
  requests: ConversionOutboxRequest[],
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO postback_outbox
    (conversion_id, target_index, method, url, body, entity_type, entity_id, state, available_at, updated_at)
    SELECT c.conversion_id, c.outbound_version * ? + CAST(target.key AS INTEGER),
      json_extract(target.value, '$.method'), json_extract(target.value, '$.url'),
      json_extract(target.value, '$.body'), json_extract(target.value, '$.entityType'),
      json_extract(target.value, '$.entityId'), 'pending',
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM conversions c CROSS JOIN json_each(?) target
    WHERE c.conversion_id = ? AND changes() = 1
    ON CONFLICT(conversion_id, target_index) DO NOTHING`,
    )
    .bind(MAX_POSTBACK_TARGETS, JSON.stringify(requests), conversionId);
}

/** 归因 upsert 语句；campaign/offer 是表 NOT NULL 字段，缺失则跳过归因（不伪造）。 */
export function attributionUpsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  acceptedStatus?: string,
): D1PreparedStatement {
  const conflict = attributionConflict(rec);
  return db
    .prepare(
      `INSERT INTO conversion_attribution (click_id,campaign_id,offer_id,flow_id,landing_id,source_id,updated_at)
    SELECT click_id,campaign_id,offer_id,flow_id,landing_id,source_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM conversions WHERE conversion_id = ? AND campaign_id IS NOT NULL AND campaign_id != '' AND offer_id IS NOT NULL AND offer_id != ''
      AND (? IS NULL OR conversion_type = ?) AND NOT (${conflict.sql})
    ON CONFLICT(click_id) DO UPDATE SET
      campaign_id = COALESCE(NULLIF(conversion_attribution.campaign_id, ''), excluded.campaign_id),
      offer_id = COALESCE(NULLIF(conversion_attribution.offer_id, ''), excluded.offer_id),
      flow_id = COALESCE(NULLIF(conversion_attribution.flow_id, ''), excluded.flow_id),
      landing_id = COALESCE(NULLIF(conversion_attribution.landing_id, ''), excluded.landing_id),
      source_id = COALESCE(NULLIF(conversion_attribution.source_id, ''), excluded.source_id),
      updated_at = excluded.updated_at`,
    )
    .bind(rec.conversionId, acceptedStatus ?? null, acceptedStatus ?? null, ...conflict.bindings);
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
  // A statement targets at most one conversion. D1 metadata also counts its audit trigger.
  const changes = Number(res?.meta?.changes ?? 0) > 0 ? 1 : 0;
  return { inserted: changes === 1, changes, attribution: "skipped" };
}

/**
 * #379 把一次"命中容量计数的新转化"（capacity_counted=1）在转化的同一 D1 batch 内原子累加到物化计数器。
 * 用物化计数器替代原来的每击 conversions 全量扫描（O(conversions) → O(1)）。
 * 递增只针对**新插入**的行（等价"INSERT where capacity_counted=1"）：
 *   changes() > 0   —— 前一条语句真的改动了 conversions（因语句紧跟转化写入，读到的即转化行的变化）；
 *   c.outbound_version = 0 —— 该行从未被 postback 更新过（fresh row）——两者共同排除重复回放与金额/状态更新。
 * day_key 取该转化 created_at 在 Offer conversion_timezone 下的民事日（与 offerCapacityDay 同口径）。
 * 插入分支 day_used=1、更新分支同天 +1 / 异天重置；一行只保留"最近一天"。
 * 已存在的转化被回溯标成 counted、或状态翻转等残留由每日对账自愈（见 offer-capacity-count-reconcile）。
 * @returns 无 Offer（含 offer 行不存在）时返回 null，跳过该 batch 语句，交对账兜底。
 */
export async function offerCapacityCounterStatement(
  db: D1Database,
  rec: ConversionRecord,
): Promise<D1PreparedStatement | null> {
  if (!rec.offerId) return null;
  // 读 Offer 时区以计算转化所在民事日；Offer 不存在则跳过（对账兜底，不伪造计数）。
  const offer = await db
    .prepare("SELECT conversion_timezone FROM offers WHERE id = ?")
    .bind(rec.offerId)
    .first<{ conversion_timezone: string | null }>();
  if (!offer) return null;
  const createdAtMs =
    rec.createdAt && Number.isFinite(Date.parse(rec.createdAt)) ? Date.parse(rec.createdAt) : Date.now();
  const dayKey = offerCapacityDay(offer.conversion_timezone || "UTC", createdAtMs).localDate;
  const updatedAt = new Date(createdAtMs).toISOString();
  // 注意：本语句紧跟转化写入（outbox 之后），changes() 反映转化写入的真实改动行数。
  return db
    .prepare(
      `INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
      SELECT c.offer_id, 1, ?, 1, ?
      FROM conversions c
      WHERE c.conversion_id = ? AND c.offer_id IS NOT NULL AND changes() > 0
        AND c.outbound_version = 0 AND c.capacity_counted = 1
      ON CONFLICT(offer_id) DO UPDATE SET
        total_used = offer_capacity_counters.total_used + 1,
        day_key = excluded.day_key,
        day_used = CASE WHEN offer_capacity_counters.day_key = excluded.day_key
                        THEN offer_capacity_counters.day_used + 1
                        ELSE excluded.day_used END,
        updated_at = excluded.updated_at`,
    )
    .bind(dayKey, updatedAt, rec.conversionId);
}

/** Conversion, immutable attribution and outbox commit atomically. */
export async function writeConversion(
  db: D1Database,
  rec: ConversionRecord,
  outboxRequests: ConversionOutboxRequest[] = [],
  conversionTypes: ConversionType[] = [],
): Promise<WriteResult> {
  const statements: D1PreparedStatement[] = [conversionInsertStatement(db, rec, conversionTypes)];
  if (outboxRequests.length) statements.push(conversionOutboxStatement(db, rec.conversionId, outboxRequests));
  // #379：物化容量计数与转化写入同一 D1 batch，原子提交（写失败整体回滚）。
  const capacityCounter = await offerCapacityCounterStatement(db, rec);
  if (capacityCounter) statements.push(capacityCounter);
  statements.push(
    conversionContextJobStatement(db, rec.conversionId),
    attributionUpsertStatement(db, rec),
    persistedStatement(db, rec),
  );
  const batch = await db.batch(statements);
  const persisted = batch.at(-1)?.results?.[0] as { attribution_conflict?: number } | undefined;
  if (persisted?.attribution_conflict) throw new AttributionConflictError();
  const changes = Number(batch[0]?.meta?.changes ?? 0) > 0 ? 1 : 0;
  return {
    inserted: changes === 1,
    changes,
    attribution: Number(batch.at(-2)?.meta?.changes ?? 0) ? "updated" : "skipped",
  };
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
  const allowedClause =
    allowedPreviousStatuses.length > 0 ? " OR conversions.conversion_type IN (SELECT value FROM json_each(?))" : "";

  return {
    sql: `(conversions.conversion_type IS NULL OR conversions.conversion_type NOT IN (SELECT value FROM json_each(?))${allowedClause})`,
    bindings: [
      JSON.stringify(knownStatuses),
      ...(allowedPreviousStatuses.length ? [JSON.stringify(allowedPreviousStatuses)] : []),
    ],
  };
}

function postbackConversionUpsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[],
): D1PreparedStatement {
  const conflict = attributionConflict(rec);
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
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type, created_at, capacity_counted, audit_source, click_datetime, audit_write_token)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?, 'postback', ?, ?
       WHERE NOT (${conflict.sql})
       ON CONFLICT(conversion_id) DO UPDATE SET
         click_id = conversions.click_id,
         campaign_id = COALESCE(NULLIF(conversions.campaign_id, ''), excluded.campaign_id),
         offer_id = COALESCE(NULLIF(conversions.offer_id, ''), excluded.offer_id),
         flow_id = COALESCE(NULLIF(conversions.flow_id, ''), excluded.flow_id),
         landing_id = COALESCE(NULLIF(conversions.landing_id, ''), excluded.landing_id),
         source_id = COALESCE(NULLIF(conversions.source_id, ''), excluded.source_id),
         status = excluded.status,
         status_raw = excluded.status_raw,
         audit_source = 'postback',
         audit_write_token = excluded.audit_write_token,
         click_datetime = COALESCE(conversions.click_datetime, excluded.click_datetime),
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
          OR conversions.campaign_id IS NOT COALESCE(NULLIF(conversions.campaign_id, ''), excluded.campaign_id)
          OR conversions.offer_id IS NOT COALESCE(NULLIF(conversions.offer_id, ''), excluded.offer_id)
          OR conversions.flow_id IS NOT COALESCE(NULLIF(conversions.flow_id, ''), excluded.flow_id)
          OR conversions.landing_id IS NOT COALESCE(NULLIF(conversions.landing_id, ''), excluded.landing_id)
          OR conversions.source_id IS NOT COALESCE(NULLIF(conversions.source_id, ''), excluded.source_id)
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
      rec.clickDatetime ?? null,
      crypto.randomUUID(),
      ...conflict.bindings,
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
  if (outboxRequests.length) statements.push(conversionOutboxStatement(db, rec.conversionId, outboxRequests));
  // #379：物化容量计数与转化写入同一 D1 batch，原子提交（写失败整体回滚）。
  const capacityCounter = await offerCapacityCounterStatement(db, rec);
  if (capacityCounter) statements.push(capacityCounter);
  statements.push(conversionContextJobStatement(db, rec.conversionId));
  const acceptedStatus = conversionTypes.some((type) => type.id === rec.status)
    ? rec.status!
    : normalizeStatus(rec.status).conversion_type;
  const attribution = attributionUpsertStatement(db, rec, acceptedStatus);
  if (attribution) statements.push(attribution);
  statements.push(persistedStatement(db, rec));

  const batch = await db.batch(statements);
  const changes = Number(batch[0]?.meta?.changes ?? 0) > 0 ? 1 : 0;
  const persisted = batch.at(-1)?.results?.[0] as
    { outbound_version?: number; conversion_type?: string | null; attribution_conflict?: number } | undefined;
  if (persisted?.attribution_conflict) throw new AttributionConflictError();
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
  return {
    ...result,
    attribution: !transitionRejected && Number(batch.at(-2)?.meta?.changes ?? 0) ? "updated" : "skipped",
  };
}
