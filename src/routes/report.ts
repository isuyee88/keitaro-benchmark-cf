import { reportCacheKey } from "../lib/report-cache-key";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { deleteSavedReport, listSavedReports, saveSavedReport, savedReportInputSchema } from "../lib/saved-reports";
// routes/report.ts —— 管理员 AE 报表读引擎 HTTP 路由（只读）。
// GET /api/report?campaign=<campaignId>   → 单 campaign 按 offer 聚合
// GET /api/report/over      ?dim=campaignId|offerId|... → 全局某维度聚合
// 仅测试/运维入口；数值走 AE 采样加权口径（report.ts）。
import { Hono } from "hono";
import { ENTITY_DIM_TABLES, type EntityLabelTable } from "../lib/entity-labels";
import { loadEntityLabelsCached } from "../lib/entity-labels-cache";
import { safeQueryError } from "../lib/query-error";
import {
  hasConversionMetrics,
  isRumOnlyQuery,
  RUM_ONLY_DIMENSIONS,
  RUM_SHARED_DIMENSIONS,
} from "../../shared/report-capabilities";
import type { Env } from "../types";
import { rangeHistoricalCacheTtlSeconds, rangeLiveCacheTtlSeconds } from "../lib/env-tuning";
import { requireAdmin } from "../lib/auth";
import { isValidSince, sinceFromQuery, startOfReportDay } from "../lib/time";
import {
  networkReport,
  queryAllClickGroups,
  queryTrendDimensionPage,
  readWorkbenchIds,
  readWorkbenchMetrics,
  workbenchReadError,
  workbenchWindow,
  workbenchHasMembers,
  type TrendDimensionRow,
} from "../lib/report-object";
import { workbenchEntityFilter, type WorkbenchEntityName } from "../lib/entities";
import { adminReadMode, adminReadSession, parseD1Bookmark } from "../lib/hot-path-session";
import { dimensionRange } from "../lib/stats-range";
import {
  campaignReportQuery,
  groupedDimensionQuery,
  isGroupingDim,
  queryReport,
  mapRows,
  mapGroupRows,
  type GroupedRow,
  type GroupingDim,
  type ReportFilters,
  type ReportRow,
  type Dim,
  type Bucket,
  DIMS,
  TIME_DIMS,
  BUCKETS,
} from "../lib/report";
import {
  mergeGroupedMetrics,
  queryGroupedConversions,
  withDerivedMetrics,
  type ConversionTimeBasis,
} from "../lib/report-metrics";
import { clickAeDataset } from "../lib/ae-dataset";
import {
  aeCoverage,
  filterCacheKey,
  loadDimensionOverReport,
  loadTimeSeriesOverReport,
  mergeRumIntoGroupedRows,
  readReportCurrencies,
  reportTtlForWindow,
} from "../lib/report-over";
import { loadRumVitalsGrouped } from "../lib/rum-vitals-query";
import { loadPlacementBehaviorGrouped, mergeBehaviorIntoGroupedRows } from "../lib/placement-behavior-report";
import {
  edgeCache,
  observeEdgeCache,
  readThroughEdgeJson,
  serverTimingRecorder,
  type EdgeJsonCache,
} from "../lib/edge-cache";

export const report = new Hono<{ Bindings: Env }>();
report.use("*", requireAdmin);

// #492：Create Report 报表配置持久化（GET / POST / DELETE /api/report/saved）。
report.get("/saved", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.DB) return c.json({ ok: false, error: "database unavailable" }, 503);
  try {
    const reports = await listSavedReports(c.env.DB);
    return c.json({ ok: true, reports });
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

report.post("/saved", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.DB) return c.json({ ok: false, error: "database unavailable" }, 503);
  const raw = await c.req.json().catch(() => null);
  const parsed = savedReportInputSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, status: 400, error: "invalid saved report payload", issues: parsed.error.issues }, 400);
  }
  try {
    const { report: saved, reports } = await saveSavedReport(c.env.DB, parsed.data);
    return c.json({ ok: true, report: saved, reports }, 201);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/limit|budget/.test(msg)) return c.json({ ok: false, status: 409, error: msg }, 409);
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

