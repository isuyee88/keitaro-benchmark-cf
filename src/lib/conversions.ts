// conversions 真写器：导入保留幂等插入；postback 允许相同 tid 更新状态/金额等可变值。
// tid/click 的既有归因不可重绑；完全相同的 postback 重放 changes=0。
// 转化、归因与出站 outbox 在同一 D1 batch 提交，写入失败全部回滚。
// 表结构见 docs/db-plan.md §3.7 / §3.8 / migrations/0002_conversions.sql。
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { executeBatch, prepareStmt, queryOne } from "../infra/db";
import { normalizeStatus } from "./conversion";
import type { OutboxChannel } from "../../shared/postback-outbox";
import { isLegalTransition, normalizeConversionStatus, type ConversionType } from "./settings-defaults";
import { offerCapacityEffect } from "../../shared/conversion-capacity";
import { conversionContextJobStatement } from "./conversion-context";
import { offerCapacityDay } from "./offer-capacity";

/** #1188 F9：postback 部分更新的字段存在标记（仅 postback upsert 消费）。
 *  - `false` → update 分支保留 `conversions` 旧值；首次 insert 仍写入记录里的默认值。
 *  - 缺失或 `true` → 视为本次已提供（全量写入调用方保持既有覆盖语义）。 */
export interface ConversionFieldPresence {
  revenue?: boolean;
  payout?: boolean;
  cost?: boolean;
  currency?: boolean;
  revenueAccount?: boolean;
  payoutAccount?: boolean;
  isUnique?: boolean;
}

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
  accountCurrency?: string; // 账户结算币种（#1188 F3）
  revenueAccount?: number | null; // 按账户币种换算后的 revenue（缺失汇率则为 null）
  payoutAccount?: number | null; // 按账户币种换算后的 payout（缺失汇率则为 null）
  networkScope?: string; // tid 所属作用域（#1188 F2，如 network:<id> 或 global）
  rawTid?: string; // 原始外部 tid（当 conversionId 被作用域化为 net:<id>:<tid> 时保留，供出站宏或调试）
  isUnique?: boolean; // 转化唯一标记（F5；由回传显式声明，默认 false）
  status?: string; // 原始 status，入库前归一
  statusRaw?: string; // Unmodified partner status for audit/display.
  createdAt?: string; // Optional externally reported conversion timestamp (normalized ISO-8601).
  clickDatetime?: string; // Original issuedAt from a verified click credential; never callback time.
  /** #1188 F9：未在 postback 报文中出现的字段不在 update 分支被缺省值覆盖。 */
  present?: ConversionFieldPresence;
  /** 可选点击上下文维度（同步直写 conversions，避免仅靠 waitUntil/AE 延迟回填）。 */
  country?: string | null;
  device?: string | null;
  os?: string | null;
  browser?: string | null;
  subId1?: string | null;
  subId2?: string | null;
  subId3?: string | null;
  subId4?: string | null;
  subId5?: string | null;
  mobileOperator?: string | null;
  site?: string | null;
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
/**
 * #1188 F2：将特定 Network 的 conversionId 作用域化为 `net:<networkId>:<tid>`，
 * 以兼容 D1 既有唯一索引 `idx_conversions_cid ON conversions(conversion_id)`（expand-only 不删旧索引），
 * 使不同 Network 传入相同 `tid` 时在 `conversions` 表中各自落行共存、互不覆盖。
 * 当 `networkScope` 缺失或为 `"global"` 时保持 `conversionId` 原样向后兼容。
 */
export function scopeConversionId(conversionId: string, networkScope?: string): string {
  if (!networkScope || networkScope === "global") return conversionId;
  if (networkScope.startsWith("network:")) {
    const netId = networkScope.slice("network:".length);
    if (netId && !conversionId.startsWith(`net:${netId}:`)) {
      return `net:${netId}:${conversionId}`;
    }
  }
  return conversionId;
}

function scopedRecord(rec: ConversionRecord): ConversionRecord {
  const scopedId = scopeConversionId(rec.conversionId, rec.networkScope);
  if (scopedId === rec.conversionId) return rec;
  return {
    ...rec,
    rawTid: rec.rawTid ?? rec.conversionId,
    conversionId: scopedId,
  };
}

