import { hasConversionMetrics, RUM_SHARED_DIMENSIONS } from "../../shared/report-capabilities";
import type { RumVitalsMetrics } from "../../shared/rum-contract";
import type { Env } from "../types";
import { clickAeDataset } from "./ae-dataset";
import { readThroughEdgeJson, type EdgeJsonCache } from "./edge-cache";
import { rangeHistoricalCacheTtlSeconds, rangeLiveCacheTtlSeconds, reportCacheTtlSeconds } from "./env-tuning";
import { AE_RETENTION_DAYS } from "./reconciliation";
import {
  dimensionRangeQuery,
  dimensionReportQuery,
  mapDimensionRows,
  mapRows,
  queryReport,
  timeSeriesReportQuery,
  type Bucket,
  type Dim,
  type GroupedRow,
  type MetricConversionType,
  type ReportFilters,
  type ReportRow,
} from "./report";
import { reportCacheKey, stableJsonHash } from "./report-cache-key";
import {
  mergeBucketMetrics,
  mergeDimensionMetrics,
  mergeRumIntoDimensionRows,
  queryConversionBuckets,
  queryConversionCurrencies,
  queryConversionDimension,
  withDerivedMetrics,
  type ConversionTimeBasis,
} from "./report-metrics";
import { overlayCosts, queryAllDimensionClicks } from "./report-object";
import {
  mergeProgressionOfferClicks,
  progressionRoleForEnv,
  readProgressionOfferClicks,
} from "./progression-offer-clicks";
import { loadRumVitalsByBucket, loadRumVitalsGrouped, type RumGroupedRow } from "./rum-vitals-query";
import { loadRuntimeSettings } from "./runtime-settings";

function emptyReportRow(): ReportRow {
  return {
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
}

function mergeRumIntoBucketRows(rows: ReportRow[], rumByBucket: Map<string, RumVitalsMetrics>): ReportRow[] {
  if (rumByBucket.size === 0) return rows;
  const present = new Set<string>();
  const out = rows.map((row) => {
    const key = String(row.bucket ?? "");
    present.add(key);
    const rum = rumByBucket.get(key);
    return rum ? { ...row, ...rum } : row;
  });
  for (const [bucket, rum] of rumByBucket) {
    if (!present.has(bucket)) {
      out.push(withDerivedMetrics({ ...emptyReportRow(), bucket, conversions: 0, revenue: 0, payout: 0, ...rum }));
    }
  }
  return out.sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)));
}

export function mergeRumIntoGroupedRows(rows: GroupedRow[], rumRows: RumGroupedRow[], dims: string[]): GroupedRow[] {
  if (rumRows.length === 0) return rows;
  const byKey = new Map(rumRows.map((r) => [JSON.stringify(dims.map((d) => r.key[d] ?? "")), r.metrics]));
  const present = new Set<string>();
  const out = rows.map((row) => {
    const mapKey = JSON.stringify(row.values);
    present.add(mapKey);
    const rum = byKey.get(mapKey);
    return rum ? { ...row, ...rum } : row;
  });
  for (const r of rumRows) {
    const values = dims.map((d) => r.key[d] ?? "");
    const mapKey = JSON.stringify(values);
    if (!present.has(mapKey)) {
      out.push(
        withDerivedMetrics({
          values,
          clicks: 0,
          uniques: 0,
          cost: 0,
          bots: 0,
          conversions: 0,
          sales: 0,
          leads: 0,
          rejected: 0,
          revenue: 0,
          payout: 0,
          ...r.metrics,
        }),
      );
    }
  }
  return out;
}

export function aeCoverage(sinceIso: string, nowMs = Date.now()) {
  const retentionSince = new Date(nowMs - AE_RETENTION_DAYS * 86_400_000).toISOString();
  const truncated = Date.parse(sinceIso) < Date.parse(retentionSince);
  const effectiveSince = truncated ? retentionSince : sinceIso;
  return { retentionDays: AE_RETENTION_DAYS, truncated, requestedSince: sinceIso, effectiveSince };
}

/**
 * #899 Phase 3：1 小时前（留 10m AE 写入缓冲 = now - 70m）已封口历史区间的冻结缓存 TTL：
 * - 纯点击指标（!metrics）不可变，Edge Cache API 冻结 3600s；
 * - 含转化指标（metrics）可能存在晚到 S2S postback，给 300s 缓冲；
 * - 当前未封口小时保持 CACHE_TTL.reportKv。
 */
export function reportTtlForWindow(untilIso?: string, metrics = false, env?: Env, overrideSeconds?: number): number {
  const base = reportCacheTtlSeconds(env, overrideSeconds);
  if (!untilIso) return base;
  const untilMs = Date.parse(untilIso);
  if (!Number.isFinite(untilMs) || untilMs > Date.now() - 70 * 60_000) return base;
  return metrics ? rangeLiveCacheTtlSeconds(env) : rangeHistoricalCacheTtlSeconds(env);
}

