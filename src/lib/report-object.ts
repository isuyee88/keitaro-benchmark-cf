import type { Bucket, GroupingDim, MetricConversionType, ReportQuery } from "./report";
import { executeBatch, prepareStmt, queryAll } from "../infra/db";
import { CACHE_TTL } from "./cache";
// Object reports deliberately use current D1 offer membership (see docs/report-metrics.md).
import {
  conversionMetricConditions,
  groupedDimensionQuery,
  dimensionReportQuery,
  dimensionRangeQuery,
  mapDimensionRows,
  shiftedBucketExpr,
  type ReportRow,
  mapGroupRows,
  queryReport,
  type Dim,
  type GroupedRow,
  type ReportFilters,
} from "./report";
import {
  applyCostCorrections,
  CONVERSION_DIM_COL,
  d1ShiftedBucketExpr,
  mergeDimensionMetrics,
  mergeGroupedMetrics,
  mergeRumIntoDimensionRows,
  queryConversionDimension,
  withDerivedMetrics,
  type ConversionMetricRow,
  type MetricQuery,
} from "./report-metrics";
import { loadRumVitalsGrouped, type RumGroupedRow } from "./rum-vitals-query";
import { BLOCKED_INDEX_EXCLUSION, clickAeTable } from "./ae-dataset";
import { loadLedgerOverlay } from "./cost-ledger";
import {
  workbenchEntityExists,
  workbenchEntityIds,
  workbenchEntityMembership,
  type WorkbenchEntityFilter,
  type WorkbenchEntityName,
} from "./entities";
import { reportCacheKey } from "./report-cache-key";
import { loadRuntimeSettings } from "./runtime-settings";
import { applyTrafficLossToRows, loadSourceTrafficLoss } from "./source-traffic-loss";
import { isValidSince, sinceFromQuery } from "./time";
import type { Env } from "../types";
import { edgeCache } from "./edge-cache";
import { CLICK_AE_DATASETS, clickAeDataset, type ClickAeDataset } from "./ae-dataset";

const PAGE_SIZE = 2000;
const MAX_GROUPS = 20000;
const GROUP_LIMIT_MESSAGE = "report exceeds 20000 groups; narrow the date range or filters";
class ReportGroupLimitError extends Error {
  constructor() {
    super(GROUP_LIMIT_MESSAGE);
  }
}
/** Complete aggregation or a visible error: never publish a truncated object total. */
export async function queryAllClickGroups(
  ai: AnalyticsSQLBinding,
  dims: GroupingDim[],
  since: string,
  filters?: ReportFilters,
  until?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): Promise<GroupedRow[]> {
  const rows: GroupedRow[] = [];
  for (let offset = 0; offset <= MAX_GROUPS; offset += PAGE_SIZE) {
    const page = await queryReport<Record<string, unknown>>(
      ai,
      groupedDimensionQuery(dims, since, filters, { limit: PAGE_SIZE, offset }, until, dataset, reportTimezone),
    );
    if (offset + page.length > MAX_GROUPS) throw new ReportGroupLimitError();
    rows.push(...mapGroupRows(page.slice(0, PAGE_SIZE), dims));
    if (page.length <= PAGE_SIZE) return rows;
  }
  throw new ReportGroupLimitError();
}

