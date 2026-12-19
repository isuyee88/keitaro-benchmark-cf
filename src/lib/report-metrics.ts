// report-metrics.ts —— 维度/时间桶的转化与收入合并（F4）。
// 点击与成本来自 AE；已确认转化/收入/payout 来自 D1 approved；类型计数分别聚合。
// 维度白名单只覆盖 D1 真实拥有的 5 个归因列；其余维度没有转化数据，不伪造 0 之外的映射。
// #346：revenue/payout 允许负值（rejected 扣回对冲，Keitaro 口径）——SUM 天然支持扣减，
// 各查询的 COALESCE(SUM(...), 0) 对负值行同样成立，无「非负」假设。
import type { RumVitalsMetrics } from "../../shared/rum-contract";
import { queryAll } from "../infra/db";
import {
  conversionMetricConditions,
  reportTimezoneOffsetMinutes,
  type Bucket,
  type Dim,
  type GroupedRow,
  type GroupingDim,
  type ReportFilters,
  type ReportRow,
  type TimeDim,
  type MetricConversionType,
} from "./report";

/** 维度 → D1 conversions 列（0077 起扩展至点击国家/设备/OS/浏览器/SubID1..5）。 */
export const CONVERSION_DIM_COL: Partial<Record<Dim, string>> = {
  campaignId: "campaign_id",
  offerId: "offer_id",
  flowId: "flow_id",
  landingId: "landing_id",
  sourceId: "source_id",
  country: "country",
  device: "device",
  os: "os",
  browser: "browser",
  subId1: "sub_id_1",
  subId2: "sub_id_2",
  subId3: "sub_id_3",
  subId4: "sub_id_4",
  subId5: "sub_id_5",
};

export interface ConversionCounts {
  sales?: number;
  leads?: number;
  rejected?: number;
  // #1189 续费转化计数（approved 且 conversion_type='rebill'）；与 sales/leads 同为 D1 派生计数。
  rebills?: number;
}

export interface ConversionMetricRow extends ConversionCounts {
  value: string;
  conversions: number;
  revenue: number;
  payout: number;
  // #491 per-status 收入（口径与 sales/leads/rejected 计数同源：status × conversion_type）。
  revenueSale?: number;
  revenueLead?: number;
  revenueRejected?: number;
  revenueTrash?: number;
  // #1189 续费收入分桶（独立于 settings 是否启用 rebill，保证续费口径至少可见）。
  revenueRebill?: number;
}

export interface ConversionBucketRow extends ConversionCounts {
  bucket: string;
  conversions: number;
  revenue: number;
  payout: number;
}

export interface MetricQuery {
  sql: string;
  params: string[];
}

export type ConversionTimeBasis = "conversion" | "click";

export function conversionTimeExpr(basis: ConversionTimeBasis = "conversion"): string {
  return basis === "click" ? "COALESCE(click_datetime, created_at)" : "created_at";
}

// #1188 F3 / #1189：报表聚合优先消费 0081 迁移写入的账户币种换算列（revenue_account / payout_account），
// 缺失汇率时（列为 NULL）回落原币 revenue/payout 保持兼容；COALESCE 对负值（rejected 扣回）同样成立。
const ACCOUNT_REVENUE_EXPR = "COALESCE(revenue_account, revenue)";
const ACCOUNT_PAYOUT_EXPR = "COALESCE(payout_account, payout)";

export function conversionDimensionQuery(
  dim: Dim,
  sinceISO: string,
  untilISO?: string,
  campaignId?: string,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
): MetricQuery | null {
  const { conversions, revenue } = conversionMetricConditions(types);
  const col = CONVERSION_DIM_COL[dim];
  if (!col) return null;
  const timeCol = conversionTimeExpr(timeBasis);
  const where = [`${timeCol} >= ?`];
  const params = [sinceISO];
  if (untilISO) {
    where.push(`${timeCol} < ?`);
    params.push(untilISO);
  }
  if (campaignId) {
    where.push("campaign_id = ?");
    params.push(campaignId);
  }
  return {
    sql: `
SELECT
  COALESCE(${col}, '') AS dim_value,
  SUM(CASE WHEN ${conversions} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN 1 ELSE 0 END) AS sales,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN status = 'rejected' AND conversion_type IN ('rejected', 'trash') THEN 1 ELSE 0 END) AS rejected,
  COALESCE(SUM(CASE WHEN ${revenue} THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revenue} THEN ${ACCOUNT_PAYOUT_EXPR} ELSE 0 END), 0) AS payout,
  COALESCE(SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue_sale,
  COALESCE(SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue_lead,
  COALESCE(SUM(CASE WHEN status = 'rejected' AND conversion_type = 'rejected' THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue_rejected,
  COALESCE(SUM(CASE WHEN status = 'rejected' AND conversion_type = 'trash' THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue_trash,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN 1 ELSE 0 END) AS rebills,
  COALESCE(SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue_rebill
FROM conversions
WHERE ${where.join("\n  AND ")}
GROUP BY ${col}`,
    params,
  };
}

