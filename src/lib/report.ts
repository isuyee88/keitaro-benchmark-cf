// report.ts —— M3.3 AE 报表读引擎：单条 campaign 加权 SQL 模板。
// 数据源：Workers Analytics Engine `events.analyticsEngine."keitaro_click_events"`。
// 关键口径（实测 + docs/m3-plan.md）：刻意用 **Analytics SQL API 方言**（Workers binding
// 所用），而非 CE/原生 AE SQL API 方言。两者差异是本次修复根因：
//   - Analytics SQL API 对 COUNT/SUM/AVG 自动套采样权重，**无 `_sample_interval` 列**
//     （原生 AE SQL API 才有，用于手写加权）。
//   - 本方言 `COUNT()` 为 **0 参**（`COUNT(*)` 报 "COUNT() function must have 0
//     arguments: 1"），行数用 `COUNT()` 即自动加权。
//   - 唯一访客用 double1=isUnique，`SUM(double1)`（自动加权）。
// Workers binding 自动带账户 scope，故 SQL **不得含 accountTag**（否则 422）。
// index1=campaignId，blob2=offerId，blob3=flowId，blob4=landingId，blob5=sourceId，
// blob6=country，blob7=device，blob8=os，blob9=browser，blob10=is_bot。
// AnalyticsSQLBinding 为 worker-configuration.d.ts 的内建全局类型，勿从 ./types 引入。
import type { RumVitalsMetrics } from "../../shared/rum-contract";
import type { PlacementBehaviorMetrics } from "./placement-behavior-report";
import { BLOCKED_INDEX_EXCLUSION, CLICK_AE_DATASETS, clickAeTable, type ClickAeDataset } from "./ae-dataset";
import { utcOffsetMs } from "./time";

export interface ReportRow extends RumVitalsMetrics, PlacementBehaviorMetrics {
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  subId: string | null;
  // #对标 sub_id_N 维度：AE 侧 subIds 1-5（blob14-18）分组值。
  subId1?: string | null;
  subId2?: string | null;
  subId3?: string | null;
  subId4?: string | null;
  subId5?: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  clicks: number; // 加权点击数（SUM _sample_interval）
  uniques: number; // 加权唯一访客（SUM _sample_interval * double1）
  streamUniques?: number; // #347 stream 层唯一（d5），缺省=该层未判定，不伪造 0
  globalUniques?: number; // #347 global 层唯一（d6），缺省=该层不可用/未判定
  bots?: number; // 机器人点击数（blob10=is_bot，加权）
  cost?: number; // AE 点击成本（double2，按点击时解析的 campaign/参数成本写入）。
  sales?: number;
  leads?: number;
  rejected?: number;
  cpc?: number;
  conversions?: number; // 已确认转化（D1 approved；metrics=1 时返回）
  // #65 TTB：time-to-bridge 平均值（ms；double7>0 采样，0=TTB_ABSENT 不计均）。
  // 口径变更（2026-11-26）：四条写 AE 的点击路径（主 302/direct/action/v2-independent）都写
  // d7 = 生成首跳响应前的 worker 耗时（此前只有 flow-v2 分支写，主 302 恒 0）。
  // show_404/do_nothing 不写 AE 故无样本。跨该日期的均值不可直接对比。
  ttbAvg?: number;
  revenue?: number; // 已确认收入（D1 approved）
  payout?: number; // 已确认 payout（D1 approved）
  // #491 per-status 收入（D1 conversions，按 status/conversion_type 口径，与 sales/leads/rejected 计数同源）。
  revenueSale?: number;
  revenueLead?: number;
  revenueRejected?: number;
  revenueTrash?: number;
  // #1189 续费口径：rebill 独立计数与收入分桶（硬编码 conversion_type='rebill'，不依赖设置是否启用）。
  rebills?: number;
  revenueRebill?: number;
  profit?: number; // revenue - cost（已确认）
  cr?: number; // conversions / clicks
  epc?: number; // revenue / clicks
  roi?: number; // profit / cost（cost=0 时为 0）
  bucket?: string; // G7b：时间桶起点（仅 bucket 查询返回）
}