export async function networkReport(
  db: D1Database,
  ai: AnalyticsSQLBinding,
  since: string,
  until?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  types?: MetricConversionType[],
  scope?: { ids: string[]; clicks: Promise<GroupedRow[]> },
) {
  const [networkIds, offerRows, clicks, conversions] = await Promise.all([
    scope?.ids ??
      queryAll<{ id: string }>(db, "SELECT CAST(id AS TEXT) AS id FROM networks").then((rows) =>
        rows.map((row) => row.id),
      ),
    queryAll<{ id: string; network_id: string }>(
      db,
      "SELECT CAST(id AS TEXT) AS id, network_id FROM offers WHERE network_id IS NOT NULL",
    ),
    scope?.clicks ?? queryAllClickGroups(ai, ["offerId"], since, undefined, until, dataset),
    queryConversionDimension(db, "offerId", since, until, undefined, types),
  ]);
  const memberships = new Map(offerRows.map((o) => [String(o.id), String(o.network_id)]));
  const metrics = mergeGroupedMetrics(
    clicks,
    conversions.map((c) => ({ ...c, values: [c.value] })),
  );
  const empty = {
    clicks: 0,
    uniques: 0,
    cost: 0,
    conversions: 0,
    sales: 0,
    leads: 0,
    rejected: 0,
    revenue: 0,
    payout: 0,
    offers: 0,
  };
  const initial = new Map(networkIds.map((id) => [String(id), { ...empty, networkId: String(id) }]));
  for (const networkId of memberships.values()) {
    const row = initial.get(networkId);
    if (row) initial.set(networkId, { ...row, offers: row.offers + 1 });
  }
  for (const metric of metrics) {
    const networkId = memberships.get(metric.values[0]);
    const row = networkId ? initial.get(networkId) : undefined;
    if (!row || !networkId) continue;
    initial.set(networkId, {
      ...row,
      clicks: row.clicks + metric.clicks,
      uniques: row.uniques + metric.uniques,
      cost: row.cost + metric.cost,
      conversions: row.conversions + (metric.conversions ?? 0),
      sales: row.sales + (metric.sales ?? 0),
      leads: row.leads + (metric.leads ?? 0),
      rejected: row.rejected + (metric.rejected ?? 0),
      revenue: row.revenue + (metric.revenue ?? 0),
      payout: row.payout + (metric.payout ?? 0),
    });
  }
  return [...initial.values()].map((row) => withDerivedMetrics(row));
}

export async function queryAllDimensionClicks(
  ai: AnalyticsSQLBinding,
  dim: Dim,
  since: string,
  until?: string,
  campaignId?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): Promise<ReportRow[]> {
  const rows: ReportRow[] = [];
  for (let offset = 0; offset <= MAX_GROUPS; offset += PAGE_SIZE) {
    const options = { limit: PAGE_SIZE, offset };
    const query = until
      ? dimensionRangeQuery(dim, since, until, campaignId, options, dataset)
      : dimensionReportQuery(dim, since, campaignId, options, dataset);
    const page = await queryReport<ReportRow>(ai, query);
    if (offset + page.length > MAX_GROUPS) throw new ReportGroupLimitError();
    rows.push(...mapDimensionRows(page.slice(0, PAGE_SIZE), dim));
    if (page.length <= PAGE_SIZE) return rows;
  }
  throw new ReportGroupLimitError();
}

/**
 * #135 成本回写 overlay：在维度/指标合并前，把账本里与 [from, until) 重叠的最新 run
 * 按维度键把 AE 成本绝对覆盖一次（applyCostCorrections）。账本缺失/读取失败 → 原样返回
 * （报表在 overlay 故障时降级，不阻塞）。
 * #145 来源 traffic_loss：仅对 sourceId 维度应用——把该来源的 traffic_loss% 成本从 ROI
 * 成本侧剔除（applyTrafficLossToRows），与 ledger overlay 在同一「来源成本一次性应用」边界。
 */
export async function overlayCosts(
  rows: ReportRow[],
  dim: Dim,
  db: D1Database | undefined,
  from: string,
  until?: string,
): Promise<ReportRow[]> {
  // 只在 D1 归因维度上应用（成本 overlay 绑定财务/归因路径；非归因维度不触碰 DB）。
  if (!db || rows.length === 0 || !CONVERSION_DIM_COL[dim]) return rows;
  try {
    const overlay = await loadLedgerOverlay(db, { fromISO: from, untilISO: until });
    const withLedger =
      Object.keys(overlay).length > 0 ? applyCostCorrections(rows, overlay, (r) => String(r[dim] ?? "")) : rows;
    // #145：来源 dimension 再叠加 traffic_loss 成本剔除。loadSourceTrafficLoss 只查 loss>0 行；
    // 查询失败按 loadSourceTrafficLoss 降级（空 map → 应用空）；与 ledger 一样不阻塞报表。
    if (dim === "sourceId" && withLedger.length > 0) {
      const lossById = await loadSourceTrafficLoss(db);
      return applyTrafficLossToRows(withLedger, lossById, (r) => String(r[dim] ?? ""));
    }
    return withLedger;
  } catch {
    return rows;
  }
}

const WORKBENCH_LIMIT = 20_000;
const CLICK_CACHE_LIFETIME_MS = 30_000;
const CLICK_CACHE_KV_TTL_SECONDS = CACHE_TTL.statsKv;