/** D1 SQLite timestamp shifted by validated `reportTimezone` offset (safe integer minutes). */
export function d1ShiftedTimeExpr(timeCol: string, tzIana?: string, atMs = Date.now()): string {
  const offsetMinutes = reportTimezoneOffsetMinutes(tzIana, atMs);
  if (offsetMinutes === 0) return timeCol;
  const sign = offsetMinutes > 0 ? "+" : "";
  return `datetime(${timeCol}, '${sign}${offsetMinutes} minutes')`;
}

export function d1ShiftedBucketExpr(bucket: Bucket, timeCol: string, tzIana?: string, atMs = Date.now()): string {
  return BUCKET_EXPR[bucket](d1ShiftedTimeExpr(timeCol, tzIana, atMs));
}

const BUCKET_EXPR: Record<Bucket, (timeCol: string) => string> = {
  hour: (col) => `strftime('%Y-%m-%d %H:00:00', ${col})`,
  day: (col) => `strftime('%Y-%m-%d 00:00:00', ${col})`,
  month: (col) => `strftime('%Y-%m-01 00:00:00', ${col})`,
  // D1 %w：0=Sunday..6=Saturday；归一到 1=Monday..7=Sunday，与 AE toDayOfWeek 一致。
  weekday: (col) => `CASE strftime('%w', ${col}) WHEN '0' THEN 7 ELSE CAST(strftime('%w', ${col}) AS INTEGER) END`,
};

export function conversionBucketQuery(
  bucket: Bucket,
  sinceISO: string,
  untilISO?: string,
  filters?: ReportFilters,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
  reportTimezone?: string,
): MetricQuery {
  const { conversions, revenue } = conversionMetricConditions(types);
  const timeCol = conversionTimeExpr(timeBasis);
  const where = [`${timeCol} >= ?`];
  const params = [sinceISO];
  if (untilISO) {
    where.push(`${timeCol} < ?`);
    params.push(untilISO);
  }
  for (const [dim, value] of Object.entries(filters ?? {})) {
    if (!value) continue;
    const col = CONVERSION_DIM_COL[dim as Dim];
    // A click-only dimension cannot be mapped to conversions. Never mix in
    // unfiltered revenue when the click population has been narrowed.
    if (!col) where.push("1 = 0");
    else {
      where.push(`${col} = ?`);
      params.push(value);
    }
  }
  return {
    sql: `
SELECT
  ${d1ShiftedBucketExpr(bucket, timeCol, reportTimezone)} AS bucket,
  SUM(CASE WHEN ${conversions} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN 1 ELSE 0 END) AS sales,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN status = 'rejected' AND conversion_type IN ('rejected', 'trash') THEN 1 ELSE 0 END) AS rejected,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN 1 ELSE 0 END) AS rebills,
  COALESCE(SUM(CASE WHEN ${revenue} THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revenue} THEN ${ACCOUNT_PAYOUT_EXPR} ELSE 0 END), 0) AS payout
FROM conversions
WHERE ${where.join("\n  AND ")}
GROUP BY bucket
ORDER BY bucket ASC`,
    params,
  };
}

