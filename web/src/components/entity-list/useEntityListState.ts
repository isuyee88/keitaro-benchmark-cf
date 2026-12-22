/**
 * @module web/src/components/entity-list/useEntityListState
 * URL-synced filters, session/permission guards, pagination, and selection state for MantineEntityList.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { rangeBounds, type DateRangeValue } from "../../components/DateRange";
import { makeSelectionEpoch, type SelectionEpoch } from "../../lib/bulk-group";
import { isoToDateTimeLocal } from "../../lib/calendar";
import type { CampaignListState } from "../../lib/campaign-list-state";
import { entityConfig, type EntityConfig, type EntityName, type EntityRow } from "../../lib/entities";
import { ENTITY_UI } from "../../lib/entity-ui";
import { parseJumpPage, totalPages } from "../../lib/pagination";
import { RANGES, rangeLabel, type ReportRow } from "../../lib/report";
import { compareSortValues } from "../../lib/sort-compare";

import { AUDIT_SORT_COLUMNS, METRIC_SORT_COLUMNS, type EntityUiSpec } from "./types";
import { useEntityQueries } from "./useEntityQueries";
import { useEntityPaginationEffects } from "./useEntitySyncHooks";
import { useEntitySessionGuards, useEntityUrlControls } from "./useEntityUrlAndGuards";

const COLUMN_TO_SERVER_SORT: Record<string, string> = {
  source: "default_source_id",
  group: "group_name",
};

function buildServerSortableKeys(config: EntityConfig, ui: EntityUiSpec, serverMetricSort: boolean): Set<string> {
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

function buildSortableKeys(config: EntityConfig, ui: EntityUiSpec, scopedTotals: boolean): Set<string> {
  return new Set<string>([
    ...AUDIT_SORT_COLUMNS,
    ...config.fields.map((field) => field.key),
    ...ui.columns.filter((column) => !column.metric || scopedTotals).map((column) => column.key),
  ]);
}

function resolveClientRowSortValue(
  row: EntityRow,
  sort: string,
  stats: Map<string, ReportRow>,
  sourceNames: Map<string, string>,
  networkNames: Map<string, string>,
): unknown {
  if (METRIC_SORT_COLUMNS.has(sort) || sort in (stats.get(String(row.id)) ?? {})) {
    const metricKey = (sort === "reportPayout" ? "payout" : sort) as keyof ReportRow;
    const statsRow = stats.get(String(row.id));
    if (statsRow && metricKey in statsRow) return statsRow[metricKey];
  }
  if (sort === "flows") return row.flow_count ?? null;
  if (sort === "source") {
    const id = String(row.default_source_id ?? row.source ?? "");
    return sourceNames.get(id) ?? (id || null);
  }
  if (sort === "network_id") {
    const id = String(row.network_id ?? "");
    return networkNames.get(id) ?? (id || null);
  }
  if (sort === "group") return row.group_name ?? null;
  if (sort === "capacity") return row.daily_cap ?? row.total_cap ?? null;
  return row[sort] ?? null;
}

function buildListFilters(deferredSearch: string, urlState: CampaignListState, landing: string | null) {
  return {
    search: deferredSearch.trim().slice(0, 100) || undefined,
    state: urlState.state || undefined,
    group: urlState.group || undefined,
    source: urlState.source || undefined,
    network: urlState.network || undefined,
    landing: landing || undefined,
    clicks: urlState.clicks === "1" || undefined,
    favourite: urlState.favourite === "1" || undefined,
  };
}

function buildSortOptions(
  urlState: CampaignListState,
  scopedTotals: boolean,
  serverSortableKeys: Set<string>,
  serverMetricSort: boolean,
  since: string,
  until?: string,
) {
  const isServerSortable = serverSortableKeys.has(urlState.sort);
  const mappedSort = COLUMN_TO_SERVER_SORT[urlState.sort] ?? urlState.sort;
  const needsBounds =
    scopedTotals && ((serverMetricSort && METRIC_SORT_COLUMNS.has(urlState.sort)) || urlState.clicks === "1");
  return {
    sort: isServerSortable ? mappedSort : "created_at",
    order: isServerSortable ? urlState.order : ("desc" as const),
    sinceIso: needsBounds ? since : undefined,
    untilIso: needsBounds ? until : undefined,
  };
}

function formatRangeLabel(dateValue: DateRangeValue): string {
  if (dateValue.kind === "custom") {
    return `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`;
  }
  const fallback = RANGES.find((entry) => entry.key === dateValue.key)?.label ?? "Today";
  return rangeLabel(dateValue.key, fallback);
}

function useSelectionScopeState(scopeSignature: string, onClearBulkResult: () => void) {
  const [selected, setSelected] = useState<string[]>([]);
  const [selectionEpoch] = useState<SelectionEpoch>(() => makeSelectionEpoch());
  useEffect(() => () => selectionEpoch.bump(), [selectionEpoch]);

  const clearSelection = useCallback(() => {
    selectionEpoch.bump();
    setSelected([]);
    onClearBulkResult();
  }, [selectionEpoch, onClearBulkResult]);

  const scopeSignatureRef = useRef(scopeSignature);
  useEffect(() => {
    if (scopeSignatureRef.current === scopeSignature) return;
    scopeSignatureRef.current = scopeSignature;
    clearSelection();
  }, [scopeSignature, clearSelection]);

  return { selected, setSelected, selectionEpoch, clearSelection };
}

function useEntityScopeAndFilters(
  name: EntityName,
  config: EntityConfig,
  ui: EntityUiSpec,
  onClearBulkResult: () => void,
) {
  const scopedTotals =
    name === "sources" || name === "networks" || name === "campaigns" || name === "offers" || name === "landings";
  const serverMetricSort = name === "sources" || name === "networks";
  const serverSortableKeys = useMemo(
    () => buildServerSortableKeys(config, ui, serverMetricSort),
    [config, serverMetricSort, ui],
  );
  const sortableKeys = useMemo(() => buildSortableKeys(config, ui, scopedTotals), [config, scopedTotals, ui]);
  const url = useEntityUrlControls(name, sortableKeys);
  const { since, until } = useMemo(() => rangeBounds(url.dateValue), [url.dateValue]);
  const landing = name === "offers" ? url.urlState.landing || null : null;
  const listFilters = useMemo(
    () => buildListFilters(url.deferredSearch, url.urlState, landing),
    [url.deferredSearch, url.urlState, landing],
  );
  const sortOptions = useMemo(
    () => buildSortOptions(url.urlState, scopedTotals, serverSortableKeys, serverMetricSort, since, until),
    [url.urlState, scopedTotals, serverSortableKeys, serverMetricSort, since, until],
  );
  const scopeSignature = useMemo(
    () => JSON.stringify([name, listFilters, sortOptions, url.urlState.size]),
    [name, listFilters, sortOptions, url.urlState.size],
  );
  const selection = useSelectionScopeState(scopeSignature, onClearBulkResult);

  return {
    scopedTotals,
    serverSortableKeys,
    sortableKeys,
    url,
    since,
    until,
    landing,
    listFilters,
    sortOptions,
    selection,
  };
}

type UseEntityQueriesAndPaginationParams = {
  name: EntityName;
  ui: EntityUiSpec;
  guards: ReturnType<typeof useEntitySessionGuards>;
  scopedTotals: boolean;
  serverSortableKeys: Set<string>;
  sortableKeys: Set<string>;
  url: ReturnType<typeof useEntityUrlControls>;
  since: string;
  until?: string;
  listFilters: Record<string, unknown>;
  sortOptions: { sort: string; order: "asc" | "desc"; sinceIso?: string; untilIso?: string };
  selectedCount: number;
  visibleKeys: string[];
};

function useSortedRows(
  rawRows: EntityRow[] | undefined,
  stats: Map<string, ReportRow>,
  sourceNames: Map<string, string>,
  networkNames: Map<string, string>,
  clientSortKey: string | null,
  order: "asc" | "desc",
): EntityRow[] {
  return useMemo(() => {
    const base = rawRows ?? [];
    if (!clientSortKey) return base;
    return [...base].sort((a, b) =>
      compareSortValues(
        resolveClientRowSortValue(a, clientSortKey, stats, sourceNames, networkNames),
        resolveClientRowSortValue(b, clientSortKey, stats, sourceNames, networkNames),
        order,
      ),
    );
  }, [rawRows, clientSortKey, stats, sourceNames, networkNames, order]);
}

function useEntityNameMap(rows: EntityRow[] | undefined): Map<string, string> {
  return useMemo(() => new Map((rows ?? []).map((row) => [String(row.id), String(row.name ?? row.id)])), [rows]);
}

function useEntityQueriesAndPagination({
  name,
  ui,
  guards,
  scopedTotals,
  serverSortableKeys,
  sortableKeys,
  url,
  since,
  until,
  listFilters,
  sortOptions,
  selectedCount,
  visibleKeys,
}: UseEntityQueriesAndPaginationParams) {
  const supportsGroup = entityConfig(name).fields.some((field) => field.key === "group_name");
  const flowsColumnVisible = name === "campaigns" && visibleKeys.includes("flows");
  const isClientSort = !serverSortableKeys.has(url.urlState.sort);
  const queries = useEntityQueries({
    name,
    ui,
    offersReadable: guards.offersReadable,
    listIdentity: guards.listIdentity,
    offersIdentity: guards.offersIdentity,
    campaignsIdentity: guards.campaignsIdentity,
    supportsGroup,
    selectedCount,
    scopedTotals,
    listFilters,
    sortOptions,
    sort: sortOptions.sort,
    order: sortOptions.order,
    page: url.page,
    pageSize: url.urlState.size,
    flowsColumnVisible,
    since,
    until,
    clicksFlag: url.urlState.clicks,
    assertOfferReadSession: guards.assertOfferReadSession,
  });
  const sourceNames = useEntityNameMap(queries.sourcesQ.data);
  const networkNames = useEntityNameMap(queries.networksQ.data);
  const rows = useSortedRows(
    guards.offersReadable ? queries.listQ.data?.rows : undefined,
    queries.stats,
    sourceNames,
    networkNames,
    isClientSort ? url.urlState.sort : null,
    url.urlState.order,
  );
  const total = guards.offersReadable ? (queries.listQ.data?.total ?? 0) : 0;
  const pages = totalPages(total, url.urlState.size);
  const pagination = useEntityPaginationEffects({
    name,
    page: url.page,
    pages,
    pageSize: url.urlState.size,
    total,
    listQueryKey: queries.listQueryKey,
    listQ: queries.listQ,
    listFilters,
    sortOptions,
    flowsColumnVisible,
    assertOfferReadSession: guards.assertOfferReadSession,
    writeListState: url.writeListState,
  });
  return {
    supportsGroup,
    flowsColumnVisible,
    queries,
    rows,
    total,
    pages,
    sourceNames,
    networkNames,
    sortableKeys,
    ...pagination,
  };
}

type FormatEntityListResultParams = {
  config: EntityConfig;
  ui: EntityUiSpec;
  qc: ReturnType<typeof useQueryClient>;
  guards: ReturnType<typeof useEntitySessionGuards>;
  scopedTotals: boolean;
  sortableKeys: Set<string>;
  url: ReturnType<typeof useEntityUrlControls>;
  landing: string | null;
  dateOpen: boolean;
  setDateOpen: React.Dispatch<React.SetStateAction<boolean>>;
  jumpValue: string;
  setJumpValue: React.Dispatch<React.SetStateAction<string>>;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  qp: ReturnType<typeof useEntityQueriesAndPagination>;
  selection: ReturnType<typeof useSelectionScopeState>;
  sortByColumn: (key: string) => void;
  applyJump: () => void;
};

function formatEntityListResult({
  config,
  ui,
  qc,
  guards,
  scopedTotals,
  sortableKeys,
  url,
  landing,
  dateOpen,
  setDateOpen,
  jumpValue,
  setJumpValue,
  listFilters,
  sortOptions,
  qp,
  selection,
  sortByColumn,
  applyJump,
}: FormatEntityListResultParams) {
  return {
    config,
    ui,
    qc,
    ...guards,
    scopedTotals,
    sortableKeys,
    supportsGroup: qp.supportsGroup,
    ...url,
    state: url.urlState.state || null,
    group: url.urlState.group || null,
    source: url.urlState.source || null,
    network: url.urlState.network || null,
    landing,
    pageSize: url.urlState.size,
    sort: url.urlState.sort,
    order: url.urlState.order,
    rangeLabel: formatRangeLabel(url.dateValue),
    dateOpen,
    setDateOpen,
    goToPage: qp.goToPage,
    jumpValue,
    setJumpValue,
    applyJump,
    prefetchPage: qp.prefetchPage,
    listFilters,
    sortOptions,
    flowsColumnVisible: qp.flowsColumnVisible,
    ...qp.queries,
    totalsReady: qp.queries.statsQ.isSuccess,
    sourceNames: qp.sourceNames,
    networkNames: qp.networkNames,
    rows: qp.rows,
    total: qp.total,
    pages: qp.pages,
    pageIds: qp.rows.map((row) => String(row.id)),
    ...selection,
    selectedRecords: qp.rows.filter((row) => selection.selected.includes(String(row.id))),
    sortByColumn,
    scopeActionable: !qp.queries.listQ.isPlaceholderData && url.search === url.deferredSearch,
  };
}

/**
 * Manages entity list URL state, permission/session guards, list/stats queries, pagination, and selection.
 */