class WorkbenchEntityLimitError extends Error {}

export function workbenchReadError(error: unknown): string {
  if (error instanceof WorkbenchEntityLimitError) return "more than 20000 matching entities; narrow the filters";
  if (error instanceof ReportGroupLimitError) return GROUP_LIMIT_MESSAGE;
  return "workbench metrics unavailable; retry";
}

interface WorkbenchWindow {
  since: string;
  until?: string;
}

function validWorkbenchTimestamp(value: string): boolean {
  const timestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!timestamp.test(value) || !isValidSince(value)) return false;
  const date = value.slice(0, 10);
  return new Date(date).toISOString().slice(0, 10) === date;
}

export function workbenchWindow(rawSince?: string, rawUntil?: string): WorkbenchWindow | undefined {
  if ([rawSince, rawUntil].some((value) => value !== undefined && !validWorkbenchTimestamp(value))) return undefined;
  const since = new Date(sinceFromQuery(rawSince)).toISOString();
  const until = rawUntil === undefined ? undefined : new Date(rawUntil).toISOString();
  if (until && Date.parse(until) <= Date.parse(since)) return undefined;
  return { since, until };
}

export async function readWorkbenchIds(db: D1Database, name: WorkbenchEntityName, filter: WorkbenchEntityFilter) {
  const statement = workbenchEntityIds(name, filter, WORKBENCH_LIMIT + 1);
  const results = await queryAll<{ id: string }>(db, statement.sql, statement.params);
  if (results.length > WORKBENCH_LIMIT) throw new WorkbenchEntityLimitError();
  return results.map(({ id }) => id);
}

// Cache only the AE click input. D1 membership, conversion types and cost overlays are read for every request.
async function cachedWorkbenchClicks<T>(
  env: Env,
  name: WorkbenchEntityName,
  window: WorkbenchWindow,
  campaignId: string | undefined,
  fresh: boolean,
  load: () => Promise<T[]>,
): Promise<T[]> {
  const kv = edgeCache();
  if (fresh || !kv) return load();
  const key = await reportCacheKey("workbench-clicks", env.ENVIRONMENT, [name, window.since, window.until, campaignId]);
  try {
    const hit = await kv.get<{ validUntil: number; rows: T[] }>(key, "json");
    if (hit && hit.validUntil > Date.now() && Array.isArray(hit.rows)) return hit.rows;
  } catch {
    // A cache failure should fall back to the report query.
  }
  const rows = await load();
  try {
    await kv.put(key, JSON.stringify({ validUntil: Date.now() + CLICK_CACHE_LIFETIME_MS, rows }), {
      expirationTtl: CLICK_CACHE_KV_TTL_SECONDS,
    });
  } catch {
    // Results are still usable if the cache cannot be populated.
  }
  return rows;
}

// #46：大列表默认 scope 不按全量匹配实体取 ID（>20k 会 502）——对“产生点击或转化”的候选 ID
// 按有界批次核实成员（复用列表谓词 + json_each），保留转化独有行与 AE 分组 20k 保护。
const WORKBENCH_MEMBER_CHUNK = 99;
/** 每次 D1 batch 调用至多放这么多条成员语句（每条 ≤99 候选；batch 计一次外部 RPC，不并发跨会话）。 */
const WORKBENCH_MEMBER_BATCH = 20;

/** #46：同一 D1 读取会话内的有界存在性判定（SELECT 1 … LIMIT 1，共享 listWhere 谓词）。 */
export async function workbenchHasMembers(
  db: D1Database,
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
): Promise<boolean> {
  const statement = workbenchEntityExists(name, filter);
  const results = await queryAll<Record<string, unknown>>(db, statement.sql, statement.params);
  return results.length > 0;
}

/**
 * #46：成员核实——把 ≤99 候选的语句按 WORKBENCH_MEMBER_BATCH 有界分组送 db.batch，
 * 避免大候选（如 5000/20k）退化成逐条串行 RPC；所有语句顺序执行、结果全量合并。
 */
