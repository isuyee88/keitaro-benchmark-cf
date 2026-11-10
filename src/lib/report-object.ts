import type { MetricConversionType } from "./report";
// Object reports deliberately use current D1 offer membership (see docs/report-metrics.md).
import {
  groupedDimensionQuery,
  dimensionReportQuery,
  dimensionRangeQuery,
  mapRows,
  mapDimensionRows,
  type ReportRow,
  mapGroupRows,
  queryReport,
  type Dim,
  type GroupedRow,
  type ReportFilters,
} from "./report";
import { mergeGroupedMetrics, queryConversionDimension, withDerivedMetrics } from "./report-metrics";
import { CLICK_AE_DATASETS, type ClickAeDataset } from "./ae-dataset";

const PAGE_SIZE = 2000;
const MAX_GROUPS = 20000;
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
    if (offset + page.length > MAX_GROUPS)
      throw new Error("report exceeds 20000 groups; narrow the date range or filters");
    rows.push(...mapGroupRows(page.slice(0, PAGE_SIZE), dims));
    if (page.length <= PAGE_SIZE) return rows;
  }
  throw new Error("report exceeds 20000 groups; narrow the date range or filters");
}

export async function networkReport(
  db: D1Database,
  ai: AnalyticsSQLBinding,
  since: string,
  until?: string,
  dataset: ClickAeDataset = CLICK_AE_DATASETS.production,
  types?: MetricConversionType[],
) {
  const [networks, offers, clicks, conversions] = await Promise.all([
    db.prepare("SELECT CAST(id AS TEXT) AS id FROM networks").all<{ id: string }>(),
    db
      .prepare("SELECT CAST(id AS TEXT) AS id, network_id FROM offers WHERE network_id IS NOT NULL")
      .all<{ id: string; network_id: string }>(),
    queryAllClickGroups(ai, ["offerId"], since, undefined, until, dataset),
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
  const initial = new Map((networks.results ?? []).map((n) => [String(n.id), { ...empty, networkId: String(n.id) }]));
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
    if (offset + page.length > MAX_GROUPS)
      throw new Error("report exceeds 20000 groups; narrow the date range or filters");
    rows.push(...mapDimensionRows(page.slice(0, PAGE_SIZE), dim));
    if (page.length <= PAGE_SIZE) return rows;
  }
  throw new Error("report exceeds 20000 groups; narrow the date range or filters");
}