report.delete("/saved/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.DB) return c.json({ ok: false, error: "database unavailable" }, 503);
  const id = c.req.param("id").trim();
  if (!id || id.length > 64) return c.json({ ok: false, status: 400, error: "bad id" }, 400);
  try {
    const { deleted, reports } = await deleteSavedReport(c.env.DB, id);
    if (!deleted) return c.json({ ok: false, status: 404, error: "saved report not found" }, 404);
    return c.json({ ok: true, reports });
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

/** Report cache with an observable `Server-Timing: rc;desc=hit|miss|off` per read (#665 M1 release check). */
const reportCache = (c: Parameters<typeof serverTimingRecorder>[0]) =>
  observeEdgeCache(edgeCache(), serverTimingRecorder(c));

const MAX_CAMPAIGN_ID = 128;
const GROUPING_DIMS_JOIN = [...DIMS, ...TIME_DIMS, "rumHost", "rumPath"].join(",");
const RUM_FILTER_DIMS = new Set([...RUM_SHARED_DIMENSIONS, ...RUM_ONLY_DIMENSIONS]);
const RUM_COMPATIBLE_GROUP_DIMS = new Set([...RUM_FILTER_DIMS, ...TIME_DIMS]);

function canQueryRumForGroup(dims: string[], filters: Record<string, string | undefined>): boolean {
  return (
    dims.every((d) => RUM_COMPATIBLE_GROUP_DIMS.has(d)) &&
    Object.entries(filters).every(([k, v]) => !v || RUM_FILTER_DIMS.has(k))
  );
}

async function loadRumOnlyGroupPage(
  db: D1Database | undefined,
  params: {
    since: string;
    until?: string;
    dims: string[];
    filters: Record<string, string>;
    reportTz: string;
    limit: number;
    offset: number;
  },
): Promise<{ page: GroupedRow[]; hasMore: boolean; currencies: string[] }> {
  if (!db) return { page: [], hasMore: false, currencies: [] };
  const rumRows = await loadRumVitalsGrouped(db, {
    since: params.since,
    until: params.until,
    dimensions: params.dims,
    filters: params.filters,
    reportTimezone: params.reportTz,
    limit: params.limit + 1,
    offset: params.offset,
  });
  const hasMore = rumRows.length > params.limit;
  const slice = hasMore ? rumRows.slice(0, params.limit) : rumRows;
  const page: GroupedRow[] = slice.map((r) =>
    withDerivedMetrics({
      values: params.dims.map((d) => r.key[d] ?? ""),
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
  return { page, hasMore, currencies: [] };
}

function parseTimeBasis(raw: string | undefined): ConversionTimeBasis | null {
  if (raw === undefined || raw === "") return "conversion";
  if (raw === "conversion" || raw === "click") return raw;
  return null;
}

async function cachedRows<T>(
  kv: EdgeJsonCache | undefined,
  key: string,
  ttl: number,
  compute: () => Promise<T>,
): Promise<T> {
  return readThroughEdgeJson(kv, key, ttl, compute);
}

report.get("/", async (c) => {
  const dataset = clickAeDataset(c.env.ENVIRONMENT);
  const campaign = c.req.query("campaign");
  if (!campaign) return c.json({ ok: false, error: "need ?campaign=" }, 400);
  if (campaign.length > MAX_CAMPAIGN_ID)
    return c.json({ ok: false, error: `campaign too long (max ${MAX_CAMPAIGN_ID})` }, 400);
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const since = sinceFromQuery(rawSince);
  const coverage = aeCoverage(since);
  const querySince = coverage.truncated ? coverage.effectiveSince : since;
  try {
    // campaign 报表也走 KV：键独立命名空间，避免与 /over 维度缓存互撞。
    const rows = await cachedRows(
      reportCache(c),
      await reportCacheKey("campaign", c.env.ENVIRONMENT, [campaign, since]),
      reportTtlForWindow(undefined, false, c.env),
      () => queryReport<ReportRow>(c.env.ANALYTICS_SQL, campaignReportQuery(campaign, querySince, dataset)),
    );
    return c.json({ ok: true, campaign, since, coverage, rows: mapRows(rows) });
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

report.get("/over", async (c) => {
  const dataset = clickAeDataset(c.env.ENVIRONMENT);
  const bucketRaw = c.req.query("bucket");
  const bucket = bucketRaw as Bucket | undefined;
  if (bucketRaw && !BUCKETS.includes(bucket!)) {
    return c.json({ ok: false, error: `bad ?bucket=, one of ${BUCKETS.join(",")}` }, 400);
  }
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const since = sinceFromQuery(rawSince);
  const coverage = aeCoverage(since);
  const querySince = coverage.truncated ? coverage.effectiveSince : since;
  const metrics = c.req.query("metrics") === "1";
  // #53 可选窗口上界（时间序列模式与 dim 模式共用；空=无上界）。
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawUntil)) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);
  if (rawUntil && Date.parse(rawUntil) <= Date.parse(since)) {
    return c.json({ ok: false, error: "until_iso must be after since_iso" }, 400);
  }
  const until = rawUntil || undefined;
  const timeBasis = parseTimeBasis(c.req.query("time_basis"));
  if (!timeBasis) {
    return c.json({ ok: false, error: "bad ?time_basis=, conversion|click" }, 400);
  }

  // #498 维度分组趋势：?bucket=..&dim=.. 同时存在时按「维度值 × 时间桶」出对比序列（默认 Top-10）。
  // 与时间序列分支同源校验（since/until/过滤器/指标旗标）；dim 必须命中 DIMS 白名单。
  const groupDim = c.req.query("dim") as Dim | undefined;
  if (bucket && groupDim) {
    if (!DIMS.includes(groupDim)) {
      return c.json({ ok: false, error: `bad ?dim=, one of ${DIMS.join(",")}` }, 400);
    }
    const rawLimit = c.req.query("limit");
    const limit = rawLimit ? Number(rawLimit) : 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      return c.json({ ok: false, error: "bad ?limit=, 1..20" }, 400);
    }
    const filters = parseFilters(c);
    if (!filters) return c.json({ ok: false, error: "filter too long (max 128)" }, 400);
    if (filters.rumHost || filters.rumPath) {
      return c.json({ ok: false, error: "rumHost/rumPath filters are only supported in Create Report" }, 400);
    }
    const campaignId = c.req.query("campaign_id");
    if (campaignId && campaignId.length > MAX_CAMPAIGN_ID) {
      return c.json({ ok: false, error: `campaign_id too long (max ${MAX_CAMPAIGN_ID})` }, 400);
    }
    if (campaignId && filters.campaignId && campaignId !== filters.campaignId) {
      return c.json({ ok: false, error: "conflicting campaign filters" }, 400);
    }
    const selectedFilters = campaignId ? { ...filters, campaignId } : filters;
    const runtimeSettings = c.env.DOMAIN_CONFIG_CACHE ? await loadRuntimeSettings(c.env) : undefined;
    const conversionTypes = runtimeSettings?.conversionTypes;
    const reportTz = runtimeSettings?.main.reportTimezone ?? "Asia/Shanghai";
    try {
      const { rows, values } = await cachedRows<{ rows: TrendDimensionRow[]; values: string[] }>(
        reportCache(c),
        await reportCacheKey("trends-dim", c.env.ENVIRONMENT, [
          bucket,
          groupDim,
          since,
          until,
          metrics,
          reportTz,
          await filterCacheKey(selectedFilters),
          limit,
        ]),
        reportTtlForWindow(until, metrics, c.env),
        () =>
          queryTrendDimensionPage(
            c.env.ANALYTICS_SQL,
            c.env.DB,
            groupDim,
            bucket,
            since,
            until,
            metrics,
            selectedFilters,
            limit,
            conversionTypes,
            dataset,
            reportTz,
          ),
      );
      let labels: Record<string, Record<string, string>> = {};
      const labelTable = ENTITY_DIM_TABLES[groupDim];
      if (labelTable && c.env.DB && values.length > 0) {
        const entityLabels = await loadEntityLabelsCached(c.env, { [labelTable]: values });
        labels = { [groupDim]: entityLabels[labelTable] ?? {} };
      }
      return c.json({
        ok: true,
        dim: groupDim,
        bucket,
        since,
        until: until ?? null,
        coverage,
        metrics,
        limit,
        conversion_metrics_available: metrics && Boolean(c.env.DB) && hasConversionMetrics([groupDim], selectedFilters),
        rows,
        labels,
      });
    } catch {
      return c.json({ ok: false, ...safeQueryError(c) }, 502);
    }
  }

  // G7b 时间序列模式：?bucket=hour|day|month|weekday，返回全局时间桶序列（dim 不参与分组，可省略）。
  // F4：metrics=1 时并行读 D1 conversions（approved），按桶合并 revenue/conversions。
  if (bucket) {
    const filters = parseFilters(c);
    if (!filters) return c.json({ ok: false, error: "filter too long (max 128)" }, 400);
    if (filters.rumHost || filters.rumPath) {
      return c.json({ ok: false, error: "rumHost/rumPath filters are only supported in Create Report" }, 400);
    }
    const campaignId = c.req.query("campaign_id");
    if (campaignId && campaignId.length > MAX_CAMPAIGN_ID) {
      return c.json({ ok: false, error: `campaign_id too long (max ${MAX_CAMPAIGN_ID})` }, 400);
    }
    if (campaignId && filters.campaignId && campaignId !== filters.campaignId) {
      return c.json({ ok: false, error: "conflicting campaign filters" }, 400);
    }
    const selectedFilters = campaignId ? { ...filters, campaignId } : filters;
    const reportTz = c.env.DOMAIN_CONFIG_CACHE
      ? (await loadRuntimeSettings(c.env)).main.reportTimezone
      : "Asia/Shanghai";
    try {
      return c.json(
        await loadTimeSeriesOverReport(
          c.env,
          { bucket, since, until, metrics, timeBasis, filters: selectedFilters, reportTimezone: reportTz },
          { kv: reportCache(c) },
        ),
      );
    } catch {
      return c.json({ ok: false, ...safeQueryError(c) }, 502);
    }
  }
  const dim = c.req.query("dim") as Dim | undefined;
  if (!dim || !DIMS.includes(dim)) return c.json({ ok: false, error: `need ?dim= one of ${DIMS.join(",")}` }, 400);
  const campaignId = c.req.query("campaign_id") || undefined;
  if (campaignId && campaignId.length > MAX_CAMPAIGN_ID) {
    return c.json({ ok: false, error: `campaign_id too long (max ${MAX_CAMPAIGN_ID})` }, 400);
  }
  // #46 E01：workbench 作用域白名单——实体名 ↔ 维度键一一对应，metrics=1 才接受。
  const SCOPE_DIM: Record<string, string> = {
    campaigns: "campaignId",
    offers: "offerId",
    landings: "landingId",
    sources: "sourceId",
  };
  const scopeName = c.req.query("entity_scope");
  if (scopeName !== undefined) {
    if (!(scopeName in SCOPE_DIM) || dim !== SCOPE_DIM[scopeName] || !metrics)
      return c.json(
        { ok: false, error: `entity_scope=${scopeName} requires dim=${SCOPE_DIM[scopeName] ?? "?"} and metrics=1` },
        400,
      );
    const rawFresh = c.req.query("fresh");
    if (rawFresh !== undefined && !["0", "1"].includes(rawFresh))
      return c.json({ ok: false, error: "bad ?fresh=, 0|1" }, 400);
    const window = workbenchWindow(rawSince, rawUntil);
    if (!window) return c.json({ ok: false, error: "invalid workbench date range" }, 400);
    if (!c.env.DB) return c.json({ ok: false, error: "D1 unavailable" }, 503);
    const fresh = rawFresh === "1";
    const filter = workbenchEntityFilter((key) => c.req.query(key));
    try {
      // #46-C21：会话初始化（adminReadSession/withSession 可能同步失败）纳入安全异常边界。
      const bookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
      const db = fresh ? c.env.DB : adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), bookmark);
      // #46：Campaigns/Offers/Landings 默认 scope 下列表仍可分页到 >20k 实体——不按全量匹配 ID 取数
      //（会触发 20,000 成员上限 502），改为对“有点击或转化”的候选做分批成员核实；AE 分组 20k 保护不变。
      const denseScope = scopeName === "campaigns" || scopeName === "offers" || scopeName === "landings";
      if (denseScope && !(await workbenchHasMembers(db, scopeName as WorkbenchEntityName, filter))) {
        // 零匹配不依赖 AE/转化：同一 D1 读取会话内先做有界存在性判定，空集合直接空结果、聚合调用为零。
        return c.json({
          ok: true,
          dim,
          since: window.since,
          ...(window.until ? { until: window.until } : {}),
          coverage: aeCoverage(window.since),
          metrics,
          rows: [],
        });
      }
      const ids = denseScope ? [] : await readWorkbenchIds(db, scopeName as WorkbenchEntityName, filter);
      const rows = denseScope
        ? await readWorkbenchMetrics(c.env, db, scopeName as WorkbenchEntityName, [], window, fresh, campaignId, filter)
        : await readWorkbenchMetrics(c.env, db, scopeName as WorkbenchEntityName, ids, window, fresh, campaignId);
      return c.json({
        ok: true,
        dim,
        since: window.since,
        ...(window.until ? { until: window.until } : {}),
        coverage: aeCoverage(window.since),
        metrics,
        rows: mapRows(rows),
      });
    } catch (error) {
      // #46-C20：已知范围上限保持既有稳定可执行说明；AE/D1 未知异常走 E 的安全映射
      // （code=query_failed + request_id + 脱敏日志），不输出原始错误、不把未知错误伪装成空行。
      const known = workbenchReadError(error);
      if (known.startsWith("more than 20000 matching entities") || known.startsWith("report exceeds 20000 groups")) {
        return c.json({ ok: false, error: known }, 502);
      }
      const failure = safeQueryError(c);
      return c.json(
        {
          ok: false,
          ...failure,
          ...(scopeName === "sources" ? { error: known } : {}),
        },
        502,
      );
    }
  }
  try {
    return c.json(
      await loadDimensionOverReport(
        c.env,
        { dim, since, until, campaignId, metrics, timeBasis },
        { kv: reportCache(c) },
      ),
    );
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

/** 解析 filter_<dim>=value（接受 DIMS + RUM_ONLY_DIMENSIONS 白名单，长度 ≤128）。 */
function parseFilters(c: {
  req: { query: (k: string) => string | undefined };
}): (ReportFilters & Record<string, string>) | null {
  const out: ReportFilters & Record<string, string> = {};
  for (const dim of [...DIMS, ...RUM_ONLY_DIMENSIONS]) {
    const v = c.req.query(`filter_${dim}`);
    if (!v) continue;
    if (v.length > 128) return null;
    out[dim] = v;
  }
  return out;
}

// Create report：多维度分组 + 可选过滤 + F4 指标。
// GET /api/report/group?dims=offerId,campaignId&since_iso=&metrics=1&filter_country=US
//                        &limit=2000&offset=0   ← #36 分页（默认 limit 500 保持旧行为）
report.get("/group", async (c) => {
  const dataset = clickAeDataset(c.env.ENVIRONMENT);
  const rawDims = c.req.query("dims");
  const dims = [
    ...new Set(
      (rawDims ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (dims.length === 0 || dims.length > 5) {
    return c.json({ ok: false, error: "need ?dims= 1..5 comma-separated dimensions" }, 400);
  }
  if (dims.some((d) => !isGroupingDim(d) && !RUM_ONLY_DIMENSIONS.has(d))) {
    return c.json({ ok: false, error: `bad ?dims=, one of ${GROUPING_DIMS_JOIN}` }, 400);
  }
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const since = sinceFromQuery(rawSince);
  const coverage = aeCoverage(since);
  const querySince = coverage.truncated ? coverage.effectiveSince : since;
  // #53 可选窗口上界（左闭右开，与 /over dim 模式同校验）：空=不设上界（旧行为）。
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawUntil)) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);
  if (rawUntil && Date.parse(rawUntil) <= Date.parse(since)) {
    return c.json({ ok: false, error: "until_iso must be after since_iso" }, 400);
  }
  const until = rawUntil || undefined;
  const timeBasis = parseTimeBasis(c.req.query("time_basis"));
  if (!timeBasis) {
    return c.json({ ok: false, error: "bad ?time_basis=, conversion|click" }, 400);
  }
  const metrics = c.req.query("metrics") === "1";
  const filters = parseFilters(c);
  if (!filters) return c.json({ ok: false, error: "filter too long (max 128)" }, 400);
  const rumOnly = isRumOnlyQuery(dims, filters);
  if (rumOnly) {
    const badDims = dims.filter((d) => !RUM_COMPATIBLE_GROUP_DIMS.has(d));
    const badFilters = Object.entries(filters)
      .filter(([k, v]) => Boolean(v) && !RUM_FILTER_DIMS.has(k))
      .map(([k]) => k);
    if (badDims.length > 0 || badFilters.length > 0) {
      return c.json(
        {
          ok: false,
          error: `rumHost/rumPath cannot be combined with click/conversion-only dimensions or filters: ${[...badDims, ...badFilters].join(",")}`,
        },
        400,
      );
    }
  }
  // #36：分页参数（AE SQL 要求 LIMIT/OFFSET 为字面量，故路由严格校验后内插）。
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : 500;
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) {
    return c.json({ ok: false, error: "bad ?limit=, 1..2000" }, 400);
  }
  const rawOffset = c.req.query("offset");
  const offset = rawOffset ? Number(rawOffset) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
    return c.json({ ok: false, error: "bad ?offset=, 0..100000" }, 400);
  }

  const reportTz = c.env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(c.env)).main.reportTimezone : "Asia/Shanghai";
  const sortedFilters = await filterCacheKey(filters);
  const key = await reportCacheKey("group", c.env.ENVIRONMENT, [
    dims,
    since,
    until,
    metrics,
    timeBasis,
    reportTz,
    sortedFilters,
    limit,
    offset,
  ]);

  try {
    // 缓存整页 + has_more 探测位；分组数 ≤ limit 时 hasMore=false（真实末页）。
    const { page, hasMore, currencies } = await cachedRows<{
      page: GroupedRow[];
      hasMore: boolean;
      currencies: string[];
    }>(reportCache(c), key, reportTtlForWindow(until, metrics, c.env), async () => {
      if (rumOnly) {
        return loadRumOnlyGroupPage(c.env.DB, {
          since: coverage.requestedSince,
          until,
          dims,
          filters,
          reportTz,
          limit,
          offset,
        });
      }
      const convTypes =
        metrics && c.env.DB && c.env.DOMAIN_CONFIG_CACHE
          ? (await loadRuntimeSettings(c.env)).conversionTypes
          : undefined;
      const conv =
        metrics && c.env.DB
          ? await queryGroupedConversions(
              c.env.DB,
              dims as GroupingDim[],
              since,
              filters,
              until,
              convTypes,
              timeBasis,
              reportTz,
            )
          : null;
      const curList =
        metrics && c.env.DB
          ? await readReportCurrencies(c.env.DB, since, until, filters.campaignId, convTypes, timeBasis)
          : [];
      if (conv) {
        const [clicks, rumRows, behaviorByKey] = await Promise.all([
          queryAllClickGroups(
            c.env.ANALYTICS_SQL,
            dims as GroupingDim[],
            querySince,
            filters,
            until,
            dataset,
            reportTz,
          ),
          c.env.DB && canQueryRumForGroup(dims, filters)
            ? loadRumVitalsGrouped(c.env.DB, {
                since: coverage.requestedSince,
                until,
                dimensions: dims,
                filters,
                reportTimezone: reportTz,
              })
            : Promise.resolve([]),
          loadPlacementBehaviorGrouped(c.env.DB, dims, filters),
        ]);
        const merged = mergeBehaviorIntoGroupedRows(
          mergeRumIntoGroupedRows(mergeGroupedMetrics(clicks, conv), rumRows, dims),
          behaviorByKey,
        ).sort((a, b) => b.clicks - a.clicks || JSON.stringify(a.values).localeCompare(JSON.stringify(b.values)));
        return {
          page: merged.slice(offset, offset + limit),
          hasMore: merged.length > offset + limit,
          currencies: curList,
        };
      }
      const [ae, behaviorByKey] = await Promise.all([
        queryReport<Record<string, unknown>>(
          c.env.ANALYTICS_SQL,
          groupedDimensionQuery(
            dims as GroupingDim[],
            querySince,
            filters,
            { limit, offset },
            until,
            dataset,
            reportTz,
          ),
        ),
        loadPlacementBehaviorGrouped(c.env.DB, dims, filters),
      ]);
      const hasMore = ae.length > limit;
      const base = mergeBehaviorIntoGroupedRows(
        mapGroupRows(hasMore ? ae.slice(0, limit) : ae, dims as GroupingDim[]),
        behaviorByKey,
      );
      if (!metrics || !c.env.DB) return { page: base, hasMore, currencies: [] };
      return { page: base, hasMore, currencies: curList };
    });
    const refs: Partial<Record<EntityLabelTable, string[]>> = {};
    dims.forEach((dim, index) => {
      const table = ENTITY_DIM_TABLES[dim];
      if (!table) return;
      refs[table] = page.map((row) => row.values[index] ?? "").filter(Boolean);
    });
    const entityLabels = await loadEntityLabelsCached(c.env, refs);
    const labels = Object.fromEntries(
      dims.filter((dim) => ENTITY_DIM_TABLES[dim]).map((dim) => [dim, entityLabels[ENTITY_DIM_TABLES[dim]] ?? {}]),
    );
    return c.json({
      ok: true,
      dims,
      since,
      until: until ?? null,
      timeBasis,
      ...(currencies.length > 0 ? { currencies } : {}),
      coverage,
      metrics,
      filters,
      conversion_metrics_available: metrics && Boolean(c.env.DB) && hasConversionMetrics(dims, filters),
      limit,
      offset,
      has_more: hasMore,
      rows: page,
      labels,
    });
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

// D1 membership aggregation is intentionally separate from AE/rollup dimensions.
report.get("/networks", async (c) => {
  const dataset = clickAeDataset(c.env.ENVIRONMENT);
  const rawSince = c.req.query("since_iso");
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawSince) || !isValidSince(rawUntil))
    return c.json({ ok: false, error: "ISO-8601 date required" }, 400);
  const since = sinceFromQuery(rawSince);
  if (rawUntil && Date.parse(rawUntil) <= Date.parse(since))
    return c.json({ ok: false, error: "until_iso must be after since_iso" }, 400);
  if (!c.env.DB) return c.json({ ok: false, error: "D1 unavailable" }, 503);
  const entityScope = c.req.query("entity_scope");
  if (entityScope !== undefined && entityScope !== "networks")
    return c.json({ ok: false, error: "expected entity_scope=networks" }, 400);
  const filter = workbenchEntityFilter((key) => c.req.query(key));
  if (entityScope || filter.search || filter.state || filter.group) {
    const rawFresh = c.req.query("fresh");
    if (rawFresh !== undefined && !["0", "1"].includes(rawFresh))
      return c.json({ ok: false, error: "bad ?fresh=, 0|1" }, 400);
    const window = workbenchWindow(rawSince, rawUntil);
    if (!window) return c.json({ ok: false, error: "invalid workbench date range" }, 400);
    const fresh = rawFresh === "1";
    const bookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
    const db = fresh ? c.env.DB : adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), bookmark);
    try {
      const ids = await readWorkbenchIds(db, "networks", filter);
      const rows = await readWorkbenchMetrics(c.env, db, "networks", ids, window, fresh);
      return c.json({
        ok: true,
        since: window.since,
        until: window.until ?? null,
        attribution: "current-offer-membership",
        rows,
      });
    } catch (error) {
      return c.json({ ok: false, error: workbenchReadError(error) }, 502);
    }
  }
  try {
    const rows = await cachedRows(
      reportCache(c),
      await reportCacheKey("networks", c.env.ENVIRONMENT, [since, rawUntil]),
      reportTtlForWindow(rawUntil || undefined, true, c.env),
      async () =>
        networkReport(
          c.env.DB,
          c.env.ANALYTICS_SQL,
          since,
          rawUntil || undefined,
          dataset,
          c.env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(c.env)).conversionTypes : undefined,
        ),
    );
    return c.json({ ok: true, since, until: rawUntil ?? null, attribution: "current-offer-membership", rows });
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});

/** until 按 5 分钟向下取整：与 since 同粒度，避免「当前时刻」让 KV 缓存每请求都 miss。 */
const UNTIL_BUCKET_MS = 5 * 60_000;
function bucketUntil(ms: number): number {
  return Math.floor(ms / UNTIL_BUCKET_MS) * UNTIL_BUCKET_MS;
}

// M5 分层范围报表：历史读 D1（可 >90 天），今天读 AE（5 分钟 KV 缓存），跨天合并。
// GET /api/report/range?dim=&since_iso=&until_iso=
report.get("/range", async (c) => {
  const dim = c.req.query("dim") as Dim | undefined;
  if (!dim || !DIMS.includes(dim)) return c.json({ ok: false, error: `need ?dim= one of ${DIMS.join(",")}` }, 400);
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawUntil)) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);

  const now = Date.now();
  // #对标：#434 报表时区可配置。bank 边界按设置 IANA 计算；默认 Asia/Shanghai 与历史一致。
  const reportTz = c.env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(c.env)).main.reportTimezone : "Asia/Shanghai";
  const todayStartUtc = Date.parse(startOfReportDay(now, reportTz));
  const since = sinceFromQuery(rawSince);
  const until = rawUntil
    ? new Date(Math.min(Date.parse(rawUntil), now)).toISOString()
    : new Date(bucketUntil(now)).toISOString();
  if (Date.parse(until) <= Date.parse(since)) {
    return c.json({ ok: false, error: "until_iso must be after since_iso" }, 400);
  }

  const rawLimit = c.req.query("limit");
  const limit = rawLimit === undefined ? 200 : Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2000) {
    return c.json({ ok: false, error: "bad ?limit= (1..2000 integer required)" }, 400);
  }
  const rawOffset = c.req.query("offset");
  const offset = rawOffset === undefined ? 0 : Number(rawOffset);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return c.json({ ok: false, error: "bad ?offset= (>=0 integer required)" }, 400);
  }

  const historical = Date.parse(until) <= todayStartUtc;
  const ttl = historical ? rangeHistoricalCacheTtlSeconds(c.env) : rangeLiveCacheTtlSeconds(c.env);
  const cacheKey = await reportCacheKey("historical-range", c.env.ENVIRONMENT, [
    dim,
    since,
    until,
    reportTz,
    limit,
    offset,
  ]);

  try {
    const body = await cachedRows(reportCache(c), cacheKey, ttl, async () => {
      const out = await dimensionRange(c.env, dim, since, until, now, reportTz, { limit, offset });
      return { ok: true as const, dim, since, until, ...out };
    });
    return c.json(body);
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});