export interface ReportQuery {
  sql: string;
  params: Record<string, string | number>;
}

// M3.3 单条 campaign 报表：按 offer 聚合 + 去重唯一（Analytics SQL 自动加权）。
export function campaignReportQuery(
  campaignId: string,
  sinceISO: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): ReportQuery {
  const sql = `
SELECT
  index1 AS campaignId,
  blob2 AS offerId,
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost
FROM ${clickAeTable(dataset)}
WHERE index1 = $campaign
  AND timestamp >= $since
GROUP BY index1, blob2
ORDER BY clicks DESC
LIMIT 100`;
  return { sql, params: { campaign: campaignId, since: sinceISO } };
}

// M3.5 报表维度定价：按任意单值维度聚合（offer/campaign/flow/landing/source/country/device/os/browser）。
export function dimensionReportQuery(
  dimension: Dim,
  sinceISO: string,
  campaignId?: string,
  opts?: GroupQueryOptions,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): ReportQuery {
  const col = DIM_COL[dimension]; // 列名已在枚举白名单内，防注入
  const where = ["timestamp >= $since"];
  const params: Record<string, string> = { since: sinceISO };
  if (campaignId) {
    where.push("index1 = $campaign");
    params.campaign = campaignId;
  } else {
    where.push(BLOCKED_INDEX_EXCLUSION);
  }
  const sql = `
SELECT
  ${col},
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost,
  SUM(double5)          AS streamUniques,
  SUM(double6)          AS globalUniques,
  SUM(CASE WHEN blob10 = '1' THEN 1 ELSE 0 END) AS bots,
  AVG(CASE WHEN double7 > 0 THEN double7 END) AS ttbAvg
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY ${col}
ORDER BY clicks DESC, ${col}
LIMIT ${opts ? (opts.limit ?? 2000) + 1 : 200}${opts?.offset ? "\nOFFSET " + opts.offset : ""}`;
  return { sql, params };
}

/** M5 范围查询（AE 侧）：[from, until) 的单维度聚合，供「今天」实时段与 D1 历史段拼接。 */
export function dimensionRangeQuery(
  dimension: Dim,
  fromISO: string,
  toISO: string,
  campaignId?: string,
  opts?: GroupQueryOptions,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): ReportQuery {
  const col = DIM_COL[dimension];
  const sql = `
SELECT
  ${col},
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost,
  SUM(double5)          AS streamUniques,
  SUM(double6)          AS globalUniques,
  SUM(CASE WHEN blob10 = '1' THEN 1 ELSE 0 END) AS bots,
  AVG(CASE WHEN double7 > 0 THEN double7 END) AS ttbAvg
FROM ${clickAeTable(dataset)}
WHERE timestamp >= $from
  AND timestamp < $until${campaignId ? "\n  AND index1 = $campaign" : `\n  AND ${BLOCKED_INDEX_EXCLUSION}`}
GROUP BY ${col}
ORDER BY clicks DESC, ${col}
LIMIT ${opts ? (opts.limit ?? 2000) + 1 : 200}${opts?.offset ? "\nOFFSET " + opts.offset : ""}`;
  return { sql, params: { from: fromISO, until: toISO, ...(campaignId ? { campaign: campaignId } : {}) } };
}

export type Bucket = "hour" | "day" | "month" | "weekday";
export const BUCKETS: Bucket[] = ["hour", "day", "month", "weekday"];

/**
 * Validate an IANA timezone name via Intl and return its integer UTC offset in minutes at `atMs`.
 * Returns 0 (UTC) when `tzIana` is omitted, `"UTC"`, or invalid — never interpolates raw `tzIana` into SQL.
 */
