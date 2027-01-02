/**
 * @module report-object/workbench-metrics
 * Workbench metric merging (clicks, conversions, and RUM vitals) and
 * the main `readWorkbenchMetrics` orchestrator.
 */

import type { RumVitalsMetrics } from "../../../shared/rum-contract";
import type { Env } from "../../types";
import { clickAeDataset } from "../ae-dataset";
import type { WorkbenchEntityFilter, WorkbenchEntityName } from "../entities";
import type { Dim, ReportRow } from "../report";
import {
  mergeDimensionMetrics,
  mergeRumIntoDimensionRows,
  queryConversionDimension,
  type ConversionMetricRow,
} from "../report-metrics";
import { loadRumVitalsGrouped, type RumGroupedRow } from "../rum-vitals-query";
import { loadRuntimeSettings } from "../runtime-settings";
import {
  loadPlacementBehaviorByDimension,
  mergeBehaviorIntoDimensionRows,
  type PlacementBehaviorMetrics,
} from "../placement-behavior-report";
import {
  mergeProgressionOfferClicks,
  progressionRoleForEnv,
  readProgressionOfferClicks,
} from "../progression-offer-clicks";
import { networkReport, overlayCosts, queryAllClickGroups, queryAllDimensionClicks } from "./aggregations";
import { WORKBENCH_DIM, type WorkbenchWindow } from "./types";
import { cachedWorkbenchClicks, readWorkbenchMembers } from "./workbench-scope";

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

const RUM_METRIC_ROUNDERS: ReadonlyArray<
  readonly [Exclude<keyof RumVitalsMetrics, "rumSamples">, (v: number) => number]
> = [
  ["ttfbP50", Math.round],
  ["ttfbP75", Math.round],
  ["lcpP75", Math.round],
  ["clsP75", (v) => Math.round(v * 1000) / 1000],
  ["inpP75", Math.round],
  ["fcpP75", Math.round],
];

function aggregateRumMetrics(list: RumVitalsMetrics[]): RumVitalsMetrics {
  if (list.length === 1) return list[0];
  const out: RumVitalsMetrics = {};
  let totalSamples = 0;
  for (const m of list) {
    if (m.rumSamples && m.rumSamples > 0) totalSamples += m.rumSamples;
  }
  for (const [field, roundFn] of RUM_METRIC_ROUNDERS) {
    let num = 0;
    let den = 0;
    for (const m of list) {
      const v = m[field];
      if (v === undefined) continue;
      const w = m.rumSamples && m.rumSamples > 0 ? m.rumSamples : 1;
      num += v * w;
      den += w;
    }
    if (den > 0) out[field] = roundFn(num / den);
  }
  if (totalSamples > 0) out.rumSamples = Math.round(totalSamples);
  return out;
}

/**
 * Merges RUM vitals rows across legacy and canonical entity IDs using sample-weighted averages.
 *
 * @param rumRows - Raw grouped RUM rows from D1.
 * @param dim - Dimension key used to look up canonical entity IDs.
 * @param members - Map from candidate/legacy ID to canonical entity ID.
 * @returns Deduplicated {@link RumGroupedRow} array keyed by canonical ID.
 */
export function mergeWorkbenchRum(rumRows: RumGroupedRow[], dim: Dim, members: Map<string, string>): RumGroupedRow[] {
  const grouped = new Map<string, RumVitalsMetrics[]>();
  for (const row of rumRows) {
    const id = members.get(row.key[dim] ?? "");
    if (!id) continue;
    const list = grouped.get(id);
    if (list) list.push(row.metrics);
    else grouped.set(id, [row.metrics]);
  }
  return [...grouped.entries()].map(([id, list]) => ({
    key: { [dim]: id },
    metrics: aggregateRumMetrics(list),
  }));
}

function collectCandidateIds(
  clicks: ReportRow[],
  conversions: ConversionMetricRow[],
  rumRows: RumGroupedRow[],
  dim: Dim,
): string[] {
  const candidateIds = new Set<string>();
  for (const row of clicks) {
    const value = (row as unknown as Record<string, unknown>)[dim];
    if (value !== null && value !== undefined && value !== "") candidateIds.add(String(value));
  }
  for (const row of conversions) {
    if (row.value) candidateIds.add(String(row.value));
  }
  for (const row of rumRows) {
    const value = row.key[dim];
    if (value) candidateIds.add(value);
  }
  return [...candidateIds];
}

function filterByVisibleIds(
  clicks: ReportRow[],
  conversions: ConversionMetricRow[],
  rumRows: RumGroupedRow[],
  dim: Dim,
  ids: string[],
) {
  const visible = new Set(ids);
  const scopedClicks = clicks.filter((row) => {
    const value = (row as unknown as Record<string, unknown>)[dim];
    return value !== null && value !== undefined && visible.has(String(value));
  });
  const scopedConversions = conversions.filter((row) => visible.has(row.value));
  const scopedRum = rumRows.filter((row) => visible.has(row.key[dim] ?? ""));
  return { scopedClicks, scopedConversions, scopedRum };
}