/** Evaluated inside the same D1 batch as both writes: a pre-read alone would race. */
function attributionConflict(rec: ConversionRecord): { sql: string; bindings: (string | null)[] } {
  const populated = Object.entries(ATTRIBUTION_FIELDS).filter(([field]) =>
    Boolean(rec[field as keyof typeof ATTRIBUTION_FIELDS]),
  );
  const mismatch =
    populated.map(([, column]) => `(${column} IS NOT NULL AND ${column} != '' AND ${column} != ?)`).join(" OR ") ||
    "0 = 1";
  const values = populated.map(([field]) => rec[field as keyof typeof ATTRIBUTION_FIELDS] ?? null);
  const scope = rec.networkScope ?? null;
  // #1188 F2：若传入 networkScope，仅当同作用域内 conversion_id 绑定到不同 click_id 时才冲突；
  // 不同 Network 即使使用相同 tid 也不会跨作用域触发 409 冲突。
  const cidCheck = scope
    ? "(conversion_id = ? AND (network_scope = ? OR network_scope IS NULL) AND click_id != ?)"
    : "(conversion_id = ? AND click_id != ?)";
  const cidBindings = scope ? [rec.conversionId, scope, rec.clickId] : [rec.conversionId, rec.clickId];
  return {
    sql: `EXISTS (SELECT 1 FROM conversions WHERE ${cidCheck} OR ((conversion_id = ? OR click_id = ?) AND (${mismatch}))) OR EXISTS (SELECT 1 FROM conversion_attribution WHERE click_id = ? AND (${mismatch}))`,
    bindings: [...cidBindings, rec.conversionId, rec.clickId, ...values, rec.clickId, ...values],
  };
}
function persistedStatement(db: D1Database, rec: ConversionRecord): D1PreparedStatement {
  const conflict = attributionConflict(rec);
  // #1188 F9 review：upsert 的冲突键是全局唯一 `conversion_id`（idx_conversions_cid），读回实际被更新的行
  // 也必须只用该键；带 network_scope 过滤时，跨 scope 复用同一 conversion_id 会漏读已更新行，
  // 使 currentStatus/outbound_version/transitionRejected 基于错误的空快照。
  const rowWhere = "WHERE conversion_id = ?";
  const rowBindings = [rec.conversionId];
  return prepareStmt(
    db,
    `SELECT (SELECT outbound_version FROM conversions ${rowWhere} LIMIT 1) AS outbound_version,
    (SELECT conversion_type FROM conversions ${rowWhere} LIMIT 1) AS conversion_type,
    (${conflict.sql}) AS attribution_conflict`,
    [...rowBindings, ...rowBindings, ...conflict.bindings],
  );
}
/** conversions 幂等插入语句（供 insertConversion / 后续 Queues consumer 复用）。 */
export function conversionInsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[] = [],
  writeToken: string = crypto.randomUUID(),
): D1PreparedStatement {
  const scoped = scopedRecord(rec);
  const conflict = attributionConflict(scoped);
  const mappedStatus = conversionTypes.some((item) => item.id === scoped.status)
    ? scoped.status
    : normalizeConversionStatus(scoped.status, conversionTypes);
  const normalized = normalizeStatus(mappedStatus);
  const { status } = normalized;
  const conversion_type = conversionTypes.some((item) => item.id === mappedStatus)
    ? mappedStatus!
    : normalized.conversion_type;
  const originalStatus = scoped.statusRaw ?? scoped.status?.trim() ?? normalized.status_raw;
  const currency = (scoped.currency ?? "USD").toUpperCase();
  // Validated imported timestamps are retained; otherwise use the database clock.
  return prepareStmt(
    db,
    `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type, created_at, capacity_counted, audit_source, audit_write_token,
         account_currency, revenue_account, payout_account, network_scope)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?, 'import', ?, ?, ?, ?, ?
       WHERE NOT (${conflict.sql})
       ON CONFLICT(conversion_id) DO NOTHING`,
    [
      scoped.conversionId,
      scoped.clickId,
      scoped.campaignId ?? null,
      scoped.offerId ?? null,
      scoped.flowId ?? null,
      scoped.landingId ?? null,
      scoped.sourceId ?? null,
      status,
      originalStatus,
      scoped.revenue ?? 0,
      scoped.payout ?? 0,
      scoped.cost ?? 0,
      currency,
      scoped.isUnique ? 1 : 0,
      conversion_type,
      scoped.createdAt ?? null,
      offerCapacityEffect(mappedStatus === "approved" ? "approved" : conversion_type, conversionTypes) === "increase"
        ? 1
        : 0,
      writeToken,
      scoped.accountCurrency ?? null,
      scoped.revenueAccount ?? null,
      scoped.payoutAccount ?? null,
      scoped.networkScope ?? null,
      ...conflict.bindings,
    ],
  );
}