export async function queryConversionDimension(
  db: D1Database,
  dim: Dim,
  sinceISO: string,
  untilISO?: string,
  campaignId?: string,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
): Promise<ConversionMetricRow[]> {
  const q = conversionDimensionQuery(dim, sinceISO, untilISO, campaignId, types, timeBasis);
  if (!q) return [];
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return rows.map((r) => ({
    value: r.dim_value == null ? "" : String(r.dim_value),
    conversions: Number(r.conversions) || 0,
    sales: Number(r.sales) || 0,
    leads: Number(r.leads) || 0,
    rejected: Number(r.rejected) || 0,
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
    revenueSale: Number(r.revenue_sale) || 0,
    revenueLead: Number(r.revenue_lead) || 0,
    revenueRejected: Number(r.revenue_rejected) || 0,
    revenueTrash: Number(r.revenue_trash) || 0,
    rebills: Number(r.rebills) || 0,
    revenueRebill: Number(r.revenue_rebill) || 0,
  }));
}

export async function queryConversionBuckets(
  db: D1Database,
  bucket: Bucket,
  sinceISO: string,
  untilISO?: string,
  filters?: ReportFilters,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
  reportTimezone?: string,
): Promise<ConversionBucketRow[]> {
  if (Object.entries(filters ?? {}).some(([dim, value]) => value && !CONVERSION_DIM_COL[dim as Dim])) return [];
  const q = conversionBucketQuery(bucket, sinceISO, untilISO, filters, types, timeBasis, reportTimezone);
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return rows.map((r) => ({
    bucket: r.bucket == null ? "" : String(r.bucket),
    conversions: Number(r.conversions) || 0,
    sales: Number(r.sales) || 0,
    leads: Number(r.leads) || 0,
    rejected: Number(r.rejected) || 0,
    rebills: Number(r.rebills) || 0,
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
  }));
}

/** 由点击/成本 + 转化/收入推导 Keitaro 口径的 7 指标（缺失值按 0）。 */
export function withDerivedMetrics<
  T extends {
    clicks: number;
    uniques?: number;
    // #347 uc 三率数据面：stream/global 层 UC 计数（AE d5/d6 聚合，Phase 2 接线）。
    // 字段缺省 = 该层未判定，不输出对应率（不伪造 0）。
    streamUniques?: number;
    globalUniques?: number;
    cost?: number;
    costAdjusted?: boolean;
    conversions?: number;
    revenue?: number;
    payout?: number;
  } & ConversionCounts,
>(row: T, opts?: { costOverride?: number }) {
  const clicks = row.clicks || 0;
  // #135：costOverride 在共享指标边界应用一次（绝对设值，非累加）：
  // 命中则以其覆盖 AE 成本，profit/cpc/roi 均按修正成本推导，并打 costAdjusted 标。
  const overridden = opts?.costOverride;
  const adjusted =
    overridden !== undefined && Number.isFinite(overridden) && overridden >= 0 && overridden !== row.cost;
  const cost = adjusted ? overridden : row.cost || 0;
  const conversions = row.conversions || 0;
  const revenue = row.revenue || 0;
  const profit = revenue - cost;
  // #347 uc 三率（设计 §5）：分母=clicks——custom-metrics 文档 "uCR = Conv./UC(campaign)*100"
  // 的同构推导（分母口径 docs 未明示，[unverified]，设计文档已记录待实测复核）。
  const uniques = row.uniques || 0;
  const ucRates = {
    ucCampaignRate: clicks > 0 ? uniques / clicks : 0,
    ...(row.streamUniques == null ? {} : { ucStreamRate: clicks > 0 ? row.streamUniques / clicks : 0 }),
    ...(row.globalUniques == null ? {} : { ucGlobalRate: clicks > 0 ? row.globalUniques / clicks : 0 }),
  };
  return {
    ...row,
    ...ucRates,
    cost,
    costAdjusted: adjusted || row.costAdjusted === true,
    cpc: clicks > 0 ? cost / clicks : 0,
    sales: row.sales || 0,
    leads: row.leads || 0,
    rejected: row.rejected || 0,
    conversions,
    revenue,
    payout: row.payout || 0,
    profit,
    cr: clicks > 0 ? conversions / clicks : 0,
    epc: clicks > 0 ? revenue / clicks : 0,
    roi: cost > 0 ? profit / cost : 0,
  };
}

