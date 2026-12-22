/**
 * @module web/src/components/entity-list/clientSort
 * Client-side row sorting fallback for entity columns not sorted by the backend API.
 */
import type { EntityRow } from "../../lib/entities";
import type { ReportRow } from "../../lib/report";
import { compareSortValues } from "../../lib/sort-compare";

import { METRIC_SORT_COLUMNS } from "./types";

function resolveMetricSortValue(row: EntityRow, sort: string, stats: Map<string, ReportRow>): unknown {
  const statsRow = stats.get(String(row.id));
  if (!statsRow) return undefined;
  if (!METRIC_SORT_COLUMNS.has(sort) && !(sort in statsRow)) return undefined;
  const metricKey = (sort === "reportPayout" ? "payout" : sort) as keyof ReportRow;
  return metricKey in statsRow ? statsRow[metricKey] : undefined;
}

function resolveRelationSortValue(
  row: EntityRow,
  sort: string,
  sourceNames: Map<string, string>,
  networkNames: Map<string, string>,
): unknown {
  if (sort === "source") {
    const id = String(row.default_source_id ?? row.source ?? "");
    return sourceNames.get(id) ?? (id || null);
  }
  if (sort === "network_id") {
    const id = String(row.network_id ?? "");
    return networkNames.get(id) ?? (id || null);
  }
  return undefined;
}

export function resolveClientRowSortValue(
  row: EntityRow,
  sort: string,
  stats: Map<string, ReportRow>,
  sourceNames: Map<string, string>,
  networkNames: Map<string, string>,
): unknown {
  const metricVal = resolveMetricSortValue(row, sort, stats);
  if (metricVal !== undefined) return metricVal;
  const relationVal = resolveRelationSortValue(row, sort, sourceNames, networkNames);
  if (relationVal !== undefined) return relationVal;
  if (sort === "flows") return row.flow_count ?? null;
  if (sort === "group") return row.group_name ?? null;
  if (sort === "capacity") return row.daily_cap ?? row.total_cap ?? null;
  return row[sort] ?? null;
}

export function sortEntityRowsClient(
  rows: EntityRow[],
  sortKey: string,
  order: "asc" | "desc",
  stats: Map<string, ReportRow>,
  sourceNames: Map<string, string>,
  networkNames: Map<string, string>,
): EntityRow[] {
  return [...rows].sort((a, b) =>
    compareSortValues(
      resolveClientRowSortValue(a, sortKey, stats, sourceNames, networkNames),
      resolveClientRowSortValue(b, sortKey, stats, sourceNames, networkNames),
      order,
    ),
  );
}
