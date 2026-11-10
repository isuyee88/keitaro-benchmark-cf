// clicks.ts —— G6 点击明细读模型（只读，AE 明细查询）。
// 列布局见 src/lib/ae.ts：index1=campaignId，blob1=clickId，blob2=offerId，…
// 只暴露白名单字段（AE 无 IP/PII 槽位；未知列一律不查）。
// 分页两种模式（#35）：
// - 默认（无 sort）：复合游标 (before timestamp, beforeId clickId) → timestamp DESC, blob1 DESC。
//   只用 timestamp 做游标会在同一秒 >1 行时漏行（timestamp 精度到秒）；clickId 兜底同秒并列。
// - 排序（sort=白名单键）：LIMIT+OFFSET 分页 + until 上界冻结窗口；ORDER BY 白名单列 + 同方向
//   (timestamp, blob1) 兜底成全序。AE SQL 官方文档：ORDER BY 需配 LIMIT（AENG 数据集豁免）、
//   OFFSET 为非负整数字面量、不支持 NULLS FIRST/LAST（developers.cloudflare.com/analytics/sql-api）。
// 一次多取 1 行判断还有没有下一页。
import { CLICK_AE_DATASETS, clickAeTable, type ClickAeDataset } from "./ae-dataset";

export interface ClickDetailRow {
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
}

export interface ClickQuery {
  sql: string;
  params: Record<string, string>;
}

// #35 服务端排序白名单：API sort key → AE 列。与 SELECT 白名单同源（未知列一律拒绝），
// 排序方向只允许 asc/desc；拼 SQL 前必须经此映射，禁止把用户输入带进 ORDER BY。
export const CLICK_SORT_COLUMNS = {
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
  isBot: "blob10",
  isUnique: "double1",
} as const;
export type ClickSortKey = keyof typeof CLICK_SORT_COLUMNS;

export interface ClickDetailOptions {
  sinceISO: string;
  beforeISO?: string;
  beforeId?: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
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

export function clickDetailQuery(o: ClickDetailOptions): ClickQuery {
  const where = ["timestamp >= $since"];
  const params: Record<string, string> = { since: o.sinceISO };
  if (o.untilISO) {
    // #118：统一左闭右开（[since, until)）。此前 `<=` 闭区间在 #53 日界语义下会把恰落上界
    // 整点的 click 计入本窗口，而 D1 转化链 `created_at < until` 排除——同刻对账差 1 行。
    // 报表链（src/lib/report.ts）同为 `< $until`，口径一致。
    where.push("timestamp < $until");
    params.until = o.untilISO;
  }
  if (o.beforeISO && o.beforeId) {
    where.push("(timestamp < $before OR (timestamp = $before AND blob1 < $beforeId))");
    params.before = o.beforeISO;
    params.beforeId = o.beforeId;
  } else if (o.beforeISO) {
    where.push("timestamp < $before");
    params.before = o.beforeISO;
  }
  if (o.campaignId) {
    where.push("index1 = $campaign");
    params.campaign = o.campaignId;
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
  double1    AS isUnique
FROM ${clickAeTable(o.dataset ?? CLICK_AE_DATASETS.production)}
WHERE ${where.join("\n  AND ")}
${orderBy}
LIMIT ${o.limit + 1}${offsetSql}`;
  return { sql, params };
}

export function mapClickRows(rows: Array<Record<string, unknown>>): ClickDetailRow[] {
  return rows.map((r) => ({
    ts: String(r.ts ?? ""),
    clickId: String(r.clickId ?? ""),
    campaignId: String(r.campaignId ?? ""),
    offerId: String(r.offerId ?? ""),
    flowId: r.flowId == null ? null : String(r.flowId),
    landingId: r.landingId == null ? null : String(r.landingId),
    sourceId: r.sourceId == null ? null : String(r.sourceId),
    subId: r.subId == null ? null : String(r.subId),
    country: r.country == null ? null : String(r.country),
    device: r.device == null ? null : String(r.device),
    os: r.os == null ? null : String(r.os),
    browser: r.browser == null ? null : String(r.browser),
    referrer: r.referrer == null ? null : String(r.referrer),
    cost: Number(r.cost) || 0,
    isBot: Number(r.isBot) === 1,
    isUnique: Number(r.isUnique) === 1,
  }));
}