export function reportTimezoneOffsetMinutes(tzIana?: string, atMs = Date.now()): number {
  const trimmed = tzIana?.trim();
  if (!trimmed || trimmed.toUpperCase() === "UTC" || trimmed === "Etc/UTC" || trimmed === "GMT") return 0;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format(0);
  } catch {
    return 0;
  }
  return Math.round(utcOffsetMs(trimmed, atMs) / 60_000);
}

/**
 * AE SQL timestamp expression shifted by validated `tzIana` offset.
 * Only integer minutes/hours derived from Intl are emitted — zero user-string interpolation.
 */
export function aeShiftedTimestamp(tzIana?: string, atMs = Date.now()): string {
  const offsetMinutes = reportTimezoneOffsetMinutes(tzIana, atMs);
  if (offsetMinutes === 0) return "timestamp";
  if (offsetMinutes % 60 === 0) {
    const hours = offsetMinutes / 60;
    return `(timestamp + INTERVAL '${hours}' HOUR)`;
  }
  return `(timestamp + INTERVAL '${offsetMinutes}' MINUTE)`;
}

/**
 * Parameterized AE SQL bucket expression aligned to `reportTimezone`.
 * Emits local calendar bucket strings (`YYYY-MM-DD HH:MM:SS` / `YYYY-MM-01 00:00:00` / `1..7`) matching D1 shifted buckets.
 */
export function shiftedBucketExpr(bucket: Bucket, tzIana?: string, atMs = Date.now()): string {
  const ts = aeShiftedTimestamp(tzIana, atMs);
  switch (bucket) {
    case "hour":
      return `toStartOfInterval(${ts}, INTERVAL '1' HOUR)`;
    case "day":
      return `toStartOfInterval(${ts}, INTERVAL '1' DAY)`;
    case "month":
      return `toStartOfMonth(${ts})`;
    case "weekday":
      return `toDayOfWeek(${ts})`;
  }
}

/** Parameterized AE SQL expression for `TimeDim` (`year | month | week | weekday | day | hour`). */
export function shiftedTimeDimExpr(dim: TimeDim, tzIana?: string, atMs = Date.now()): string {
  const ts = aeShiftedTimestamp(tzIana, atMs);
  switch (dim) {
    case "year":
      return `toYear(${ts})`;
    case "month":
      return `toStartOfMonth(${ts})`;
    case "week":
      return `toStartOfWeek(${ts})`;
    case "weekday":
      return `toDayOfWeek(${ts})`;
    case "day":
      return `toStartOfInterval(${ts}, INTERVAL '1' DAY)`;
    case "hour":
      return `toStartOfInterval(${ts}, INTERVAL '1' HOUR)`;
  }
}

// G7 汇总：点击侧走 AE 加权口径（与维度报表一致）；转化侧走 D1 conversions（转化只进 D1）。
export function summaryClicksQuery(
  sinceISO: string,
  untilISO?: string,
  campaignId?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  offerId?: string,
): ReportQuery {
  const where = ["timestamp >= $since"];
  const params: Record<string, string> = { since: sinceISO };
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  if (campaignId) {
    where.push("index1 = $campaign");
    params.campaign = campaignId;
  }
  // #1185 D4 F4：offer 作用域成本按 blob2（AE offerId）过滤；未指定 campaign 时仍排除名单拦截点击。
  if (offerId) {
    where.push("blob2 = $offer");
    params.offer = offerId;
  }
  if (!campaignId) where.push(BLOCKED_INDEX_EXCLUSION);
  const sql = `
SELECT
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost,
  AVG(CASE WHEN double7 > 0 THEN double7 END) AS ttbAvg
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}`;
  return { sql, params };
}