export async function readReportCurrencies(
  db: D1Database | undefined,
  since: string,
  until: string | undefined,
  campaignId: string | undefined,
  types: MetricConversionType[] | undefined,
  timeBasis: ConversionTimeBasis,
): Promise<string[]> {
  if (!db) return [];
  try {
    const rows = await queryConversionCurrencies(db, since, until, campaignId, types, timeBasis);
    return rows.map((r) => r.currency).filter(Boolean);
  } catch {
    return [];
  }
}

export async function filterCacheKey(filters: ReportFilters): Promise<string> {
  return stableJsonHash(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));
}

export interface TimeSeriesOverResult {
  ok: true;
  bucket: Bucket;
  since: string;
  until: string | null;
  timeBasis: ConversionTimeBasis;
  currencies?: string[];
  coverage: ReturnType<typeof aeCoverage>;
  metrics: boolean;
  conversion_metrics_available: boolean;
  rows: ReturnType<typeof mapRows>;
}

export interface DimensionOverResult {
  ok: true;
  dim: Dim;
  since: string;
  until?: string;
  timeBasis?: ConversionTimeBasis;
  currencies?: string[];
  coverage: ReturnType<typeof aeCoverage>;
  metrics: boolean;
  rows: ReturnType<typeof mapRows>;
}

export async function loadTimeSeriesOverReport(
  env: Env,
  params: {
    bucket: Bucket;
    since: string;
    until?: string;
    metrics: boolean;
    timeBasis: ConversionTimeBasis;
    filters: ReportFilters;
    reportTimezone?: string;
  },
  options: { kv?: EdgeJsonCache; conversionTypes?: MetricConversionType[] } = {},
): Promise<TimeSeriesOverResult> {
  const { bucket, since, until, metrics, timeBasis, filters, reportTimezone } = params;
  const dataset = clickAeDataset(env.ENVIRONMENT);
  const coverage = aeCoverage(since);
  const querySince = coverage.truncated ? coverage.effectiveSince : since;
  const { rows, currencies } = await readThroughEdgeJson<{ rows: ReportRow[]; currencies: string[] }>(
    options.kv,
    await reportCacheKey("timeseries", env.ENVIRONMENT, [
      bucket,
      since,
      until,
      metrics,
      timeBasis,
      reportTimezone ?? "UTC",
      await filterCacheKey(filters),
    ]),
    reportTtlForWindow(until, metrics, env),
    async () => {
      const ae = await queryReport<ReportRow>(
        env.ANALYTICS_SQL,
        timeSeriesReportQuery(querySince, bucket, until, filters, dataset, reportTimezone),
      );
      if (!metrics || !env.DB) return { rows: ae, currencies: [] };
      const convTypes =
        options.conversionTypes ??
        (env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(env)).conversionTypes : undefined);
      const [conv, curList, rumByBucket] = await Promise.all([
        queryConversionBuckets(env.DB, bucket, since, until, filters, convTypes, timeBasis, reportTimezone),
        readReportCurrencies(env.DB, since, until, filters.campaignId, convTypes, timeBasis),
        loadRumVitalsByBucket(env.DB, {
          since: coverage.requestedSince,
          until,
          bucket,
          filters,
          reportTimezone,
        }),
      ]);
      return { rows: mergeRumIntoBucketRows(mergeBucketMetrics(ae, conv), rumByBucket), currencies: curList };
    },
  );
  return {
    ok: true,
    bucket,
    since,
    until: until ?? null,
    timeBasis,
    ...(currencies.length > 0 ? { currencies } : {}),
    coverage,
    metrics,
    conversion_metrics_available: metrics && Boolean(env.DB) && hasConversionMetrics([], filters),
    rows: mapRows(rows),
  };
}

interface DimensionOverParams {
  dim: Dim;
  since: string;
  until?: string;
  campaignId?: string;
  metrics: boolean;
  timeBasis: ConversionTimeBasis;
}

async function resolveConvTypes(
  env: Env,
  passed: MetricConversionType[] | undefined,
): Promise<MetricConversionType[] | undefined> {
  return passed ?? (env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(env)).conversionTypes : undefined);
}

async function loadDimensionClicks(
  env: Env,
  params: DimensionOverParams,
  querySince: string,
  dataset: ReturnType<typeof clickAeDataset>,
): Promise<ReportRow[]> {
  const baseRows = params.metrics
    ? await queryAllDimensionClicks(env.ANALYTICS_SQL, params.dim, querySince, params.until, params.campaignId, dataset)
    : mapDimensionRows(
        await queryReport<Record<string, unknown>>(
          env.ANALYTICS_SQL,
          params.until
            ? dimensionRangeQuery(params.dim, querySince, params.until, params.campaignId, undefined, dataset)
            : dimensionReportQuery(params.dim, querySince, params.campaignId, undefined, dataset),
        ),
        params.dim,
      );
  if (params.dim !== "offerId") return baseRows;
  const offerCtaClicks = await readProgressionOfferClicks(
    env.ANALYTICS_SQL,
    progressionRoleForEnv(env.ENVIRONMENT),
    querySince,
    { untilISO: params.until, campaignId: params.campaignId },
  );
  return mergeProgressionOfferClicks(baseRows, offerCtaClicks);
}

