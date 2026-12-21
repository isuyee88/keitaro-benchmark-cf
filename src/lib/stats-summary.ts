import type { RumVitalsMetrics } from "../../shared/rum-contract";
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { statsCacheTtlSeconds } from "./env-tuning";
import {
  SUMMARY_CONVERSIONS_SQL,
  conversionsSummarySql,
  queryReport,
  sanitizeAccountCurrency,
  summaryClicksQuery,
  type MetricConversionType,
} from "./report";
import { queryConversionCurrencies, type ConversionCurrencyRow } from "./report-metrics";
import { loadRumVitalsSummary } from "./rum-vitals-query";
import { loadRuntimeSettings } from "./runtime-settings";
import { clickAeDataset } from "./ae-dataset";
import { reportCacheKey } from "./report-cache-key";
import type { EdgeJsonCache } from "./edge-cache";

interface ClickRow {
  clicks: number | string;
  uniques: number | string;
  cost?: number | string;
  ttbAvg?: number | string | null;
}

interface ConversionRow {
  total?: number;
  conversions?: number;
  rejected?: number;
  rebills?: number;
  revenue?: number;
  payout?: number;
  unconverted_count?: number;
}

export interface StatsSummaryPayload extends RumVitalsMetrics {
  ok: true;
  since: string;
  until?: string;
  campaignId?: string;
  clicks: number;
  uniques: number;
  conversions: number;
  rejected: number;
  /** #1189：续费转化计数（approved 且 conversion_type='rebill'）。 */
  rebills: number;
  cost: number;
  revenue: number;
  payout: number;
  profit: number;
  roi: number;
  conversionRate: number;
  currencies: string[];
  currencyBreakdown: ConversionCurrencyRow[];
  unconvertedCount: number;
  fxComplete: boolean;
  ttbAvg?: number;
}

/** Normalize explicit ISO bounds so D1 text timestamps and AE share the same UTC interval. */
export function parseSummaryBound(value: string): string | null {
  if (
    value.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    )
  )
    return null;
  const calendarDay = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  const ms = Date.parse(value);
  if (
    !Number.isFinite(ms) ||
    !Number.isFinite(calendarDay.getTime()) ||
    calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    return null;
  return new Date(ms).toISOString();
}

export function isValidCampaignIdParam(campaignId: string): boolean {
  return (
    Boolean(campaignId.trim()) &&
    campaignId.length <= 128 &&
    ![...campaignId].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  );
}

async function readCachedSummary(kv: EdgeJsonCache | undefined, cacheKey: string): Promise<StatsSummaryPayload | null> {
  if (!kv) return null;
  try {
    return (await kv.get(cacheKey, "json")) as StatsSummaryPayload | null;
  } catch {
    return null;
  }
}

async function writeCachedSummary(
  kv: EdgeJsonCache | undefined,
  cacheKey: string,
  body: StatsSummaryPayload,
  ttl: number,
): Promise<void> {
  if (!kv) return;
  try {
    await kv.put(cacheKey, JSON.stringify(body), { expirationTtl: ttl });
  } catch {
    /* 缓存写失败不阻汇总返回 */
  }
}

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// Conservative fallback for SUMMARY_CONVERSIONS_SQL (when DOMAIN_CONFIG_CACHE is absent):
// SUMMARY_CONVERSIONS_SQL intentionally avoids reading revenue_account to preserve the
// covering index idx_conversions_created_status_amounts, so its sum is raw `revenue`.
// Therefore any non-accountCurrency rows must conservatively be counted as unconverted.
function inferFallbackUnconvertedCount(currencyRows: ConversionCurrencyRow[], accountCurrency: string): number {
  const acct = sanitizeAccountCurrency(accountCurrency);
  let count = 0;
  for (const row of currencyRows) {
    const cur = row.currency.trim().toUpperCase();
    if (cur && cur !== acct) {
      count += Math.max(0, Math.trunc(row.conversions));
    }
  }
  return count;
}

function resolveUnconvertedCount(
  conv: ConversionRow | null,
  currencyRows: ConversionCurrencyRow[],
  options: { hasUnconvertedColumn?: boolean; accountCurrency?: string },
): number {
  if (options.hasUnconvertedColumn) {
    return Math.max(0, Math.trunc(asNumber(conv?.unconverted_count)));
  }
  return inferFallbackUnconvertedCount(currencyRows, options.accountCurrency ?? "USD");
}

function optionalRoundedTtb(raw: number | string | null | undefined): { ttbAvg?: number } {
  if (raw == null) return {};
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? { ttbAvg: Math.round(parsed) } : {};
}

