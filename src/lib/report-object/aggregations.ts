/**
 * @module report-object/aggregations
 * Paginated Analytics Engine click aggregations, network-level offer rollups,
 * and cost-ledger / traffic-loss overlays for object reports.
 */

import { queryAll } from "../../infra/db";
import { CLICK_AE_DATASETS, type ClickAeDataset } from "../ae-dataset";
import { loadLedgerOverlay } from "../cost-ledger";
import {
  dimensionRangeQuery,
  dimensionReportQuery,
  groupedDimensionQuery,
  mapDimensionRows,
  mapGroupRows,
  queryReport,
  type Dim,
  type GroupedRow,
  type GroupingDim,
  type MetricConversionType,
  type ReportFilters,
  type ReportRow,
} from "../report";
import {
  applyCostCorrections,
  CONVERSION_DIM_COL,
  mergeGroupedMetrics,
  queryConversionDimension,
  withDerivedMetrics,
} from "../report-metrics";
import { applyTrafficLossToRows, loadSourceTrafficLoss } from "../source-traffic-loss";
import { MAX_GROUPS, PAGE_SIZE, ReportGroupLimitError } from "./types";

/**
 * Fetches all grouped click rows from Analytics Engine across paginated queries.
 * Throws {@link ReportGroupLimitError} if total groups exceed {@link MAX_GROUPS}
 * so truncated object totals are never published.
 *
 * @param ai - Analytics Engine SQL binding.
 * @param dims - Grouping dimensions to aggregate by.
 * @param since - Inclusive lower bound ISO-8601 timestamp.
 * @param filters - Optional dimension filters.
 * @param until - Optional exclusive upper bound ISO-8601 timestamp.
 * @param dataset - Target Analytics Engine dataset (defaults to production).
 * @param reportTimezone - Optional IANA timezone for calendar bucket alignment.
 * @returns Complete list of mapped {@link GroupedRow} records.
 */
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

const EMPTY_NETWORK_METRICS = {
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

function accumulateNetworkMetrics(
  networkIds: string[],
  memberships: Map<string, string>,
  metrics: ReturnType<typeof mergeGroupedMetrics>,
) {
  const initial = new Map(networkIds.map((id) => [String(id), { ...EMPTY_NETWORK_METRICS, networkId: String(id) }]));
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

/**
 * Computes a network-level report by rolling up offer clicks and conversions
 * using current D1 offer-to-network memberships.
 *
 * @param db - D1 database instance.
 * @param ai - Analytics Engine SQL binding.
 * @param since - Inclusive lower bound ISO-8601 timestamp.
 * @param until - Optional exclusive upper bound ISO-8601 timestamp.
 * @param dataset - Target Analytics Engine dataset.
 * @param types - Optional conversion types to include in conversion/revenue metrics.
 * @param scope - Optional pre-scoped network IDs and pre-fetched offer click promise.
 * @returns Network rollup rows enriched with derived KPIs.
 */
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
  return accumulateNetworkMetrics(networkIds, memberships, metrics);
}

/**
 * Fetches all single-dimension click rows from Analytics Engine across paginated queries.
 * Throws {@link ReportGroupLimitError} if total rows exceed {@link MAX_GROUPS}.
 *
 * @param ai - Analytics Engine SQL binding.
 * @param dim - Single report dimension key.
 * @param since - Inclusive lower bound ISO-8601 timestamp.
 * @param until - Optional exclusive upper bound ISO-8601 timestamp.
 * @param campaignId - Optional campaign ID filter.
 * @param dataset - Target Analytics Engine dataset.
 * @returns Complete list of mapped {@link ReportRow} records.
 */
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
 * Applies cost-ledger overrides (`#135`) and source traffic-loss adjustments (`#145`)
 * to dimension click rows before merging conversions. Degrades gracefully by returning
 * the original rows if D1 overlay reads fail.
 *
 * @param rows - Click report rows to adjust.
 * @param dim - Dimension key for matching overlay entries.
 * @param db - Optional D1 database instance.
 * @param from - Inclusive lower bound ISO-8601 timestamp.
 * @param until - Optional exclusive upper bound ISO-8601 timestamp.
 * @returns Cost-adjusted {@link ReportRow} array.
 */
export async function overlayCosts(
  rows: ReportRow[],
  dim: Dim,
  db: D1Database | undefined,
  from: string,
  until?: string,
): Promise<ReportRow[]> {
  if (!db || rows.length === 0 || !CONVERSION_DIM_COL[dim]) return rows;
  try {
    const overlay = await loadLedgerOverlay(db, { fromISO: from, untilISO: until });
    const withLedger =
      Object.keys(overlay).length > 0 ? applyCostCorrections(rows, overlay, (r) => String(r[dim] ?? "")) : rows;
    if (dim === "sourceId" && withLedger.length > 0) {
      const lossById = await loadSourceTrafficLoss(db);
      return applyTrafficLossToRows(withLedger, lossById, (r) => String(r[dim] ?? ""));
    }
    return withLedger;
  } catch {
    return rows;
  }
}
