/**
 * @module web/src/components/entity-list/useEntityQueries
 * React Query data-fetching hooks for entity list rows, lookup options, and report metrics.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { listAllEntities, listEntitiesPage, type EntityName } from "../../lib/entities";
import type { ENTITY_UI } from "../../lib/entity-ui";
import { queryKeys } from "../../lib/query-keys";
import { fetchDimensionReport, fetchLandingProgression, fetchNetworkReport } from "../../lib/report";

import { buildEntityStats } from "./types";

const WORKBENCH_SCOPE: Partial<Record<EntityName, string>> = {
  campaigns: "campaigns",
  offers: "offers",
  landings: "landings",
  sources: "sources",
};

function useLookupOptionQueries(
  name: EntityName,
  ui: (typeof ENTITY_UI)[EntityName],
  supportsGroup: boolean,
  selectedCount: number,
) {
  const sourcesQ = useQuery({
    queryKey: ["mantine-sources"],
    queryFn: () => listAllEntities("sources", {}, { maxRows: 10_000 }),
    enabled: name === "campaigns",
    staleTime: 60_000,
  });
  const groupsQ = useQuery({
    queryKey: ["mantine-groups"],
    queryFn: () => listAllEntities("groups", {}, { maxRows: 10_000 }),
    enabled:
      ui.filters.some((filter) => filter.enabled && filter.key === "group") || (supportsGroup && selectedCount > 0),
    staleTime: 60_000,
  });
  const networksQ = useQuery({
    queryKey: ["mantine-network-options"],
    queryFn: () => listAllEntities("networks", {}, { maxRows: 10_000 }),
    enabled: ui.filters.some((filter) => filter.enabled && filter.key === "network"),
    staleTime: 60_000,
  });
  return { sourcesQ, groupsQ, networksQ };
}

function useEntityStatsQueries({
  name,
  ui,
  scopedTotals,
  listFilters,
  since,
  until,
  offersIdentity,
  campaignsIdentity,
  clicksFlag,
}: {
  name: EntityName;
  ui: (typeof ENTITY_UI)[EntityName];
  scopedTotals: boolean;
  listFilters: Record<string, unknown>;
  since: string;
  until?: string;
  offersIdentity?: string;
  campaignsIdentity?: string;
  clicksFlag?: string;
}) {
  const entityFilter = scopedTotals ? listFilters : undefined;
  const statsScope = name === "networks" ? undefined : WORKBENCH_SCOPE[name];
  const hasMetrics = !!ui.dim || name === "networks";
  const statsQueryKey = useMemo(
    () => [
      "entity-stats",
      name,
      ui.dim,
      since,
      until,
      entityFilter,
      ...(offersIdentity ? [offersIdentity] : []),
      ...(campaignsIdentity ? [campaignsIdentity] : []),
    ],
    [name, ui.dim, since, until, entityFilter, offersIdentity, campaignsIdentity],
  );
  const statsQ = useQuery({
    queryKey: statsQueryKey,
    queryFn: () =>
      name === "networks"
        ? fetchNetworkReport(since, until, entityFilter)
        : fetchDimensionReport(ui.dim!, since, {
            metrics: true,
            untilIso: until,
            entityScope: statsScope,
            entityFilter,
          }),
    enabled: hasMetrics,
    staleTime: 30_000,
    retry: false,
  });

  const landingLpQueryKey = useMemo(() => ["entity-landing-lp", since, until], [since, until]);
  const landingLpQ = useQuery({
    queryKey: landingLpQueryKey,
    queryFn: () => (name === "landings" ? fetchLandingProgression(since, until) : new Map<string, never>()),
    enabled: name === "landings" && hasMetrics,
    staleTime: 30_000,
    retry: false,
  });

  const stats = useMemo(
    () => buildEntityStats(statsQ.data, landingLpQ.data, name),
    [statsQ.data, landingLpQ.data, name],
  );
  const totals = useMemo(
    () => (statsQ.data ?? []).filter((row) => clicksFlag !== "1" || Number(row.clicks ?? 0) > 0),
    [statsQ.data, clicksFlag],
  );

  return { statsQueryKey, landingLpQueryKey, statsQ, landingLpQ, stats, totals };
}

/**
 * Fetches paginated entity rows, filter lookup lists, and dimension/LP progression metrics.
 */
export function useEntityQueries(params: {
  name: EntityName;
  ui: (typeof ENTITY_UI)[EntityName];
  offersReadable: boolean;
  listIdentity?: string;
  offersIdentity?: string;
  campaignsIdentity?: string;
  supportsGroup: boolean;
  selectedCount: number;
  scopedTotals: boolean;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  sort: string;
  order: "asc" | "desc";
  page: number;
  pageSize: number;
  flowsColumnVisible: boolean;
  since: string;
  until?: string;
  clicksFlag?: string;
  assertOfferReadSession: () => void;
}) {
  const {
    name,
    ui,
    offersReadable,
    listIdentity,
    supportsGroup,
    selectedCount,
    listFilters,
    sortOptions,
    sort,
    order,
    page,
    pageSize,
    flowsColumnVisible,
    assertOfferReadSession,
  } = params;

  const listQueryKey = useMemo(
    () =>
      queryKeys.entities.list(name, {
        ...(listFilters as Record<string, string | boolean | undefined>),
        sort,
        order,
        sinceIso: sortOptions.sinceIso as string | undefined,
        untilIso: sortOptions.untilIso as string | undefined,
        page,
        pageSize,
        ...(name === "campaigns" ? { flowCounts: flowsColumnVisible } : {}),
        ...(listIdentity ? { identity: listIdentity } : {}),
      }),
    [name, listFilters, sort, order, sortOptions, page, pageSize, flowsColumnVisible, listIdentity],
  );

  const listQ = useQuery({
    queryKey: listQueryKey,
    enabled: offersReadable,
    queryFn: ({ signal }) => {
      assertOfferReadSession();
      return listEntitiesPage(name, {
        limit: pageSize,
        offset: page * pageSize,
        ...listFilters,
        includeCapacity: name === "offers" ? true : undefined,
        includeFlowCounts: flowsColumnVisible ? true : undefined,
        ...sortOptions,
        signal,
      });
    },
    placeholderData: (previousData, previousQuery) =>
      (name !== "offers" && name !== "campaigns") ||
      (previousQuery?.queryKey[3] as { identity?: string } | undefined)?.identity === listIdentity
        ? previousData
        : undefined,
    retry: false,
  });

  const lookups = useLookupOptionQueries(name, ui, supportsGroup, selectedCount);
  const metrics = useEntityStatsQueries(params);

  return { listQueryKey, listQ, ...lookups, ...metrics };
}