export function mergeDimensionMetrics(rows: ReportRow[], metrics: ConversionMetricRow[], dim: Dim): ReportRow[] {
  const byValue = new Map(metrics.map((m) => [m.value, m]));
  const present = new Set(rows.map((row) => String(row[dim] ?? "")));
  const empty: ReportRow = {
    campaignId: "",
    offerId: "",
    flowId: null,
    landingId: null,
    sourceId: null,
    subId: null,
    country: null,
    device: null,
    os: null,
    browser: null,
    clicks: 0,
    uniques: 0,
  };
  const complete = [
    ...rows,
    ...metrics.filter((m) => !present.has(m.value)).map((m) => ({ ...empty, [dim]: m.value })),
  ];
  return complete.map((row) => {
    const value = row[dim] == null ? "" : String(row[dim]);
    const m = byValue.get(value);
    return withDerivedMetrics({
      ...row,
      conversions: m?.conversions ?? 0,
      sales: m?.sales ?? 0,
      leads: m?.leads ?? 0,
      rejected: m?.rejected ?? 0,
      revenue: m?.revenue ?? 0,
      payout: m?.payout ?? 0,
      revenueSale: m?.revenueSale ?? 0,
      revenueLead: m?.revenueLead ?? 0,
      revenueRejected: m?.revenueRejected ?? 0,
      revenueTrash: m?.revenueTrash ?? 0,
      rebills: m?.rebills ?? 0,
      revenueRebill: m?.revenueRebill ?? 0,
    });
  });
}

export function mergeRumIntoDimensionRows(
  rows: ReportRow[],
  rumRows: ReadonlyArray<{ key: Record<string, string>; metrics: RumVitalsMetrics }>,
  dim: Dim,
): ReportRow[] {
  if (rumRows.length === 0) return rows;
  const byKey = new Map(rumRows.map((r) => [r.key[dim] ?? "", r.metrics]));
  const present = new Set<string>();
  const out = rows.map((row) => {
    const val = row[dim] == null ? "" : String(row[dim]);
    present.add(val);
    const rum = byKey.get(val);
    return rum ? { ...row, ...rum } : row;
  });
  for (const r of rumRows) {
    const val = r.key[dim] ?? "";
    if (!present.has(val)) {
      out.push(
        withDerivedMetrics({
          campaignId: "",
          offerId: "",
          flowId: null,
          landingId: null,
          sourceId: null,
          subId: null,
          country: null,
          device: null,
          os: null,
          browser: null,
          clicks: 0,
          uniques: 0,
          [dim]: val,
          conversions: 0,
          revenue: 0,
          payout: 0,
          ...r.metrics,
        }),
      );
    }
  }
  return out;
}

export function mergeBucketMetrics(rows: ReportRow[], metrics: ConversionBucketRow[]): ReportRow[] {
  const byBucket = new Map(metrics.map((m) => [m.bucket, m]));
  const present = new Set(rows.map((row) => String(row.bucket ?? "")));
  const complete = [
    ...rows,
    ...metrics
      .filter((m) => !present.has(m.bucket))
      .map((m) => ({
        campaignId: "",
        offerId: "",
        flowId: null,
        landingId: null,
        sourceId: null,
        subId: null,
        country: null,
        device: null,
        os: null,
        browser: null,
        clicks: 0,
        uniques: 0,
        bucket: m.bucket,
      })),
  ];
  return complete
    .sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)))
    .map((row) => {
      const m = byBucket.get(String(row.bucket ?? ""));
      return withDerivedMetrics({
        ...row,
        conversions: m?.conversions ?? 0,
        sales: m?.sales ?? 0,
        leads: m?.leads ?? 0,
        rejected: m?.rejected ?? 0,
        rebills: m?.rebills ?? 0,
        revenue: m?.revenue ?? 0,
        payout: m?.payout ?? 0,
      });
    });
}

/** #492 时间分组维度的 D1 侧桶表达式（与 AE 侧 TIME_DIM_EXPR 同格式，视图按 values 合并：
 *  month/day/hour 同 conversionBucketQuery；weekday 归一到 1..7；week 以周日为起点）。 */
const TIME_CONV_EXPR: Record<TimeDim, (timeCol: string) => string> = {
  year: (col) => `CAST(strftime('%Y', ${col}) AS TEXT)`,
  month: (col) => `strftime('%Y-%m-01 00:00:00', ${col})`,
  week: (col) => `date(${col}, '-' || CAST(strftime('%w', ${col}) AS TEXT) || ' days') || ' 00:00:00'`,
  weekday: (col) => `CASE strftime('%w', ${col}) WHEN '0' THEN 7 ELSE CAST(strftime('%w', ${col}) AS INTEGER) END`,
  day: (col) => `strftime('%Y-%m-%d 00:00:00', ${col})`,
  hour: (col) => `strftime('%Y-%m-%d %H:00:00', ${col})`,
};

