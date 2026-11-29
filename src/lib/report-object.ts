import type { MetricConversionType } from "./report";
// Object reports deliberately use current D1 offer membership (see docs/report-metrics.md).
import {
  groupedDimensionQuery,
  dimensionReportQuery,
  dimensionRangeQuery,
  mapDimensionRows,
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
  mergeDimensionMetrics,
  mergeGroupedMetrics,
  queryConversionDimension,
  withDerivedMetrics,
  type ConversionMetricRow,
} from "./report-metrics";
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
  dims: Dim[],
  since: string,
  filters?: ReportFilters,
  until?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
): Promise<GroupedRow[]> {
  const rows: GroupedRow[] = [];
  for (let offset = 0; offset <= MAX_GROUPS; offset += PAGE_SIZE) {
    const page = await queryReport<Record<string, unknown>>(
      ai,
      groupedDimensionQuery(dims, since, filters, { limit: PAGE_SIZE, offset }, until, dataset),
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
  const [networkIds, offers, clicks, conversions] = await Promise.all([
    scope?.ids ??
      db
        .prepare("SELECT CAST(id AS TEXT) AS id FROM networks")
        .all<{ id: string }>()
        .then((result) => (result.results ?? []).map((row) => row.id)),
    db
      .prepare("SELECT CAST(id AS TEXT) AS id, network_id FROM offers WHERE network_id IS NOT NULL")
      .all<{ id: string; network_id: string }>(),
    scope?.clicks ?? queryAllClickGroups(ai, ["offerId"], since, undefined, until, dataset),
    queryConversionDimension(db, "offerId", since, until, undefined, types),
  ]);
  const memberships = new Map((offers.results ?? []).map((o) => [String(o.id), String(o.network_id)]));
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
const CLICK_CACHE_KV_TTL_SECONDS = 60;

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
  const { results } = await db
    .prepare(statement.sql)
    .bind(...statement.params)
    .all<{ id: string }>();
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
  const kv = env.AE_STATS_CACHE;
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
  const { results } = await db
    .prepare(statement.sql)
    .bind(...statement.params)
    .all<Record<string, unknown>>();
  return (results?.length ?? 0) > 0;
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
    const results = await db.batch(group.map((statement) => db.prepare(statement.sql).bind(...statement.params)));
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
  const [clicks, conversions] = await Promise.all([
    cachedWorkbenchClicks(env, name, window, campaignId, fresh, () =>
      queryAllDimensionClicks(ai, dim, since, until, campaignId, dataset),
    ),
    queryConversionDimension(db, dim, since, until, campaignId, types),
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
    const members = await readWorkbenchMembers(db, name, membershipFilter, [...candidateIds]);
    const scopedClicks = mergeWorkbenchClicks(clicks, dim, members);
    const scopedConversions = mergeWorkbenchConversions(conversions, members);
    return mergeDimensionMetrics(await overlayCosts(scopedClicks, dim, db, since, until), scopedConversions, dim);
  }
  const visible = new Set(ids);
  const scopedClicks = clicks.filter((row) => {
    const value = (row as unknown as Record<string, unknown>)[dim];
    return value !== null && value !== undefined && visible.has(String(value));
  });
  const scopedConversions = conversions.filter((row) => visible.has(row.value));
  return mergeDimensionMetrics(await overlayCosts(scopedClicks, dim, db, since, until), scopedConversions, dim);
}
