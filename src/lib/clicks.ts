import { CLICK_CONTEXT_MAX_BYTES, CLICK_FIELDS, OUTBOUND_ACTION_BY_CODE } from "../../shared/click-field-registry";
import { parseClickRequestContext, type ClickRequestContext } from "./click-request-context";
// clicks.ts —— G6 点击明细读模型（只读，AE 明细查询）。
// 列布局见 src/lib/ae.ts：index1=campaignId，blob1=clickId，blob2=offerId，…
// 只暴露版本化白名单字段；未知列一律不查，旧事件缺失扩展字段按空上下文返回。
// 分页两种模式（#35）：
// - 默认（无 sort）：复合游标 (before timestamp, beforeId clickId) → timestamp DESC, blob1 DESC。
//   只用 timestamp 做游标会在同一秒 >1 行时漏行（timestamp 精度到秒）；clickId 兜底同秒并列。
// - 排序（sort=白名单键）：LIMIT+OFFSET 分页 + until 上界冻结窗口；ORDER BY 白名单列 + 同方向
//   (timestamp, blob1) 兜底成全序。AE SQL 官方文档：ORDER BY 需配 LIMIT（AENG 数据集豁免）、
//   OFFSET 为非负整数字面量、不支持 NULLS FIRST/LAST（developers.cloudflare.com/analytics/sql-api）。
// 一次多取 1 行判断还有没有下一页。
import { BLOCKED_INDEX_EXCLUSION, CLICK_AE_DATASETS, clickAeTable, type ClickAeDataset } from "./ae-dataset";
import type { EntityRowLabels } from "./entity-labels";

import type { FilterRule } from "../../shared/table-filters";
import { clickFilterSql, type NetworkFilterMatch } from "./table-filters";

export interface ClickDetailRow {
  /** Current entity names, attached by the route after the AE page is mapped. */
  labels?: EntityRowLabels;
  requestContext: ClickRequestContext;
  context: Record<string, unknown>;
  subIds: string[];
  subId1: string;
  subId2: string;
  subId3: string;
  subId4: string;
  subId5: string;
  schemaVersion: number;
  ts: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  subId: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  referrer: string | null;
  cost: number;
  isBot: boolean;
  isUnique: boolean;
  httpStatus?: number;
  botScore?: number;
  workerMs?: number;
  outboundAction?: string;
}

export interface ClickQuery {
  sql: string;
  params: Record<string, string | number>;
}

// #35 服务端排序白名单：API sort key → AE 列。与 SELECT 白名单同源（未知列一律拒绝），
// 排序方向只允许 asc/desc；拼 SQL 前必须经此映射，禁止把用户输入带进 ORDER BY。
export const CLICK_SORT_COLUMNS = {
  subId1: "blob14",
  subId2: "blob15",
  subId3: "blob16",
  subId4: "blob17",
  subId5: "blob18",
  ts: "timestamp",
  clickId: "blob1",
  campaignId: "index1",
  offerId: "blob2",
  flowId: "blob3",
  landingId: "blob4",
  sourceId: "blob5",
  subId: "blob13",
  country: "blob6",
  device: "blob7",
  os: "blob8",
  browser: "blob9",
  referrer: "blob11",
  cost: "double2",
  workerMs: "double7",
  isBot: "blob10",
  isUnique: "double1",
} as const;
export type ClickSortKey = keyof typeof CLICK_SORT_COLUMNS;

export interface ClickDetailOptions {
  idSearch?: string;
  sinceISO: string;
  beforeISO?: string;
  beforeId?: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
  filters?: readonly FilterRule[];
  networkFilters?: readonly NetworkFilterMatch[];
  limit: number; // 已校验 1..200
  /** #35：排序列（白名单键）。给出即进入 OFFSET 分页模式（before 游标仅对固定 ts 排序有效）。 */
  sortCol?: ClickSortKey;
  sortDir?: "asc" | "desc";
  /** #35：OFFSET 分页偏移（已校验非负整数）。AE SQL 要求 OFFSET 为非负整数字面量。 */
  offset?: number;
  /** #35：排序模式的上界（ISO）。冻结窗口防翻页期间新数据插入造成 OFFSET 漂移。 */
  untilISO?: string;
  dataset?: ClickAeDataset;
}