/** 分组维度 → D1 conversions 表达式（时间桶或归因列）；不支持 → undefined（不伪造）。 */
export function conversionGroupingExpr(
  dim: GroupingDim,
  timeBasis: ConversionTimeBasis = "conversion",
  reportTimezone?: string,
): string | undefined {
  if (dim in TIME_CONV_EXPR) {
    return TIME_CONV_EXPR[dim as TimeDim](d1ShiftedTimeExpr(conversionTimeExpr(timeBasis), reportTimezone));
  }
  return CONVERSION_DIM_COL[dim as Dim];
}

/** 多维度分组的 D1 转化查询；任一维度/过滤条件不在 D1 归因列或时间桶内 → null（不伪造）。 */
export function groupedConversionQuery(
  dims: GroupingDim[],
  sinceISO: string,
  filters?: ReportFilters,
  untilISO?: string,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
  reportTimezone?: string,
): MetricQuery | null {
  const { conversions, revenue } = conversionMetricConditions(types);
  const cols = dims.map((d) => conversionGroupingExpr(d, timeBasis, reportTimezone));
  if (cols.some((c) => !c)) return null;
  if (filters) {
    for (const [dim, value] of Object.entries(filters)) {
      if (value && !CONVERSION_DIM_COL[dim as Dim]) return null;
    }
  }
  const timeCol = conversionTimeExpr(timeBasis);
  const where = [`${timeCol} >= ?`];
  const params: string[] = [sinceISO];
  if (untilISO) {
    where.push(`${timeCol} < ?`);
    params.push(untilISO);
  }
  if (filters) {
    for (const [dim, value] of Object.entries(filters)) {
      if (!value) continue;
      const col = CONVERSION_DIM_COL[dim as Dim];
      if (!col) continue;
      where.push(`${col} = ?`);
      params.push(value);
    }
  }
  const select = cols.map((c, i) => `${c} AS d${i}`).join(",\n  ");
  const groupBy = dims.map((_, i) => `d${i}`).join(", ");
  return {
    sql: `
SELECT
  ${select},
  SUM(CASE WHEN ${conversions} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN 1 ELSE 0 END) AS sales,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN status = 'rejected' AND conversion_type IN ('rejected', 'trash') THEN 1 ELSE 0 END) AS rejected,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN 1 ELSE 0 END) AS rebills,
  COALESCE(SUM(CASE WHEN ${revenue} THEN ${ACCOUNT_REVENUE_EXPR} ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revenue} THEN ${ACCOUNT_PAYOUT_EXPR} ELSE 0 END), 0) AS payout
FROM conversions
WHERE ${where.join("\n  AND ")}
GROUP BY ${groupBy}`,
    params,
  };
}

export interface GroupedConversionRow extends ConversionCounts {
  values: string[];
  conversions: number;
  revenue: number;
  payout: number;
}

/** #346 币种分桶行：逐币种的转化/收入（多币种窗口不混算的核对口径）。 */
export interface ConversionCurrencyRow extends ConversionCounts {
  currency: string;
  conversions: number;
  revenue: number;
  payout: number;
}

/**
 * #346 币种携带（A1 差异表 #23）：按 currency 分桶的可选分组维度，与维度/时间桶查询共用
 * conversionMetricConditions 的 CASE 口径。口径边界（不做静默换汇）：我方按原币存储 revenue
 * （Keitaro 是 tracker 单一货币换汇，汇率每日两次外部源）；汇率源需用户决策
 * （settings 日汇率表 / 外部 API / 网络回调自带），决策前报表合计是「混算」值——
 * 调用方应以 DISTINCT currency>1 提示「多币种混算」，逐币种数值以本查询为准。
 */