export function useEntityListState({
  name,
  visibleKeys,
  onClearBulkResult,
}: {
  name: EntityName;
  visibleKeys: string[];
  onClearBulkResult: () => void;
}) {
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  const qc = useQueryClient();
  const guards = useEntitySessionGuards(name);
  const {
    scopedTotals,
    serverSortableKeys,
    sortableKeys,
    url,
    since,
    until,
    landing,
    listFilters,
    sortOptions,
    selection,
  } = useEntityScopeAndFilters(name, config, ui, onClearBulkResult);

  const [jumpValue, setJumpValue] = useState("");
  const [dateOpen, setDateOpen] = useState(false);

  const qp = useEntityQueriesAndPagination({
    name,
    ui,
    guards,
    scopedTotals,
    serverSortableKeys,
    sortableKeys,
    url,
    since,
    until,
    listFilters,
    sortOptions,
    selectedCount: selection.selected.length,
    visibleKeys,
  });

  const sortByColumn = (key: string) => {
    if (!sortableKeys.has(key)) return;
    const nextOrder = url.urlState.sort === key ? (url.urlState.order === "asc" ? "desc" : "asc") : url.urlState.order;
    url.writeListState({ sort: key, order: nextOrder, page: 0 });
    selection.clearSelection();
  };
  const applyJump = () => {
    const next = parseJumpPage(jumpValue, qp.pages);
    if (next == null) return;
    qp.goToPage(next - 1);
    setJumpValue("");
  };

  return formatEntityListResult({
    config,
    ui,
    qc,
    guards,
    scopedTotals,
    sortableKeys,
    url,
    landing,
    dateOpen,
    setDateOpen,
    jumpValue,
    setJumpValue,
    listFilters,
    sortOptions,
    qp,
    selection,
    sortByColumn,
    applyJump,
  });
}