import { MAX_POSTBACK_TARGETS } from "./outbound-url";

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
  channel?: OutboxChannel;
  payloadJson?: string;
}

/** Gate the whole target set on this batch's conversion write token, never on cross-statement changes(). */
function conversionOutboxStatement(
  db: D1Database,
  conversionId: string,
  requests: ConversionOutboxRequest[],
  writeToken: string,
): D1PreparedStatement {
  return prepareStmt(
    db,
    `INSERT INTO postback_outbox
    (conversion_id, target_index, method, url, body, entity_type, entity_id, channel, payload_json, state, available_at, updated_at)
    SELECT c.conversion_id, c.outbound_version * ? + CAST(target.key AS INTEGER),
      json_extract(target.value, '$.method'), json_extract(target.value, '$.url'),
      json_extract(target.value, '$.body'), json_extract(target.value, '$.entityType'),
      json_extract(target.value, '$.entityId'),
      COALESCE(json_extract(target.value, '$.channel'), 's2s'),
      json_extract(target.value, '$.payloadJson'),
      'pending',
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM conversions c CROSS JOIN json_each(?) target
    WHERE c.conversion_id = ? AND c.audit_write_token = ?
    ON CONFLICT(conversion_id, target_index) DO NOTHING`,
    [MAX_POSTBACK_TARGETS, JSON.stringify(requests), conversionId, writeToken],
  );
}