// D1 位置参数（?），与 AE 的命名参数分开维护。
// 注意 #1189：本模板保持「无配置回落」口径且不引用 conversion_type，以便继续走
// idx_conversions_created_status_amounts 覆盖索引（indexes.test.ts 守卫）；rebills/revenue_rebill
// 归入 conversionsSummarySql（生产路径，DOMAIN_CONFIG_CACHE 存在时）与 report-metrics.ts。
export const SUMMARY_CONVERSIONS_SQL = `
SELECT
  COUNT(*)                                                        AS total,
  SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END)            AS conversions,
  SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END)            AS rejected,
  COALESCE(SUM(CASE WHEN status = 'approved' THEN revenue ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN status = 'approved' THEN payout  ELSE 0 END), 0) AS payout
FROM conversions
WHERE created_at >= ?`;

// #49 口径开关：includeInConversions / includeInRevenue 接入汇总。
// conversion_type 按 runtime 设置的类型 id 归一（postback 已做），CASE 分支只由
// 服务端设置数据拼接（id 在 PUT 时已过 zod max(64) 白名单，不拼自由字符串）。
// 注意：新 CASE 引用 conversion_type 列，不走 idx_conversions_created_status_amounts
// 覆盖索引（回表读 conversion_type）；汇总查询限定 since 范围，实测走范围扫描可接受。
export interface MetricConversionType {
  id: string;
  includeInConversions: boolean;
  includeInRevenue: boolean;
}
export function conversionMetricConditions(types?: MetricConversionType[]): { conversions: string; revenue: string } {
  const condition = (field: "includeInConversions" | "includeInRevenue") => {
    if (types === undefined) return "status = 'approved'";
    const enabled = types.filter((type) => type[field]).map((type) => `'${type.id.replace(/'/g, "''")}'`);
    return enabled.length ? `conversion_type IN (${enabled.join(", ")})` : "0 = 1";
  };
  return { conversions: condition("includeInConversions"), revenue: condition("includeInRevenue") };
}
export function sanitizeAccountCurrency(accountCurrency: string | undefined): string {
  const normalized = (accountCurrency ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(normalized) ? normalized : "USD";
}

export function conversionsSummarySql(
  types: Array<{ id: string; includeInConversions: boolean; includeInRevenue: boolean }>,
  withUntil = false,
  accountCurrency = "USD",
): string {
  const { conversions: convCase, revenue: revCase } = conversionMetricConditions(types);
  const safeAcct = sanitizeAccountCurrency(accountCurrency);
  return `
SELECT
  COUNT(*)                                                        AS total,
  SUM(CASE WHEN ${convCase} THEN 1 ELSE 0 END)                    AS conversions,
  SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END)            AS rejected,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN 1 ELSE 0 END) AS rebills,
  COALESCE(SUM(CASE WHEN ${revCase} THEN COALESCE(revenue_account, revenue) ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revCase} THEN COALESCE(payout_account, payout) ELSE 0 END), 0) AS payout,
  COALESCE(SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN COALESCE(revenue_account, revenue) ELSE 0 END), 0) AS revenue_rebill,
  COALESCE(SUM(CASE WHEN ${revCase} AND revenue_account IS NULL AND UPPER(TRIM(COALESCE(currency, ''))) != '' AND UPPER(TRIM(COALESCE(currency, ''))) != UPPER(TRIM(COALESCE(NULLIF(account_currency, ''), '${safeAcct}'))) THEN 1 ELSE 0 END), 0) AS unconverted_count
FROM conversions
WHERE created_at >= ?${withUntil ? "\n  AND created_at < ?" : ""}`;
}

// G7b 全局时间序列：按时间桶聚合 clicks/uniques/cost（不按维度拆分，避免高基数行被 LIMIT 截断）。
// 时间函数只来自白名单映射；month/weekday 供 Trends 的 Months/Weekdays 视图。
export function timeSeriesReportQuery(
  sinceISO: string,
  bucket: Bucket,
  untilISO?: string,
  filters?: ReportFilters,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): ReportQuery {
  const params: Record<string, string> = { since: sinceISO };
  const where = ["timestamp >= $since", ...filterClause(filters, params), BLOCKED_INDEX_EXCLUSION];
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  const sql = `
SELECT
  ${shiftedBucketExpr(bucket, reportTimezone)} AS bucket,
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost,
  AVG(CASE WHEN double7 > 0 THEN double7 END) AS ttbAvg
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY bucket
ORDER BY bucket ASC
LIMIT 1000`;
  return { sql, params };
}

export type Dim =
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "subId"
  | "subId1"
  | "subId2"
  | "subId3"
  | "subId4"
  | "subId5"
  | "country"
  | "device"
  | "os"
  | "browser";
export const DIMS: Dim[] = [
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "subId",
  "subId1",
  "subId2",
  "subId3",
  "subId4",
  "subId5",
  "country",
  "device",
  "os",
  "browser",
];
// 维度 → AE blob 列白名单（禁拼接用户输入；只允许已知映射）
const DIM_COL: Record<Dim, string> = {
  campaignId: "index1",
  offerId: "blob2",
  flowId: "blob3",
  landingId: "blob4",
  sourceId: "blob5",
  subId: "blob13",
  subId1: "blob14",
  subId2: "blob15",
  subId3: "blob16",
  subId4: "blob17",
  subId5: "blob18",
  country: "blob6",
  device: "blob7",
  os: "blob8",
  browser: "blob9",
};

// #492 时间分组维度：从 timestamp 推导的日历桶（Create report 的 Grouping 目录，成本零新增额度）。
// 与 report-metrics.ts 的 D1 侧桶表达式同格式（AE 串 → D1 串需一致，视图按 values 合并）。
export type TimeDim = "year" | "month" | "week" | "weekday" | "day" | "hour";
export const TIME_DIMS: TimeDim[] = ["year", "month", "week", "weekday", "day", "hour"];
const TIME_DIM_EXPR: Record<TimeDim, string> = {
  // toStartOfWeek 默认 mode 0：以周日为一周起点（与 D1 侧 date(…, %w days) 同界）。
  year: "toYear(timestamp)",
  month: "toStartOfMonth(timestamp)",
  week: "toStartOfWeek(timestamp)",
  weekday: "toDayOfWeek(timestamp)",
  day: "toStartOfInterval(timestamp, INTERVAL '1' DAY)",
  hour: "toStartOfInterval(timestamp, INTERVAL '1' HOUR)",
};

/** 分组维度 = 实体/访问者维度 ∪ 时间桶维度。 */
export type GroupingDim = Dim | TimeDim;
export const GROUPING_DIMS: GroupingDim[] = [...DIMS, ...TIME_DIMS];

export function isGroupingDim(value: string): value is GroupingDim {
  return (DIMS as string[]).includes(value) || (TIME_DIMS as string[]).includes(value);
}

/** 分组维度 → AE 表达式（白名单：DIM_COL 或 TIME_DIM_EXPR），SELECT/GROUP BY 共用。 */
export function groupingDimExpr(dim: GroupingDim): string {
  return dim in TIME_DIM_EXPR ? TIME_DIM_EXPR[dim as TimeDim] : DIM_COL[dim as Dim];
}

/** Create report 的可选过滤条件（维度 → 精确匹配值）。列名走 DIM_COL 白名单。
 *  #170：值可带操作符前缀 `<op>:<value>`（op ∈ eq/neq/in/not_in；无前缀=eq，向后兼容）。
 *  多维度过滤天然 AND；模糊 contains 与聚合 HAVING（如 ROI<0）属后续设计，此处不臆造方言函数。 */
export type ReportFilters = Partial<Record<Dim, string>>;

const REPORT_OPS = new Set(["eq", "neq", "in", "not_in"]);

function splitFilterValue(raw: string): { op: string; value: string } {
  const idx = raw.indexOf(":");
  if (idx > 0) {
    const op = raw.slice(0, idx).toLowerCase();
    if (REPORT_OPS.has(op)) return { op, value: raw.slice(idx + 1) };
  }
  return { op: "eq", value: raw };
}

function filterClause(filters: ReportFilters | undefined, params: Record<string, string>): string[] {
  if (!filters) return [];
  const where: string[] = [];
  for (const [dim, raw] of Object.entries(filters)) {
    if (!raw) continue;
    const col = DIM_COL[dim as Dim];
    if (!col) continue; // 非白名单键直接忽略
    const { op, value } = splitFilterValue(raw);
    if (op === "in" || op === "not_in") {
      const list = value
        .split(",")
        .map((token) => token.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (list.length === 0) {
        where.push("0 = 1"); // 空集合：IN() 恒假 / NOT IN() 恒真，用常量表达
        continue;
      }
      const placeholders = list.map((item, index) => {
        const key = `f_${dim}_${index}`;
        params[key] = item;
        return `$${key}`;
      });
      where.push(`${col} ${op === "in" ? "IN" : "NOT IN"} (${placeholders.join(",")})`);
      continue;
    }
    params[`f_${dim}`] = value;
    where.push(op === "neq" ? `${col} != $f_${dim}` : `${col} = $f_${dim}`);
  }
  return where;
}

/** #36 分组分页参数：limit 为页大小（路由校验 1..2000，默认 500 保持旧行为），
 * offset 为分页偏移。两者均为非负整数字面量（AE SQL 要求 LIMIT/OFFSET 是字面量，不能走绑定参数）；
 * SQL 用 limit+1 探测 has_more，与点击明细（#35）同模式。 */
export interface GroupQueryOptions {
  limit?: number;
  offset?: number;
}

/** 多维度分组查询使用 Analytics Engine 物理列名/时间桶表达式；结果以 d0..dN 别名返回，
 * 由 mapGroupRows 按 dims 顺序映射（#492 时间维度与实体维度同构）。 */
export function groupedDimensionQuery(
  dims: GroupingDim[],
  sinceISO: string,
  filters?: ReportFilters,
  opts?: GroupQueryOptions,
  untilISO?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): ReportQuery {
  const params: Record<string, string> = { since: sinceISO };
  const where = ["timestamp >= $since", ...filterClause(filters, params), BLOCKED_INDEX_EXCLUSION];
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  // Cloudflare AE SQL rejects aliasing a physical column (index1/blobN) when GROUP BY / ORDER BY
  // references that alias; keep physical column names bare while aliasing time-bucket expressions.
  const select = dims
    .map((d, index) =>
      d in TIME_DIM_EXPR ? `${shiftedTimeDimExpr(d as TimeDim, reportTimezone)} AS d${index}` : DIM_COL[d as Dim],
    )
    .join(",\n  ");
  const groupBy = dims.map((d, index) => (d in TIME_DIM_EXPR ? `d${index}` : DIM_COL[d as Dim])).join(", ");
  const limit = opts?.limit ?? 500;
  const offset = opts?.offset ?? 0;
  const sql = `
SELECT
  ${select},
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost,
  SUM(CASE WHEN blob10 = '1' THEN 1 ELSE 0 END) AS bots,
  AVG(CASE WHEN double7 > 0 THEN double7 END) AS ttbAvg
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY ${groupBy}
ORDER BY clicks DESC, ${groupBy}
LIMIT ${limit + 1}${offset > 0 ? `\nOFFSET ${offset}` : ""}`;
  return { sql, params };
}

/** 维度 → D1 click_stats_hourly 列（与 migration 0005 一致）。sub_id_N 无 D1 列 → 缺省（该维度 D1 历史段不参与，待迁移）。 */
export const DIM_D1_COL: Partial<Record<Dim, string>> = {
  campaignId: "campaign_id",
  offerId: "offer_id",
  flowId: "flow_id",
  landingId: "landing_id",
  sourceId: "source_id",
  subId: "sub_id",
  country: "country",
  device: "device",
  os: "os",
  browser: "browser",
};

/** 多维度行：values 与请求 dims 顺序一致；指标与单维度报表同口径。 */
export interface GroupedRow extends RumVitalsMetrics, PlacementBehaviorMetrics {
  values: string[];
  clicks: number;
  uniques: number;
  cost: number;
  /** #105：机器人点击数（blob10=is_bot，加权）。分组 SQL 恒返回该列。 */
  bots: number;
  sales?: number;
  leads?: number;
  rejected?: number;
  cpc?: number;
  conversions?: number;
  revenue?: number;
  payout?: number;
  profit?: number;
  cr?: number;
  epc?: number;
  roi?: number;
  /** Worker 平均运行时间（ms，double7>0 采样）。 */
  ttbAvg?: number;
}

export function mapGroupRows(rows: Array<Record<string, unknown>>, dims: GroupingDim[]): GroupedRow[] {
  return rows.map((r) => {
    // groupedDimensionQuery 现按 d0..dN 别名返回；旧调用方（未别名行）回退 DIM_COL 取值。
    const values = dims.map((dim, index) => {
      const raw = r[`d${index}`] ?? r[DIM_COL[dim as Dim]];
      return raw == null ? "" : String(raw);
    });
    return {
      values,
      clicks: +((r.clicks as number) || 0),
      uniques: +((r.uniques as number) || 0),
      cost: +((r.cost as number) || 0),
      bots: +((r.bots as number) || 0),
      ...optionalTypeMetrics(r),
      ...(r.conversions == null ? {} : { conversions: +r.conversions || 0 }),
      ...(r.revenue == null ? {} : { revenue: +r.revenue || 0 }),
      ...(r.payout == null ? {} : { payout: +r.payout || 0 }),
      ...(r.profit == null ? {} : { profit: +r.profit || 0 }),
      ...(r.cr == null ? {} : { cr: +r.cr || 0 }),
      ...(r.epc == null ? {} : { epc: +r.epc || 0 }),
      ...(r.roi == null ? {} : { roi: +r.roi || 0 }),
      ...(r.ttbAvg == null ? {} : { ttbAvg: Math.round(+r.ttbAvg || 0) }),
      ...(r.avgDwellMs == null ? {} : { avgDwellMs: Math.round(+r.avgDwellMs || 0) }),
      ...(r.avgScrollPct == null ? {} : { avgScrollPct: +r.avgScrollPct || 0 }),
      ...(r.scrollOffer1Rate == null ? {} : { scrollOffer1Rate: +r.scrollOffer1Rate || 0 }),
      ...(r.interactiveRate == null ? {} : { interactiveRate: +r.interactiveRate || 0 }),
      ...(r.lpClicks == null ? {} : { lpClicks: Math.round(+r.lpClicks || 0) }),
      ...(r.lpCtr == null ? {} : { lpCtr: +r.lpCtr || 0 }),
      ...(r.zoomRate == null ? {} : { zoomRate: +r.zoomRate || 0 }),
      ...(r.behaviorSamples == null ? {} : { behaviorSamples: Math.round(+r.behaviorSamples || 0) }),
      ...pickRumVitals(r),
    };
  });
}

// 统一执行（Analytics SQL binding）。返回行数组即 result.data。
export async function queryReport<T = ReportRow>(ai: AnalyticsSQLBinding, q: ReportQuery): Promise<T[]> {
  const r = await ai.query<T & Record<string, unknown>>({ query: q.sql, params: q.params });
  return r?.data ?? [];
}

// 归一化返回行（AI 返回字段名 = SELECT 别名；数值转 number）。
export function mapRows(rows: unknown[]): ReportRow[] {
  return rows.map((r: any) => ({
    campaignId: r.campaignId,
    offerId: r.offerId,
    flowId: r.flowId ?? null,
    landingId: r.landingId ?? null,
    sourceId: r.sourceId ?? null,
    subId: r.subId ?? null,
    ...(r.subId1 != null ? { subId1: String(r.subId1) } : {}),
    ...(r.subId2 != null ? { subId2: String(r.subId2) } : {}),
    ...(r.subId3 != null ? { subId3: String(r.subId3) } : {}),
    ...(r.subId4 != null ? { subId4: String(r.subId4) } : {}),
    ...(r.subId5 != null ? { subId5: String(r.subId5) } : {}),
    country: r.country ?? null,
    device: r.device ?? null,
    os: r.os ?? null,
    browser: r.browser ?? null,
    clicks: +r.clicks || 0,
    uniques: +r.uniques || 0,
    ...(r.bots == null ? {} : { bots: +r.bots || 0 }),
    ...(r.streamUniques == null ? {} : { streamUniques: +r.streamUniques || 0 }),
    ...(r.globalUniques == null ? {} : { globalUniques: +r.globalUniques || 0 }),
    cost: +r.cost || 0,
    ...optionalTypeMetrics(r),
    ...(r.conversions == null ? {} : { conversions: +r.conversions || 0 }),
    ...(r.revenue == null ? {} : { revenue: +r.revenue || 0 }),
    ...(r.payout == null ? {} : { payout: +r.payout || 0 }),
    ...(r.profit == null ? {} : { profit: +r.profit || 0 }),
    ...(r.cr == null ? {} : { cr: +r.cr || 0 }),
    ...(r.epc == null ? {} : { epc: +r.epc || 0 }),
    ...(r.roi == null ? {} : { roi: +r.roi || 0 }),
    ...(r.revenueSale == null ? {} : { revenueSale: +r.revenueSale || 0 }),
    ...(r.revenueLead == null ? {} : { revenueLead: +r.revenueLead || 0 }),
    ...(r.revenueRejected == null ? {} : { revenueRejected: +r.revenueRejected || 0 }),
    ...(r.revenueTrash == null ? {} : { revenueTrash: +r.revenueTrash || 0 }),
    ...(r.ttbAvg == null ? {} : { ttbAvg: Math.round(+r.ttbAvg || 0) }),
    ...(r.avgDwellMs == null ? {} : { avgDwellMs: Math.round(+r.avgDwellMs || 0) }),
    ...(r.avgScrollPct == null ? {} : { avgScrollPct: +r.avgScrollPct || 0 }),
    ...(r.scrollOffer1Rate == null ? {} : { scrollOffer1Rate: +r.scrollOffer1Rate || 0 }),
    ...(r.interactiveRate == null ? {} : { interactiveRate: +r.interactiveRate || 0 }),
    ...(r.lpClicks == null ? {} : { lpClicks: Math.round(+r.lpClicks || 0) }),
    ...(r.lpCtr == null ? {} : { lpCtr: +r.lpCtr || 0 }),
    ...(r.zoomRate == null ? {} : { zoomRate: +r.zoomRate || 0 }),
    ...(r.behaviorSamples == null ? {} : { behaviorSamples: Math.round(+r.behaviorSamples || 0) }),
    ...(r.bucket == null ? {} : { bucket: String(r.bucket) }),
    ...pickRumVitals(r),
  }));
}

/** Keep Analytics SQL's result alias neutral; map it to the public dimension after execution. */
export function mapDimensionRows(rows: unknown[], dimension: Dim): ReportRow[] {
  return mapRows(
    rows.map((row) => {
      const value = row as Record<string, unknown>;
      return { ...value, [dimension]: value[DIM_COL[dimension]] ?? value[dimension] };
    }),
  );
}

function optionalTypeMetrics(r: Record<string, unknown>) {
  return Object.fromEntries(
    ["sales", "leads", "rejected", "cpc"].filter((key) => r[key] != null).map((key) => [key, Number(r[key]) || 0]),
  );
}

const RUM_VITALS_FIELDS = ["ttfbP50", "ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"] as const;

function pickRumVitals(r: Record<string, unknown>): RumVitalsMetrics {
  const out: RumVitalsMetrics = {};
  for (const key of RUM_VITALS_FIELDS) {
    if (r[key] != null) {
      const val = Number(r[key]);
      if (Number.isFinite(val)) out[key] = val;
    }
  }
  return out;
}