async function loadDimensionRangeOverReport(
  env: Env,
  params: DimensionOverParams & { until: string },
  querySince: string,
  coverage: ReturnType<typeof aeCoverage>,
  dataset: ReturnType<typeof clickAeDataset>,
  options: { kv?: EdgeJsonCache; conversionTypes?: MetricConversionType[] },
): Promise<DimensionOverResult> {
  const { dim, since, until, campaignId, metrics, timeBasis } = params;
  const { rows, currencies } = await readThroughEdgeJson<{ rows: ReportRow[]; currencies: string[] }>(
    options.kv,
    await reportCacheKey("dimension-range", env.ENVIRONMENT, [dim, since, until, campaignId, metrics, timeBasis]),
    reportTtlForWindow(until, metrics, env),
    async () => {
      const ae = await loadDimensionClicks(env, params, querySince, dataset);
      if (!metrics || !env.DB) return { rows: ae, currencies: [] };
      const convTypes = await resolveConvTypes(env, options.conversionTypes);
      const rumFilter = campaignId ? { campaignId } : undefined;
      const [conv, curList, rumRows] = await Promise.all([
        queryConversionDimension(env.DB, dim, since, until, campaignId, convTypes, timeBasis),
        readReportCurrencies(env.DB, since, until, campaignId, convTypes, timeBasis),
        RUM_SHARED_DIMENSIONS.has(dim)
          ? loadRumVitalsGrouped(env.DB, {
              since: coverage.requestedSince,
              until,
              dimensions: [dim],
              filters: rumFilter,
            })
          : Promise.resolve([]),
      ]);
      const merged = mergeDimensionMetrics(await overlayCosts(ae, dim, env.DB, since, until), conv, dim);
      return {
        rows: mergeRumIntoDimensionRows(merged, rumRows, dim),
        currencies: curList,
      };
    },
  );
  return {
    ok: true,
    dim,
    since,
    until,
    timeBasis,
    ...(currencies.length > 0 ? { currencies } : {}),
    coverage,
    metrics,
    rows: mapRows(rows),
  };
}

async function loadDimensionOpenOverReport(
  env: Env,
  params: DimensionOverParams,
  querySince: string,
  coverage: ReturnType<typeof aeCoverage>,
  dataset: ReturnType<typeof clickAeDataset>,
  options: { kv?: EdgeJsonCache; conversionTypes?: MetricConversionType[] },
): Promise<DimensionOverResult> {
  const { dim, since, campaignId, metrics } = params;
  const rows = await readThroughEdgeJson<ReportRow[]>(
    options.kv,
    await reportCacheKey("dimension", env.ENVIRONMENT, [
      campaignId ? `${dim}@${campaignId}` : dim,
      since,
      undefined,
      metrics,
    ]),
    reportTtlForWindow(undefined, metrics, env),
    async () => {
      const ae = await loadDimensionClicks(env, params, querySince, dataset);
      if (!metrics || !env.DB) return ae;
      const convTypes = await resolveConvTypes(env, options.conversionTypes);
      const rumFilter = campaignId ? { campaignId } : undefined;
      const [conv, rumRows] = await Promise.all([
        queryConversionDimension(env.DB, dim, since, undefined, campaignId, convTypes),
        RUM_SHARED_DIMENSIONS.has(dim)
          ? loadRumVitalsGrouped(env.DB, {
              since: coverage.requestedSince,
              dimensions: [dim],
              filters: rumFilter,
            })
          : Promise.resolve([]),
      ]);
      return mergeRumIntoDimensionRows(
        mergeDimensionMetrics(await overlayCosts(ae, dim, env.DB, since), conv, dim),
        rumRows,
        dim,
      );
    },
  );
  return { ok: true, dim, since, coverage, metrics, rows: mapRows(rows) };
}

export async function loadDimensionOverReport(
  env: Env,
  params: DimensionOverParams,
  options: { kv?: EdgeJsonCache; conversionTypes?: MetricConversionType[] } = {},
): Promise<DimensionOverResult> {
  const dataset = clickAeDataset(env.ENVIRONMENT);
  const coverage = aeCoverage(params.since);
  const querySince = coverage.truncated ? coverage.effectiveSince : params.since;
  if (params.until) {
    return loadDimensionRangeOverReport(
      env,
      { ...params, until: params.until },
      querySince,
      coverage,
      dataset,
      options,
    );
  }
  return loadDimensionOpenOverReport(env, params, querySince, coverage, dataset, options);
}