export async function readWorkbenchMembers(
  db: D1Database,
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const statements: { sql: string; params: unknown[] }[] = [];
  for (let offset = 0; offset < ids.length; offset += WORKBENCH_MEMBER_CHUNK) {
    statements.push(workbenchEntityMembership(name, filter, ids.slice(offset, offset + WORKBENCH_MEMBER_CHUNK)));
  }
  for (let index = 0; index < statements.length; index += WORKBENCH_MEMBER_BATCH) {
    const group = statements.slice(index, index + WORKBENCH_MEMBER_BATCH);
    const results = await executeBatch(
      db,
      group.map((statement) => prepareStmt(db, statement.sql, statement.params)),
    );
    for (const result of results ?? []) {
      const rows = (result as { results?: Array<{ id: string; legacy_id: string | null }> }).results ?? [];
      for (const { id, legacy_id } of rows) {
        out.set(id, id);
        if (legacy_id) out.set(legacy_id, id);
      }
    }
  }
  return out;
}

function mergeWorkbenchClicks(clicks: ReportRow[], dim: Dim, members: Map<string, string>): ReportRow[] {
  const merged = new Map<string, ReportRow>();
  for (const row of clicks) {
    const id = members.get(String(row[dim] ?? ""));
    if (!id) continue;
    const existing = merged.get(id);
    if (!existing) {
      merged.set(id, { ...row, [dim]: id });
      continue;
    }
    // AE supplies group averages without the number of non-empty timing samples.
    const ttbAvg =
      existing.ttbAvg != null && row.ttbAvg != null && existing.ttbAvg !== row.ttbAvg
        ? undefined
        : (existing.ttbAvg ?? row.ttbAvg);
    merged.set(id, {
      ...existing,
      clicks: existing.clicks + row.clicks,
      uniques: existing.uniques + row.uniques,
      cost: (existing.cost ?? 0) + (row.cost ?? 0),
      ttbAvg,
    });
  }
  return [...merged.values()];
}

// A late postback can still carry the UUID from its pre-migration click context.
function mergeWorkbenchConversions(
  conversions: ConversionMetricRow[],
  members: Map<string, string>,
): ConversionMetricRow[] {
  const merged = new Map<string, ConversionMetricRow>();
  for (const row of conversions) {
    const value = members.get(row.value);
    if (!value) continue;
    const existing = merged.get(value);
    if (!existing) {
      merged.set(value, { ...row, value });
      continue;
    }
    merged.set(value, {
      value,
      conversions: existing.conversions + row.conversions,
      sales: (existing.sales ?? 0) + (row.sales ?? 0),
      leads: (existing.leads ?? 0) + (row.leads ?? 0),
      rejected: (existing.rejected ?? 0) + (row.rejected ?? 0),
      revenue: existing.revenue + row.revenue,
      payout: existing.payout + row.payout,
    });
  }
  return [...merged.values()];
}

// #46 E01：workbench 作用域实体 → 维度键（度量聚合按维度参数化，sourceId 之外复用同一链路）。
const WORKBENCH_DIM: Record<Exclude<WorkbenchEntityName, "networks">, Dim> = {
  sources: "sourceId",
  campaigns: "campaignId",
  offers: "offerId",
  landings: "landingId",
};

function mergeWorkbenchRum(rumRows: RumGroupedRow[], dim: Dim, members: Map<string, string>): RumGroupedRow[] {
  const merged = new Map<string, RumGroupedRow>();
  for (const row of rumRows) {
    const id = members.get(row.key[dim] ?? "");
    if (!id) continue;
    if (!merged.has(id)) {
      merged.set(id, { key: { [dim]: id }, metrics: row.metrics });
    }
  }
  return [...merged.values()];
}

export function readWorkbenchMetrics(
  env: Env,
  db: D1Database,
  name: "sources",
  ids: string[],
  window: WorkbenchWindow,
  fresh: boolean,
  campaignId?: string,
): Promise<ReportRow[]>;
export function readWorkbenchMetrics(
  env: Env,
  db: D1Database,
  name: WorkbenchEntityName,
  ids: string[],
  window: WorkbenchWindow,
  fresh: boolean,
  campaignId?: string,
  membershipFilter?: WorkbenchEntityFilter,
): Promise<object[]>;