async function loadWorkbenchSupplementary(
  env: Env,
  db: D1Database,
  name: WorkbenchEntityName,
  dim: Dim,
  window: WorkbenchWindow,
  campaignId?: string,
): Promise<{
  rumRows: RumGroupedRow[];
  offerCtaClicks: Map<string, number>;
  behaviorByKey: Map<string, PlacementBehaviorMetrics>;
  behaviorDim: "campaignId" | "landingId" | null;
}> {
  const hasDbPrepare = typeof (db as Partial<D1Database>)?.prepare === "function";
  const behaviorDim: "campaignId" | "landingId" | null =
    hasDbPrepare && (name === "campaigns" || name === "landings")
      ? name === "landings"
        ? "landingId"
        : "campaignId"
      : null;
  const [rumRows, offerCtaClicks, behaviorByKey] = await Promise.all([
    behaviorDim
      ? loadRumVitalsGrouped(db, {
          since: window.since,
          until: window.until,
          dimensions: [dim],
          filters: campaignId ? { campaignId } : undefined,
        })
      : Promise.resolve([] as RumGroupedRow[]),
    name === "offers"
      ? readProgressionOfferClicks(env.ANALYTICS_SQL, progressionRoleForEnv(env.ENVIRONMENT), window.since, {
          untilISO: window.until,
          campaignId,
        })
      : Promise.resolve(new Map<string, number>()),
    behaviorDim
      ? loadPlacementBehaviorByDimension(db, behaviorDim, campaignId)
      : Promise.resolve(new Map<string, PlacementBehaviorMetrics>()),
  ]);
  return { rumRows, offerCtaClicks, behaviorByKey, behaviorDim };
}

/**
 * Reads and merges workbench metrics (AE clicks, D1 conversions, cost overlays, and RUM vitals)
 * for the specified entity collection, scoped either by explicit `ids` or a `membershipFilter`.
 *
 * @param env - Worker environment bindings.
 * @param db - D1 database instance.
 * @param name - Workbench entity collection name (`"sources"`).
 * @param ids - Visible entity IDs to scope to when `membershipFilter` is omitted.
 * @param window - Normalized time window.
 * @param fresh - When `true`, bypasses edge click cache.
 * @param campaignId - Optional campaign ID filter.
 * @returns Merged {@link ReportRow} metrics for sources.
 */
export function readWorkbenchMetrics(
  env: Env,
  db: D1Database,
  name: "sources",
  ids: string[],
  window: WorkbenchWindow,
  fresh: boolean,
  campaignId?: string,
): Promise<ReportRow[]>;
/**
 * Reads and merges workbench metrics for any {@link WorkbenchEntityName}.
 *
 * @param env - Worker environment bindings.
 * @param db - D1 database instance.
 * @param name - Workbench entity collection name.
 * @param ids - Visible entity IDs to scope to when `membershipFilter` is omitted.
 * @param window - Normalized time window.
 * @param fresh - When `true`, bypasses edge click cache.
 * @param campaignId - Optional campaign ID filter.
 * @param membershipFilter - Optional filter for bounded candidate membership verification.
 * @returns Merged metric rows.
 */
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
  const [rawClicks, conversions, sup] = await Promise.all([
    cachedWorkbenchClicks(env, name, window, campaignId, fresh, () =>
      queryAllDimensionClicks(ai, dim, since, until, campaignId, dataset),
    ),
    queryConversionDimension(db, dim, since, until, campaignId, types),
    loadWorkbenchSupplementary(env, db, name, dim, window, campaignId),
  ]);
  const clicks = name === "offers" ? mergeProgressionOfferClicks(rawClicks, sup.offerCtaClicks) : rawClicks;
  let merged: ReportRow[];
  if (membershipFilter) {
    const members = await readWorkbenchMembers(
      db,
      name,
      membershipFilter,
      collectCandidateIds(clicks, conversions, sup.rumRows, dim),
    );
    merged = mergeRumIntoDimensionRows(
      mergeDimensionMetrics(
        await overlayCosts(mergeWorkbenchClicks(clicks, dim, members), dim, db, since, until),
        mergeWorkbenchConversions(conversions, members),
        dim,
      ),
      mergeWorkbenchRum(sup.rumRows, dim, members),
      dim,
    );
  } else {
    const { scopedClicks, scopedConversions, scopedRum } = filterByVisibleIds(
      clicks,
      conversions,
      sup.rumRows,
      dim,
      ids,
    );
    merged = mergeRumIntoDimensionRows(
      mergeDimensionMetrics(await overlayCosts(scopedClicks, dim, db, since, until), scopedConversions, dim),
      scopedRum,
      dim,
    );
  }
  return sup.behaviorDim ? mergeBehaviorIntoDimensionRows(merged, sup.behaviorByKey, sup.behaviorDim) : merged;
}