/** 归因 upsert 语句；campaign/offer 是表 NOT NULL 字段，缺失则跳过归因（不伪造）。 */
export function attributionUpsertStatement(
  db: D1Database,
  rec: ConversionRecord,
  acceptedStatus?: string,
): D1PreparedStatement {
  const conflict = attributionConflict(rec);
  return prepareStmt(
    db,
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
    [rec.conversionId, acceptedStatus ?? null, acceptedStatus ?? null, ...conflict.bindings],
  );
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
 * #633 日桶政策（单行单桶最小可行）：
 *   - total_used 对每笔新 counted 转化必增；同一民事日直接 +1（O(1)）。
 *   - 日桶切换只在 D1 语句执行边界按已提交行判断：
 *     · 转化日 == 请求构建时"今天" → 可切换（单调不回退，正向跨日）；
 *     · 转化日 > "今天"（未来） → 仅在当前桶不是今天时前向预填，绝不挤掉今天已用桶；
 *     · 转化日 < "今天"（迟到） → 不切换（迟到只增总计数，杜绝 #633 回滚当日计数）。
 *   - 切换时 day_used 由同一语句内当日窗口聚合重算（计入先前已登记的未来日事实）。
 *   残余边界：今天桶已占时先登记的未来日事实，事件日 00:00–下一次对账/当日首笔写入按 0 计（需
 *   按日计数表扩展解决，见模块交接；本候选保留为缺项）。历史残留由每日对账自愈。
 * @returns 无 Offer（含 offer 行不存在）时返回 null，跳过该 batch 语句，交对账兜底。
 */
export async function offerCapacityCounterStatements(
  db: D1Database,
  rec: ConversionRecord,
  writeToken?: string,
): Promise<D1PreparedStatement[] | null> {
  if (!rec.offerId) return null;
  // 读 Offer 时区以计算转化所在民事日；Offer 不存在则跳过（对账兜底，不伪造计数）。
  const offer = await queryOne<{ conversion_timezone: string | null }>(
    db,
    "SELECT conversion_timezone FROM offers WHERE id = ?",
    [rec.offerId],
  );
  if (!offer) return null;
  const createdAtMs =
    rec.createdAt && Number.isFinite(Date.parse(rec.createdAt)) ? Date.parse(rec.createdAt) : Date.now();
  const timezone = offer.conversion_timezone || "UTC";
  const window = offerCapacityDay(timezone, createdAtMs);
  const dayKey = window.localDate;
  const buildDayKey = offerCapacityDay(timezone, Date.now()).localDate;
  const today = dayKey === buildDayKey ? 1 : 0;
  const updatedAt = new Date(createdAtMs).toISOString();
  // 通过本批唯一 audit_write_token 精准判定转化写入，避免前序 outbox 冲突重置 SQLite changes() 导致漏计。
  const totalsGuard = writeToken ? "c.audit_write_token = ?" : "changes() > 0";
  const totalsGuardBindings = writeToken ? [writeToken] : [];
  const switchGuard = writeToken
    ? "EXISTS (SELECT 1 FROM conversions c WHERE c.conversion_id = ? AND c.audit_write_token = ? AND c.outbound_version = 0 AND c.capacity_counted = 1)"
    : "changes() > 0";
  const switchGuardBindings = writeToken ? [rec.conversionId, writeToken] : [];
  // 语句 1：总计数 +1；同一民事日顺带 O(1) 累加 day_used（不触发聚合）。
  const totals = prepareStmt(
    db,
    `INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
      SELECT c.offer_id, 1, ?, 1, ?
      FROM conversions c
      WHERE c.conversion_id = ? AND c.offer_id IS NOT NULL AND ${totalsGuard}
        AND c.outbound_version = 0 AND c.capacity_counted = 1
      ON CONFLICT(offer_id) DO UPDATE SET
        total_used = offer_capacity_counters.total_used + 1,
        day_used = CASE WHEN offer_capacity_counters.day_key = excluded.day_key
                        THEN offer_capacity_counters.day_used + 1
                        ELSE offer_capacity_counters.day_used END,
        updated_at = CASE WHEN offer_capacity_counters.day_key = excluded.day_key
                          THEN excluded.updated_at
                          ELSE offer_capacity_counters.updated_at END`,
    [dayKey, updatedAt, rec.conversionId, ...totalsGuardBindings],
  );
  // 语句 2：仅跨日切换时重算当日桶（执行边界比较已提交行；未来日不得挤占今天桶）。
  const switchDay = prepareStmt(
    db,
    `UPDATE offer_capacity_counters
       SET day_key = ?,
           day_used = (SELECT COUNT(*) FROM conversions c2
                       WHERE c2.offer_id = ? AND c2.capacity_counted = 1
                         AND c2.created_at >= ? AND c2.created_at < ?),
           updated_at = ?
       WHERE offer_id = ? AND ${switchGuard} AND (
         (? = 1 AND (day_key IS NULL OR (day_key <> ? AND ? >= day_key)))
         OR (? = 0 AND ? > ? AND (day_key IS NULL OR (day_key <> ? AND day_key <> ? AND ? >= day_key)))
       )`,
    [
      dayKey,
      rec.offerId,
      window.since,
      window.until,
      updatedAt,
      rec.offerId,
      ...switchGuardBindings,
      today,
      dayKey,
      dayKey,
      today,
      dayKey,
      buildDayKey,
      buildDayKey,
      dayKey,
      dayKey,
    ],
  );
  return [totals, switchDay];
}

/** 原子提交转化批：执行 → 首行为 changes、末行 persisted 读取（含冲突抛错）、归因取末二行变化数。 */
async function commitConversionStatements(
  db: D1Database,
  statements: D1PreparedStatement[],
): Promise<{
  changes: number;
  attributionChanges: number;
  persisted: { outbound_version?: number; conversion_type?: string | null; attribution_conflict?: number } | undefined;
}> {
  const batch = await executeBatch(db, statements);
  const changes = Number(batch[0]?.meta?.changes ?? 0) > 0 ? 1 : 0;
  const persisted = batch.at(-1)?.results?.[0] as
    { outbound_version?: number; conversion_type?: string | null; attribution_conflict?: number } | undefined;
  if (persisted?.attribution_conflict) throw new AttributionConflictError();
  return { changes, attributionChanges: Number(batch.at(-2)?.meta?.changes ?? 0), persisted };
}

export interface ConversionWriteOptions {
  /** 为 true 时跳过向 conversion_context_jobs 写入待拉取任务（用于 CLICK_RAW_CONTEXT_MODE=off 或无 DO 绑定场景）。 */
  skipContextJob?: boolean;
}

/** 共通后置推送语句：outbox → 物化容量计数 → 上下文任务（原子批内顺序固定）。 */
async function pushShippedConversionStatements(
  db: D1Database,
  scoped: ConversionRecord,
  statements: D1PreparedStatement[],
  outboxRequests: ConversionOutboxRequest[],
  writeToken: string,
  options?: ConversionWriteOptions,
): Promise<void> {
  if (outboxRequests.length) {
    statements.push(conversionOutboxStatement(db, scoped.conversionId, outboxRequests, writeToken));
  }
  // #379：物化容量计数与转化写入同一 D1 batch，原子提交（写失败整体回滚）。
  const capacityCounters = await offerCapacityCounterStatements(db, scoped, writeToken);
  if (capacityCounters) statements.push(...capacityCounters);
  if (!options?.skipContextJob) {
    statements.push(conversionContextJobStatement(db, scoped.conversionId));
  }
}

/** Conversion, immutable attribution and outbox commit atomically. */
export async function writeConversion(
  db: D1Database,
  rec: ConversionRecord,
  outboxRequests: ConversionOutboxRequest[] = [],
  conversionTypes: ConversionType[] = [],
  options?: ConversionWriteOptions,
): Promise<WriteResult> {
  const scoped = scopedRecord(rec);
  const writeToken = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [conversionInsertStatement(db, scoped, conversionTypes, writeToken)];
  await pushShippedConversionStatements(db, scoped, statements, outboxRequests, writeToken, options);
  statements.push(attributionUpsertStatement(db, scoped), persistedStatement(db, scoped));
  const committed = await commitConversionStatements(db, statements);
  return {
    inserted: committed.changes === 1,
    changes: committed.changes,
    attribution: committed.attributionChanges ? "updated" : "skipped",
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
  writeToken: string = crypto.randomUUID(),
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
  // #1188 F9：未出现字段在 UPDATE 分支保留旧值；WHERE 变更检测也只比较本次出现的字段，
  // 否则状态-only/精确重放会被缺省值误判为变化（额外 bump outbound_version 并重发 outbox）。
  const flag = (field: keyof ConversionFieldPresence): number => (rec.present?.[field] === false ? 0 : 1);
  const writeRevenue = flag("revenue");
  const writePayout = flag("payout");
  const writeCost = flag("cost");
  const writeCurrency = flag("currency");
  const writeRevenueAccount = flag("revenueAccount");
  const writePayoutAccount = flag("payoutAccount");
  const writeIsUnique = flag("isUnique");
  const statement = prepareStmt(
    db,
    `INSERT INTO conversions
        (conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
         status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type, created_at, capacity_counted, audit_source, click_datetime, audit_write_token,
         account_currency, revenue_account, payout_account, network_scope,
         country, device, os, browser, sub_id_1, sub_id_2, sub_id_3, sub_id_4, sub_id_5, mobile_operator, site)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?, 'postback', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT (${conflict.sql})
       ON CONFLICT(conversion_id) DO UPDATE SET
         click_id = conversions.click_id,
         campaign_id = COALESCE(NULLIF(conversions.campaign_id, ''), excluded.campaign_id),
         offer_id = COALESCE(NULLIF(conversions.offer_id, ''), excluded.offer_id),
         flow_id = COALESCE(NULLIF(conversions.flow_id, ''), excluded.flow_id),
         landing_id = COALESCE(NULLIF(conversions.landing_id, ''), excluded.landing_id),
         source_id = COALESCE(NULLIF(conversions.source_id, ''), excluded.source_id),
         country = COALESCE(NULLIF(conversions.country, ''), excluded.country),
         device = COALESCE(NULLIF(conversions.device, ''), excluded.device),
         os = COALESCE(NULLIF(conversions.os, ''), excluded.os),
         browser = COALESCE(NULLIF(conversions.browser, ''), excluded.browser),
         sub_id_1 = COALESCE(NULLIF(conversions.sub_id_1, ''), excluded.sub_id_1),
         sub_id_2 = COALESCE(NULLIF(conversions.sub_id_2, ''), excluded.sub_id_2),
         sub_id_3 = COALESCE(NULLIF(conversions.sub_id_3, ''), excluded.sub_id_3),
         sub_id_4 = COALESCE(NULLIF(conversions.sub_id_4, ''), excluded.sub_id_4),
         sub_id_5 = COALESCE(NULLIF(conversions.sub_id_5, ''), excluded.sub_id_5),
         mobile_operator = COALESCE(NULLIF(conversions.mobile_operator, ''), excluded.mobile_operator),
         site = COALESCE(NULLIF(conversions.site, ''), excluded.site),
         status = excluded.status,
         status_raw = excluded.status_raw,
         audit_source = 'postback',
         audit_write_token = excluded.audit_write_token,
         click_datetime = COALESCE(conversions.click_datetime, excluded.click_datetime),
         revenue = CASE WHEN ? THEN excluded.revenue ELSE conversions.revenue END,
         payout = CASE WHEN ? THEN excluded.payout ELSE conversions.payout END,
         cost = CASE WHEN ? THEN excluded.cost ELSE conversions.cost END,
         currency = CASE WHEN ? THEN excluded.currency ELSE conversions.currency END,
         account_currency = excluded.account_currency,
         revenue_account = CASE WHEN ? THEN excluded.revenue_account ELSE conversions.revenue_account END,
         payout_account = CASE WHEN ? THEN excluded.payout_account ELSE conversions.payout_account END,
         network_scope = COALESCE(conversions.network_scope, excluded.network_scope),
         is_unique = CASE WHEN ? THEN excluded.is_unique ELSE conversions.is_unique END,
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
          OR (? = 1 AND conversions.revenue IS NOT excluded.revenue)
          OR (? = 1 AND conversions.payout IS NOT excluded.payout)
          OR (? = 1 AND conversions.cost IS NOT excluded.cost)
          OR (? = 1 AND conversions.currency IS NOT excluded.currency)
          OR conversions.account_currency IS NOT excluded.account_currency
          OR (? = 1 AND conversions.revenue_account IS NOT excluded.revenue_account)
          OR (? = 1 AND conversions.payout_account IS NOT excluded.payout_account)
          OR (? = 1 AND conversions.is_unique IS NOT excluded.is_unique)
          OR conversions.conversion_type IS NOT excluded.conversion_type
          OR (? IS NOT NULL AND conversions.created_at IS NOT excluded.created_at))
         AND ${transition.sql}`,
    [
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
      writeToken,
      rec.accountCurrency ?? null,
      rec.revenueAccount ?? null,
      rec.payoutAccount ?? null,
      rec.networkScope ?? null,
      rec.country ?? null,
      rec.device ?? null,
      rec.os ?? null,
      rec.browser ?? null,
      rec.subId1 ?? null,
      rec.subId2 ?? null,
      rec.subId3 ?? null,
      rec.subId4 ?? null,
      rec.subId5 ?? null,
      rec.mobileOperator ?? null,
      rec.site ?? null,
      ...conflict.bindings,
      writeRevenue,
      writePayout,
      writeCost,
      writeCurrency,
      writeRevenueAccount,
      writePayoutAccount,
      writeIsUnique,
      capacityEffect,
      createdAt,
      writeRevenue,
      writePayout,
      writeCost,
      writeCurrency,
      writeRevenueAccount,
      writePayoutAccount,
      writeIsUnique,
      createdAt,
      ...transition.bindings,
    ],
  );
  return statement;
}

/** Keitaro postback semantics: same tid updates changed values; an exact replay is a no-op. */
export async function writePostbackConversion(
  db: D1Database,
  rec: ConversionRecord,
  outboxRequests: ConversionOutboxRequest[] = [],
  conversionTypes: ConversionType[] = [],
  options?: ConversionWriteOptions,
): Promise<PostbackWriteResult> {
  const scoped = scopedRecord(rec);
  const writeToken = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    postbackConversionUpsertStatement(db, scoped, conversionTypes, writeToken),
  ];
  await pushShippedConversionStatements(db, scoped, statements, outboxRequests, writeToken, options);
  const acceptedStatus = conversionTypes.some((type) => type.id === scoped.status)
    ? scoped.status!
    : normalizeStatus(scoped.status).conversion_type;
  const attribution = attributionUpsertStatement(db, scoped, acceptedStatus);
  if (attribution) statements.push(attribution);
  statements.push(persistedStatement(db, scoped));

  const committed = await commitConversionStatements(db, statements);
  const currentStatus = committed.persisted?.conversion_type ?? null;
  const transitionRejected =
    committed.changes === 0 &&
    currentStatus !== (scoped.status ?? "") &&
    !isLegalTransition(conversionTypes, currentStatus, scoped.status ?? "");
  const version = committed.persisted?.outbound_version ?? null;
  const result: PostbackWriteResult = {
    inserted: committed.changes === 1 && version === 0,
    changes: committed.changes,
    attribution: "skipped",
    transitionRejected,
    currentStatus,
  };
  return {
    ...result,
    attribution: !transitionRejected && committed.attributionChanges ? "updated" : "skipped",
  };
}
