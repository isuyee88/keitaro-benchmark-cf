/**
 * @module web/src/components/entity-list/clientSort
 * Client-side row sorting fallback and sortable key builders for entity tables.
 */
import type { EntityConfig, EntityRow } from "../../lib/entities";
import type { ReportRow } from "../../lib/report";
import { compareSortValues } from "../../lib/sort-compare";

import { AUDIT_SORT_COLUMNS, METRIC_SORT_COLUMNS, type EntityUiSpec } from "./types";

export const COLUMN_TO_SERVER_SORT: Record<string, string> = {
  source: "default_source_id",
  group: "group_name",
};

export function buildServerSortableKeys(
  config: EntityConfig,
  ui: EntityUiSpec,
  serverMetricSort: boolean,
): Set<string> {
  const fieldKeys = new Set(config.fields.map((field) => field.key));
  const keys = new Set<string>([...AUDIT_SORT_COLUMNS, ...fieldKeys]);
  for (const [colKey, serverKey] of Object.entries(COLUMN_TO_SERVER_SORT)) {
    if (fieldKeys.has(serverKey)) keys.add(colKey);
  }
  if (serverMetricSort) {
    for (const column of ui.columns) {
      if (column.metric && METRIC_SORT_COLUMNS.has(column.key)) keys.add(column.key);
    }
  }
  return keys;
}

export function buildSortableKeys(config: EntityConfig, ui: EntityUiSpec, scopedTotals: boolean): Set<string> {
  return new Set<string>([
    ...AUDIT_SORT_COLUMNS,
    ...config.fields.map((field) => field.key),
    ...ui.columns.filter((column) => !column.metric || scopedTotals).map((column) => column.key),
  ]);
}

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