export async function readWorkbenchMetrics(
  env: Env,
  db: D1Database,
  name: WorkbenchEntityName,
  ids: string[],
  window: WorkbenchWindow,
  fresh: boolean,
  campaignId?: string,
  membershipFilter?: WorkbenchEntityFilter,
): Promise<object[]> {
  // 无 ids 且无成员过滤器（sources/networks 旧路径）时保持既有“空集合不查 AE”语义。
  if (!ids.length && !membershipFilter) return [];
  const { since, until } = window;
  const dataset = clickAeDataset(env.ENVIRONMENT);
  const ai = env.ANALYTICS_SQL;
  const types = env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(env)).conversionTypes : undefined;
  if (name === "networks") {
    const clicks = cachedWorkbenchClicks(env, name, window, undefined, fresh, () =>
      queryAllClickGroups(ai, ["offerId"], since, undefined, until, dataset),
    );
    return networkReport(db, ai, since, until, dataset, types, { ids, clicks });
  }
  const dim = WORKBENCH_DIM[name];
  const hasRumScope =
    (name === "campaigns" || name === "landings") && typeof (db as Partial<D1Database>)?.prepare === "function";
  const [clicks, conversions, rumRows] = await Promise.all([
    cachedWorkbenchClicks(env, name, window, campaignId, fresh, () =>
      queryAllDimensionClicks(ai, dim, since, until, campaignId, dataset),
    ),
    queryConversionDimension(db, dim, since, until, campaignId, types),
    hasRumScope
      ? loadRumVitalsGrouped(db, {
          since,
          until,
          dimensions: [dim],
          filters: campaignId ? { campaignId } : undefined,
        })
      : Promise.resolve([] as RumGroupedRow[]),
  ]);
  if (membershipFilter) {
    // 只对“有点击或转化”的候选做成员核实：AE 分组保护仍在 queryAllDimensionClicks 内，
    // D1 侧按 ≤99 批次投影匹配 ID，不随全表匹配数增长。
    const candidateIds = new Set<string>();
    for (const row of clicks) {
      const value = row[dim];
      if (value !== null && value !== undefined && value !== "") candidateIds.add(String(value));
    }
    for (const row of conversions) {
      if (row.value) candidateIds.add(String(row.value));
    }
    for (const row of rumRows) {
      const value = row.key[dim];
      if (value) candidateIds.add(value);
    }
    const members = await readWorkbenchMembers(db, name, membershipFilter, [...candidateIds]);
    const scopedClicks = mergeWorkbenchClicks(clicks, dim, members);
    const scopedConversions = mergeWorkbenchConversions(conversions, members);
    const scopedRum = mergeWorkbenchRum(rumRows, dim, members);
    return mergeRumIntoDimensionRows(
      mergeDimensionMetrics(await overlayCosts(scopedClicks, dim, db, since, until), scopedConversions, dim),
      scopedRum,
      dim,
    );
  }
  const visible = new Set(ids);
  const scopedClicks = clicks.filter((row) => {
    const value = (row as unknown as Record<string, unknown>)[dim];
    return value !== null && value !== undefined && visible.has(String(value));
  });
  const scopedConversions = conversions.filter((row) => visible.has(row.value));
  const scopedRum = rumRows.filter((row) => visible.has(row.key[dim] ?? ""));
  return mergeRumIntoDimensionRows(
    mergeDimensionMetrics(await overlayCosts(scopedClicks, dim, db, since, until), scopedConversions, dim),
    scopedRum,
    dim,
  );
}

// ============================================================================
// #498 Trends 维度分组：/api/report/over?bucket=..&dim=.. 按「维度值 × 时间桶」出对比序列。
// 口径与 src/lib/report.ts 一致：点击/唯一/成本走 AE 加权列（COUNT()/SUM(double1)/SUM(double2)），
// 转化/收入走 D1 approved（conversionMetricConditions 同 CASE 口径），派生指标由 withDerivedMetrics 推导。
// DIM_COL（lib/report.ts）、BUCKET_EXPR（lib/report.ts 与 report-metrics.ts）与 CONVERSION_DIM_COL
// （report-metrics.ts）是私有白名单，此处按契约镜像（列名/桶表达式逐字一致）；
// report-dimension-trends.test.ts 锁定生成 SQL 的列名与桶表达式，任何变更必须三处同步。
// ============================================================================

