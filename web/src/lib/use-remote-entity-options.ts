import { useState } from "react";
import { useDebouncedValue } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { getEntity, listEntitiesPage, type EntityName } from "./entities";
import { entitySearchTunables } from "./entity-search-tunables";

export interface RemoteEntityOption {
  value: string;
  label: string;
}

/**
 * #1148 Phase 1: bounded remote-search entity options.
 * Replaces full-catalog listAllEntities() pulls (serial multi-page) with a debounced
 * server-side `q=` query (one page), keeping the selected entry's label always present.
 */
export function useRemoteEntityOptions(name: EntityName, value: string | null | undefined, limit = 25) {
  const [search, setSearch] = useState("");
  const [debounced] = useDebouncedValue(search, entitySearchTunables.debounceMs);

  const listQuery = useQuery({
    queryKey: ["remote-entity-options", name, debounced],
    queryFn: () =>
      listEntitiesPage(name, {
        search: debounced || undefined,
        limit: limit ?? entitySearchTunables.pageSize,
        sort: "id",
        order: "asc",
      }),
    staleTime: entitySearchTunables.staleTimeMs,
    placeholderData: (previous) => previous,
  });

  const selectedQuery = useQuery({
    queryKey: ["remote-entity-selected", name, value],
    queryFn: () => (value ? getEntity(name, value) : null),
    enabled: Boolean(value),
    staleTime: entitySearchTunables.selectedStaleTimeMs,
  });

  let options: RemoteEntityOption[] = (listQuery.data?.rows ?? []).map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }));
  const selected = selectedQuery.data;
  if (selected && !options.some((option) => option.value === String(selected.id))) {
    options = [{ value: String(selected.id), label: String(selected.name ?? selected.id) }, ...options];
  }

  return {
    options,
    search,
    setSearch,
    isFetching: listQuery.isFetching,
    isLoading: listQuery.isLoading,
  };
}