/** [since, until) 左闭右开时间窗（#118：与 D1 转化链 created_at < until 口径一致）。 */
function windowClause(o: ClickDetailOptions, where: string[], params: Record<string, string | number>): void {
  where.push("timestamp >= $since");
  params.since = o.sinceISO;
  if (o.untilISO) {
    // #118：统一左闭右开（[since, until)）。此前 `<=` 闭区间在 #53 日界语义下会把恰落上界
    // 整点的 click 计入本窗口，而 D1 转化链 `created_at < until` 排除——同刻对账差 1 行。
    where.push("timestamp < $until");
    params.until = o.untilISO;
  }
}

/** 游标（beforeISO/beforeId）子句；id 存在时给 (ts, id) 字典序，否则仅时间上界。 */
function cursorClause(o: ClickDetailOptions, where: string[], params: Record<string, string | number>): void {
  if (o.beforeISO && o.beforeId) {
    where.push("(timestamp < $before OR (timestamp = $before AND blob1 < $beforeId))");
    params.before = o.beforeISO;
    params.beforeId = o.beforeId;
  } else if (o.beforeISO) {
    where.push("timestamp < $before");
    params.before = o.beforeISO;
  }
}

/** 固定列等值子句（campaign/offer/country/subId）；无 campaign → 名单拦截点击排除。 */
function fixedColumnClauses(o: ClickDetailOptions, where: string[], params: Record<string, string | number>): void {
  if (o.campaignId) {
    where.push("index1 = $campaign");
    params.campaign = o.campaignId;
  } else {
    // 名单拦截点击写 `<campaign>:blocked`；默认明细列表不展示，避免伪 Campaign 混入。
    where.push(BLOCKED_INDEX_EXCLUSION);
  }
  if (o.offerId) {
    where.push("blob2 = $offer");
    params.offer = o.offerId;
  }
  if (o.country) {
    where.push("blob6 = $country");
    params.country = o.country;
  }
  if (o.subId) {
    where.push("blob13 = $subId");
    params.subId = o.subId;
  }
}

export function clickDetailQuery(o: ClickDetailOptions): ClickQuery {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  windowClause(o, where, params);
  cursorClause(o, where, params);
  fixedColumnClauses(o, where, params);
  const compiled = clickFilterSql(o.filters ?? [], o.networkFilters);
  if (o.idSearch) {
    where.push("position(lower(blob1), lower($idSearch)) > 0");
    params.idSearch = o.idSearch;
  }
  where.push(...compiled.where);
  Object.assign(params, compiled.params);
  // #35：排序模式用白名单列 + 同方向 (timestamp, blob1) 兜底，构成全序（clickId 唯一），
  // OFFSET 翻页在不重不漏的前提下结果稳定；AE SQL 不支持 NULLS FIRST/LAST，NULL 归组后仍由兜底键定序。
  const orderBy = o.sortCol
    ? `ORDER BY ${CLICK_SORT_COLUMNS[o.sortCol]} ${o.sortDir === "desc" ? "DESC" : "ASC"}, timestamp ${o.sortDir === "desc" ? "DESC" : "ASC"}, blob1 ${o.sortDir === "desc" ? "DESC" : "ASC"}`
    : "ORDER BY timestamp DESC, blob1 DESC";
  const offsetSql = o.sortCol && o.offset ? `\nOFFSET ${o.offset}` : "";
  const sql = `
SELECT
  timestamp  AS ts,
  blob1      AS clickId,
  index1     AS campaignId,
  blob2      AS offerId,
  blob3      AS flowId,
  blob4      AS landingId,
  blob5      AS sourceId,
  blob13     AS subId,
  blob6      AS country,
  blob7      AS device,
  blob8      AS os,
  blob9      AS browser,
  blob11     AS referrer,
  double2    AS cost,
  blob10     AS isBot,
  double1    AS isUnique,
  ${Object.entries(CLICK_FIELDS)
    .map(([key, value]) => `blob${value.slot} AS ${key}`)
    .join(",\n  ")},
  double7  AS workerMs,
  double8  AS schemaVersion,
  double11 AS httpStatus,
  double12 AS botScore,
  double13 AS outboundActionCode
FROM ${clickAeTable(o.dataset ?? CLICK_AE_DATASETS.production)}
WHERE ${where.join("\n  AND ")}
${orderBy}
LIMIT ${o.limit + 1}${offsetSql}`;
  return { sql, params };
}