export function conversionCurrencyQuery(
  sinceISO: string,
  untilISO?: string,
  campaignId?: string,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
): MetricQuery {
  const { conversions, revenue } = conversionMetricConditions(types);
  const timeCol = conversionTimeExpr(timeBasis);
  const where = [`${timeCol} >= ?`];
  const params: string[] = [sinceISO];
  if (untilISO) {
    where.push(`${timeCol} < ?`);
    params.push(untilISO);
  }
  if (campaignId) {
    where.push("campaign_id = ?");
    params.push(campaignId);
  }
  return {
    sql: `
SELECT
  currency,
  SUM(CASE WHEN ${conversions} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN 1 ELSE 0 END) AS sales,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN status = 'rejected' AND conversion_type IN ('rejected', 'trash') THEN 1 ELSE 0 END) AS rejected,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN 1 ELSE 0 END) AS rebills,
  COALESCE(SUM(CASE WHEN ${revenue} THEN revenue ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revenue} THEN payout ELSE 0 END), 0) AS payout
FROM conversions
WHERE ${where.join("\n  AND ")}
GROUP BY currency
ORDER BY currency ASC`,
    params,
  };
}

export async function queryConversionCurrencies(
  db: D1Database,
  sinceISO: string,
  untilISO?: string,
  campaignId?: string,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
): Promise<ConversionCurrencyRow[]> {
  const q = conversionCurrencyQuery(sinceISO, untilISO, campaignId, types, timeBasis);
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return rows.map((r) => ({
    currency: String(r.currency ?? ""),
    conversions: Number(r.conversions) || 0,
    sales: Number(r.sales) || 0,
    leads: Number(r.leads) || 0,
    rejected: Number(r.rejected) || 0,
    rebills: Number(r.rebills) || 0,
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
  }));
}

export async function queryGroupedConversions(
  db: D1Database,
  dims: GroupingDim[],
  sinceISO: string,
  filters?: ReportFilters,
  untilISO?: string,
  types?: MetricConversionType[],
  timeBasis: ConversionTimeBasis = "conversion",
  reportTimezone?: string,
): Promise<GroupedConversionRow[] | null> {
  const q = groupedConversionQuery(dims, sinceISO, filters, untilISO, types, timeBasis, reportTimezone);
  if (!q) return null;
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return rows.map((r) => ({
    values: dims.map((_, i) => (r[`d${i}`] == null ? "" : String(r[`d${i}`]))),
    conversions: Number(r.conversions) || 0,
    sales: Number(r.sales) || 0,
    leads: Number(r.leads) || 0,
    rejected: Number(r.rejected) || 0,
    rebills: Number(r.rebills) || 0,
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
  }));
}

/** 合并多维度点击数/成本与 D1 approved 转化，并推导 CR/EPC/ROI。 */
export function mergeGroupedMetrics(rows: GroupedRow[], metrics: GroupedConversionRow[]): GroupedRow[] {
  const key = (values: string[]) => JSON.stringify(values);
  const byKey = new Map(metrics.map((m) => [key(m.values), m]));
  const present = new Set(rows.map((row) => key(row.values)));
  const complete = [
    ...rows,
    ...metrics
      .filter((m) => !present.has(key(m.values)))
      .map((m) => ({ values: m.values, clicks: 0, uniques: 0, cost: 0, bots: 0 })),
  ];
  return complete.map((row) => {
    const m = byKey.get(key(row.values));
    return withDerivedMetrics({
      ...row,
      conversions: m?.conversions ?? 0,
      sales: m?.sales ?? 0,
      leads: m?.leads ?? 0,
      rejected: m?.rejected ?? 0,
      revenue: m?.revenue ?? 0,
      payout: m?.payout ?? 0,
    });
  });
}

/**
 * #135 成本修正 overlay：在共享点击/成本指标边界，按分组键把回写成本绝对覆盖一次。
 * 未命中的键保持原 AE 成本（costAdjusted=false）；命中则置 costAdjusted=true，
 * 下游 withDerivedMetrics 的 profit/cpc/roi 均基于覆盖后成本推导（docs/report-metrics.md
 * 「applied once at the shared click/offer metric boundary before network grouping」）。
 * 输入 correctedByKey = cost-writeback 聚合输出（key → costCorrected），keyOf 给出行分组键。
 */
export function applyCostCorrections<T>(
  rows: T[],
  correctedByKey: Record<string, number>,
  keyOf: (row: T) => string,
): Array<T & { cost?: number; costAdjusted: boolean }> {
  return rows.map((row) => {
    const key = keyOf(row);
    const override = correctedByKey[key];
    if (override !== undefined && Number.isFinite(override) && override >= 0) {
      return { ...row, cost: override, costAdjusted: true };
    }
    return { ...row, costAdjusted: false };
  });
}