const TREND_DIM_COL: Record<Dim, string> = {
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

// TREND_BUCKET_EXPR / TREND_D1_BUCKET 已收敛到 report.ts shiftedBucketExpr 与 report-metrics.ts d1ShiftedBucketExpr。

/** D1 conversions 的归因列（单一真源：report-metrics.ts CONVERSION_DIM_COL）。 */
export const TREND_CONV_DIM_COL: Partial<Record<Dim, string>> = CONVERSION_DIM_COL;

const TREND_OPS = new Set(["eq", "neq", "in", "not_in"]);

function trendSplitValue(raw: string): { op: string; value: string } {
  const idx = raw.indexOf(":");
  if (idx > 0) {
    const op = raw.slice(0, idx).toLowerCase();
    if (TREND_OPS.has(op)) return { op, value: raw.slice(idx + 1) };
  }
  return { op: "eq", value: raw };
}

/** #141/#170 镜像（lib/report.ts filterClause）：<op>:<value> 前缀（无前缀=eq）→ AE WHERE 片段。
 * 参数化绑定（$f_<dim> 或 $f_<dim>_<i>），列名走 TREND_DIM_COL 白名单；IN 空集合记为 0 = 1。 */
export function trendFilterClause(filters: ReportFilters | undefined, params: Record<string, string>): string[] {
  if (!filters) return [];
  const where: string[] = [];
  for (const [dim, raw] of Object.entries(filters)) {
    if (!raw) continue;
    const col = TREND_DIM_COL[dim as Dim];
    if (!col) continue;
    const { op, value } = trendSplitValue(raw);
    if (op === "in" || op === "not_in") {
      const list = value
        .split(",")
        .map((token) => token.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (list.length === 0) {
        where.push("0 = 1");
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

/** D1 侧同名过滤器：列名取调用方传入的 D1 镜像，参数按位置绑定（?）；不支持的列跳过（由
 * conversion_metrics_available 关闭转化面，与 queryConversionBuckets「不混入未过滤收入」同界）。 */
export function trendD1FilterClause(
  filters: ReportFilters | undefined,
  cols: Partial<Record<Dim, string>>,
  params: string[],
): string[] {
  if (!filters) return [];
  const where: string[] = [];
  for (const [dim, raw] of Object.entries(filters)) {
    if (!raw) continue;
    const col = cols[dim as Dim];
    if (!col) continue;
    const { op, value } = trendSplitValue(raw);
    if (op === "in" || op === "not_in") {
      const list = value
        .split(",")
        .map((token) => token.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (list.length === 0) {
        where.push("0 = 1");
        continue;
      }
      const placeholders = list.map((item) => {
        params.push(item);
        return "?";
      });
      where.push(`${col} ${op === "in" ? "IN" : "NOT IN"} (${placeholders.join(",")})`);
      continue;
    }
    params.push(value);
    where.push(op === "neq" ? `${col} != ?` : `${col} = ?`);
  }
  return where;
}

/** Top-N 维度值（按点击加权总数降序；只保留非空、非 blocked 的值）。LIMIT 由路由校验为 1..20 字面量。 */
export function trendDimensionTopQuery(
  dim: Dim,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  limit: number,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): ReportQuery {
  const col = TREND_DIM_COL[dim];
  const params: Record<string, string> = { since: sinceISO };
  const where = [
    "timestamp >= $since",
    `${col} IS NOT NULL`,
    `${col} != ''`,
    ...trendFilterClause(filters, params),
    BLOCKED_INDEX_EXCLUSION,
  ];
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  return {
    sql: `
SELECT
  ${col},
  COUNT()               AS clicks
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY ${col}
ORDER BY clicks DESC, ${col} ASC
LIMIT ${limit}`,
    params,
  };
}

/** 给定维度值集合的 (dimValue, bucket) 时序（点击/唯一/成本）；值以 IN 绑定参数传入。 */
export function trendDimensionSeriesQuery(
  dim: Dim,
  bucket: Bucket,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  values: string[],
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): ReportQuery {
  const col = TREND_DIM_COL[dim];
  const params: Record<string, string> = { since: sinceISO };
  const where = ["timestamp >= $since", ...trendFilterClause(filters, params), BLOCKED_INDEX_EXCLUSION];
  if (untilISO) {
    where.push("timestamp < $until");
    params.until = untilISO;
  }
  const placeholders = values.map((value, index) => {
    const key = `v_${index}`;
    params[key] = value;
    return `$${key}`;
  });
  where.push(`${col} IN (${placeholders.join(",")})`);
  return {
    sql: `
SELECT
  ${col},
  ${shiftedBucketExpr(bucket, reportTimezone)} AS bucket,
  COUNT()               AS clicks,
  SUM(double1)          AS uniques,
  SUM(double2)          AS cost
FROM ${clickAeTable(dataset)}
WHERE ${where.join("\n  AND ")}
GROUP BY ${col}, bucket
ORDER BY ${col} ASC, bucket ASC`,
    params,
  };
}

/** (dimValue, bucket) 的 D1 转化指标；维度或过滤不在 D1 归因列内 → null（不伪造、不混入）。 */
export function trendDimensionConversionQuery(
  dim: Dim,
  bucket: Bucket,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  types: MetricConversionType[] | undefined,
  reportTimezone?: string,
): MetricQuery | null {
  const col = TREND_CONV_DIM_COL[dim];
  if (!col) return null;
  if (filters) {
    for (const [filterDim, value] of Object.entries(filters)) {
      if (value && !TREND_CONV_DIM_COL[filterDim as Dim]) return null;
    }
  }
  const { conversions, revenue } = conversionMetricConditions(types);
  const where = ["created_at >= ?"];
  const params: string[] = [sinceISO];
  if (untilISO) {
    where.push("created_at < ?");
    params.push(untilISO);
  }
  where.push(...trendD1FilterClause(filters, TREND_CONV_DIM_COL, params));
  return {
    sql: `
SELECT
  COALESCE(${col}, '') AS dim_value,
  ${d1ShiftedBucketExpr(bucket, "created_at", reportTimezone)}              AS bucket,
  SUM(CASE WHEN ${conversions} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'sale' THEN 1 ELSE 0 END) AS sales,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'lead' THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN status = 'rejected' AND conversion_type IN ('rejected', 'trash') THEN 1 ELSE 0 END) AS rejected,
  COALESCE(SUM(CASE WHEN ${revenue} THEN revenue ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revenue} THEN payout ELSE 0 END), 0) AS payout
FROM conversions
WHERE ${where.join("\n  AND ")}
GROUP BY dim_value, bucket`,
    params,
  };
}

export async function queryTrendDimensionConversions(
  db: D1Database,
  dim: Dim,
  bucket: Bucket,
  sinceISO: string,
  untilISO: string | undefined,
  filters: ReportFilters | undefined,
  types: MetricConversionType[] | undefined,
  reportTimezone?: string,
): Promise<
  Array<{
    dimValue: string;
    bucket: string;
    conversions: number;
    sales: number;
    leads: number;
    rejected: number;
    revenue: number;
    payout: number;
  }>
> {
  const q = trendDimensionConversionQuery(dim, bucket, sinceISO, untilISO, filters, types, reportTimezone);
  if (!q) return [];
  const rows = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
  return rows.map((r) => ({
    dimValue: r.dim_value == null ? "" : String(r.dim_value),
    bucket: r.bucket == null ? "" : String(r.bucket),
    conversions: Number(r.conversions) || 0,
    sales: Number(r.sales) || 0,
    leads: Number(r.leads) || 0,
    rejected: Number(r.rejected) || 0,
    revenue: Number(r.revenue) || 0,
    payout: Number(r.payout) || 0,
  }));
}

export interface TrendDimensionRow {
  dimValue: string;
  bucket: string;
  clicks: number;
  uniques: number;
  cost: number;
  conversions: number;
  sales: number;
  leads: number;
  rejected: number;
  cpc: number;
  revenue: number;
  payout: number;
  profit: number;
  cr: number;
  epc: number;
  roi: number;
}

type TrendClicks = { dimValue: string; bucket: string; clicks: number; uniques: number; cost: number };
type TrendConversions = {
  dimValue: string;
  bucket: string;
  conversions: number;
  sales: number;
  leads: number;
  rejected: number;
  revenue: number;
  payout: number;
};

/** 合并 AE 点击行与 D1 转化行（只保留 order 内的维度值；同值同桶有转化无点击也成行），
 * 推导派生指标，按 order 维度值序再桶序输出。 */
export function mergeTrendDimensionRows(
  clicks: TrendClicks[],
  conversions: TrendConversions[] | null,
  order: string[],
): TrendDimensionRow[] {
  const orderSet = new Set(order);
  const byKey = new Map<string, TrendConversions>();
  for (const row of conversions ?? []) {
    if (!orderSet.has(row.dimValue)) continue;
    byKey.set(`${row.dimValue}\u0000${row.bucket}`, row);
  }
  const byBucket = new Map<string, Map<string, TrendClicks>>();
  for (const row of clicks) {
    if (!orderSet.has(row.dimValue)) continue;
    let perValue = byBucket.get(row.dimValue);
    if (!perValue) {
      perValue = new Map();
      byBucket.set(row.dimValue, perValue);
    }
    perValue.set(row.bucket, row);
  }
  const orderIndex = new Map(order.map((value, index) => [value, index]));
  const rows: TrendDimensionRow[] = [];
  for (const [dimValue, buckets] of byBucket) {
    for (const [bucket, click] of buckets) {
      const conv = byKey.get(`${dimValue}\u0000${bucket}`);
      rows.push(mapTrendDimensionRow(dimValue, bucket, click, conv));
    }
    // 该维度值有转化但某桶无点击 → 补零点击行（与 mergeBucketMetrics 同界）。
    for (const [key, conv] of byKey) {
      const [value, bucket] = key.split("\u0000");
      if (value === dimValue && !buckets.has(bucket)) {
        rows.push(mapTrendDimensionRow(dimValue, bucket, { dimValue, bucket, clicks: 0, uniques: 0, cost: 0 }, conv));
      }
    }
  }
  rows.sort(
    (a, b) => (orderIndex.get(a.dimValue) ?? 0) - (orderIndex.get(b.dimValue) ?? 0) || a.bucket.localeCompare(b.bucket),
  );
  return rows;
}

function mapTrendDimensionRow(
  dimValue: string,
  bucket: string,
  click: TrendClicks,
  conv: TrendConversions | undefined,
): TrendDimensionRow {
  const base = {
    dimValue,
    bucket,
    clicks: click.clicks || 0,
    uniques: click.uniques || 0,
    cost: click.cost || 0,
    conversions: conv?.conversions ?? 0,
    sales: conv?.sales ?? 0,
    leads: conv?.leads ?? 0,
    rejected: conv?.rejected ?? 0,
    revenue: conv?.revenue ?? 0,
    payout: conv?.payout ?? 0,
  };
  const derived = withDerivedMetrics(base);
  return {
    dimValue: base.dimValue,
    bucket: base.bucket,
    clicks: derived.clicks,
    uniques: derived.uniques,
    cost: derived.cost,
    conversions: derived.conversions,
    sales: derived.sales,
    leads: derived.leads,
    rejected: derived.rejected,
    cpc: derived.cpc,
    revenue: derived.revenue,
    payout: derived.payout,
    profit: derived.profit,
    cr: derived.cr,
    epc: derived.epc,
    roi: derived.roi,
  };
}

/** #498：一趟维度时序聚合（Top-N 值 + 系列 + D1 转化合并）。 */
export async function queryTrendDimensionPage(
  ai: AnalyticsSQLBinding,
  db: D1Database | undefined,
  dim: Dim,
  bucket: Bucket,
  since: string,
  until: string | undefined,
  metrics: boolean,
  filters: ReportFilters | undefined,
  limit: number,
  types: MetricConversionType[] | undefined,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  reportTimezone?: string,
): Promise<{ rows: TrendDimensionRow[]; values: string[] }> {
  const col = TREND_DIM_COL[dim];
  const top = await queryReport<Record<string, unknown>>(
    ai,
    trendDimensionTopQuery(dim, since, until, filters, limit, dataset),
  );
  const values = top.map((row) => String(row[col] ?? row.dim_value ?? "")).filter((value) => value !== "");
  if (values.length === 0) return { rows: [], values };
  const raw = await queryReport<Record<string, unknown>>(
    ai,
    trendDimensionSeriesQuery(dim, bucket, since, until, filters, values, dataset, reportTimezone),
  );
  const clicks = raw.map((row) => ({
    dimValue: String(row[col] ?? row.dim_value ?? ""),
    bucket: String(row.bucket ?? ""),
    clicks: +(row.clicks as number) || 0,
    uniques: +(row.uniques as number) || 0,
    cost: +(row.cost as number) || 0,
  }));
  const conversions =
    metrics && db && TREND_CONV_DIM_COL[dim]
      ? await queryTrendDimensionConversions(db, dim, bucket, since, until, filters, types, reportTimezone)
      : null;
  return { rows: mergeTrendDimensionRows(clicks, conversions, values), values };
}