/** 空 → 空串；否则 String（去字段级 ?? 的复杂度计数）。 */
const s = (v: unknown): string => (v == null ? "" : String(v));
/** 空 → null；否则 String（可空字段）。 */
const opt = (v: unknown): string | null => (v == null ? null : String(v));

function storedSubId(r: Record<string, unknown>, stored: unknown, index: number): string {
  const direct = r[`subId${index + 1}`];
  return s(direct) || (Array.isArray(stored) ? s(stored[index]) : "");
}

function resolveBotScore(r: Record<string, unknown>, requestContext: Record<string, unknown>): number | undefined {
  const raw = r.botScore;
  if (raw != null && Number.isFinite(Number(raw)) && Number(raw) > 0) return Number(raw);
  return typeof requestContext.bot_score === "number" ? requestContext.bot_score : undefined;
}

function resolveOutboundAction(r: Record<string, unknown>, context: Record<string, unknown>): string | undefined {
  return (
    OUTBOUND_ACTION_BY_CODE[Number(r.outboundActionCode)] ??
    (typeof context.outboundAction === "string" ? context.outboundAction : undefined)
  );
}

export function mapClickRows(rows: Array<Record<string, unknown>>): ClickDetailRow[] {
  return rows.map((r) => {
    const context = parseContext(r.context);
    const requestContext = parseClickRequestContext(r.requestContext);
    const httpStatus = Number(r.httpStatus) || undefined;
    const rawWorkerMs = r.workerMs != null ? Number(r.workerMs) : NaN;
    // #1091 缓解：double7 存在即展示（0 表示 <1ms 超快路径），不再空白；仅缺失(null/NaN)→undefined→“—”
    const workerMs = Number.isFinite(rawWorkerMs) ? Math.round(rawWorkerMs) : undefined;
    const botScore = resolveBotScore(r, requestContext);
    const outboundAction = resolveOutboundAction(r, context);
    const storedSubIds = context.subIds;
    const row: ClickDetailRow = {
      requestContext,
      context,
      subIds: Array.from({ length: 10 }, (_, i) => storedSubId(r, storedSubIds, i)),
      subId1: s(r.subId1),
      subId2: s(r.subId2),
      subId3: s(r.subId3),
      subId4: s(r.subId4),
      subId5: s(r.subId5),
      schemaVersion: Number(r.schemaVersion) || 1,
      ts: s(r.ts),
      clickId: s(r.clickId),
      campaignId: s(r.campaignId),
      offerId: s(r.offerId),
      flowId: opt(r.flowId),
      landingId: opt(r.landingId),
      sourceId: opt(r.sourceId),
      subId: opt(r.subId),
      country: opt(r.country),
      device: opt(r.device),
      os: opt(r.os),
      browser: opt(r.browser),
      referrer: opt(r.referrer),
      cost: Number(r.cost) || 0,
      isBot: Number(r.isBot) === 1,
      isUnique: Number(r.isUnique) === 1,
    };
    if (httpStatus !== undefined) row.httpStatus = httpStatus;
    if (botScore !== undefined) row.botScore = botScore;
    if (workerMs !== undefined) row.workerMs = workerMs;
    if (outboundAction !== undefined) row.outboundAction = outboundAction;
    return row;
  });
}

function parseContext(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).byteLength > CLICK_CONTEXT_MAX_BYTES) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