function buildSummaryPayload(
  params: { since: string; until?: string; campaignId?: string },
  click: ClickRow | undefined,
  conv: ConversionRow | null,
  currencyRows: ConversionCurrencyRow[],
  options: { hasUnconvertedColumn?: boolean; accountCurrency?: string; rumVitals?: RumVitalsMetrics } = {},
): StatsSummaryPayload {
  const clicks = asNumber(click?.clicks);
  const uniques = asNumber(click?.uniques);
  const cost = asNumber(click?.cost);
  const conversions = asNumber(conv?.conversions);
  const rejected = asNumber(conv?.rejected);
  // #1189：SUMMARY_CONVERSIONS_SQL（无配置回落口径、覆盖索引）不含 rebills 列，
  // 生产路径 conversionsSummarySql 才有 —— 缺失视为 0（该口径下本就无法区分续费）。
  const rebills = asNumber(conv?.rebills);
  const revenue = asNumber(conv?.revenue);
  const payout = asNumber(conv?.payout);
  const profit = revenue - cost;
  const unconvertedCount = resolveUnconvertedCount(conv, currencyRows, options);
  return {
    ok: true,
    since: params.since,
    ...(params.until ? { until: params.until } : {}),
    ...(params.campaignId ? { campaignId: params.campaignId } : {}),
    clicks,
    uniques,
    conversions,
    rejected,
    rebills,
    cost,
    revenue,
    payout,
    profit,
    roi: cost > 0 ? Math.round((profit / cost) * 10000) / 10000 : 0,
    conversionRate: clicks > 0 ? Math.round((conversions / clicks) * 10000) / 10000 : 0,
    currencies: currencyRows.map((row) => row.currency),
    // 逐币种核对口径；单币种窗口仍返回（通常只有 ["USD"]），不伪造缺失。
    currencyBreakdown: currencyRows,
    unconvertedCount,
    fxComplete: unconvertedCount === 0,
    ...optionalRoundedTtb(click?.ttbAvg),
    ...options.rumVitals,
  };
}

async function resolveSummaryRuntimeContext(
  env: Env,
  options: {
    conversionTypes?: MetricConversionType[];
    accountCurrency?: string;
    statsCacheTtlSeconds?: number;
  },
): Promise<{
  types: MetricConversionType[] | undefined;
  accountCurrency: string;
  statsCacheTtlSeconds: number | undefined;
}> {
  const needsRuntime =
    Boolean(env.DOMAIN_CONFIG_CACHE) &&
    (options.conversionTypes === undefined ||
      options.accountCurrency === undefined ||
      options.statsCacheTtlSeconds === undefined);
  const runtime = needsRuntime ? await loadRuntimeSettings(env) : undefined;
  return {
    types: options.conversionTypes ?? runtime?.conversionTypes,
    accountCurrency: options.accountCurrency ?? runtime?.main?.currency ?? "USD",
    statsCacheTtlSeconds: options.statsCacheTtlSeconds ?? runtime?.system?.statsCacheTtlSeconds,
  };
}

function buildFilteredSummaryQuery(
  params: { since: string; until?: string; campaignId?: string },
  types: MetricConversionType[] | undefined,
  accountCurrency: string,
): { sql: string; bindings: string[]; hasUnconvertedColumn: boolean } {
  const hasUnconvertedColumn = types !== undefined;
  const baseSql = hasUnconvertedColumn ? conversionsSummarySql(types, false, accountCurrency) : SUMMARY_CONVERSIONS_SQL;
  const untilClause = params.until ? "\n  AND created_at < ?" : "";
  const campaignClause = params.campaignId ? "\n  AND campaign_id = ?" : "";
  const bindings = [params.since];
  if (params.until) bindings.push(params.until);
  if (params.campaignId) bindings.push(params.campaignId);
  return { sql: `${baseSql}${untilClause}${campaignClause}`, bindings, hasUnconvertedColumn };
}

/** Compute or read-through cached summary metrics across AE clicks and D1 conversions. */
export async function loadStatsSummary(
  env: Env,
  params: { since: string; until?: string; campaignId?: string },
  options: {
    kv?: EdgeJsonCache;
    conversionTypes?: MetricConversionType[];
    accountCurrency?: string;
    statsCacheTtlSeconds?: number;
  } = {},
): Promise<StatsSummaryPayload> {
  const { since, until, campaignId } = params;
  const dataset = clickAeDataset(env.ENVIRONMENT);
  const cacheKey = await reportCacheKey("summary", env.ENVIRONMENT, [since, until ?? null, campaignId ?? null]);
  const cached = await readCachedSummary(options.kv, cacheKey);
  if (cached) return cached;

  // #49 口径开关：conversion types 的 includeInConversions / includeInRevenue 接入汇总。
  // DOMAIN_CONFIG_CACHE 缺失（纯单测环境）时用旧 SQL，indexes.test 的覆盖索引断言不受影响。
  const {
    types,
    accountCurrency,
    statsCacheTtlSeconds: statsTtlOverride,
  } = await resolveSummaryRuntimeContext(env, options);
  const { sql, bindings, hasUnconvertedColumn } = buildFilteredSummaryQuery(params, types, accountCurrency);
  const hasD1 = Boolean(env.DB && typeof (env.DB as Partial<D1Database>).prepare === "function");
  const [clickRows, conv, currencyRows, rumVitals] = await Promise.all([
    queryReport<ClickRow>(env.ANALYTICS_SQL, summaryClicksQuery(since, until, campaignId, dataset)),
    queryOne<ConversionRow>(env.DB, sql, bindings),
    queryConversionCurrencies(env.DB, since, until, campaignId, types),
    hasD1 ? loadRumVitalsSummary(env.DB, { since, until, campaignId }) : Promise.resolve({}),
  ]);
  const body = buildSummaryPayload(params, clickRows[0], conv, currencyRows, {
    hasUnconvertedColumn,
    accountCurrency,
    rumVitals,
  });
  await writeCachedSummary(options.kv, cacheKey, body, statsCacheTtlSeconds(env, statsTtlOverride));
  return body;
}
