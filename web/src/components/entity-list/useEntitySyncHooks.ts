/**
 * @module web/src/components/entity-list/useEntitySyncHooks
 * Viewport, URL-synced optimistic draft hooks, and page bounds/invalidation guards for MantineEntityList.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import type { CampaignListState } from "../../lib/campaign-list-state";
import { listEntitiesPage, type EntityName } from "../../lib/entities";
import { maxOffsetPage } from "../../lib/pagination";
import { shouldPrefetchData } from "../../lib/prefetch";

/**
 * Tracks whether the current viewport matches the narrow/mobile breakpoint (`max-width: 48em`).
 */
export function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 48em)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 48em)");
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return narrow;
}

/**
 * Optimistic local draft for the search input, synced when external URL navigation changes `urlValue`.
 */
export function useSyncedSearchField(urlValue: string): readonly [string, (next: string) => void] {
  const [value, setValue] = useState(urlValue);
  const written = useRef(urlValue);
  useEffect(() => {
    if (urlValue === written.current) return;
    written.current = urlValue;
    setValue(urlValue);
  }, [urlValue]);
  const write = useCallback((next: string) => {
    written.current = next.slice(0, 100);
    setValue(next);
  }, []);
  return [value, write] as const;
}

/**
 * Optimistic local draft for boolean filter checkboxes, synced on external URL changes.
 */
export function useSyncedFlag(urlValue: boolean): readonly [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(urlValue);
  const written = useRef(urlValue);
  useEffect(() => {
    if (urlValue === written.current) return;
    written.current = urlValue;
    setValue(urlValue);
  }, [urlValue]);
  const write = useCallback((next: boolean) => {
    written.current = next;
    setValue(next);
  }, []);
  return [value, write] as const;
}

/**
 * Optimistic local draft for numeric pagination state, synced on external URL changes.
 */
export function useSyncedNumberField(urlValue: number): readonly [number, (next: number) => void] {
  const [value, setValue] = useState(urlValue);
  const written = useRef(urlValue);
  useEffect(() => {
    if (urlValue === written.current) return;
    written.current = urlValue;
    setValue(urlValue);
  }, [urlValue]);
  const write = useCallback((next: number) => {
    const target = Math.max(0, Math.trunc(next));
    written.current = target;
    setValue(target);
  }, []);
  return [value, write] as const;
}

/**
 * Manages page navigation timestamps, mount cache validation, out-of-bounds page correction, and page prefetching.
 */
function prefetchEntityPage({
  qc,
  name,
  targetPage,
  pages,
  pageSize,
  listQueryKey,
  listFilters,
  sortOptions,
  flowsColumnVisible,
  assertOfferReadSession,
}: {
  qc: ReturnType<typeof useQueryClient>;
  name: EntityName;
  targetPage: number;
  pages: number;
  pageSize: number;
  listQueryKey: readonly unknown[];
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  flowsColumnVisible: boolean;
  assertOfferReadSession: () => void;
}) {
  if (!shouldPrefetchData() || targetPage < 0 || targetPage >= pages) return;
  const nextKey = [
    listQueryKey[0],
    listQueryKey[1],
    listQueryKey[2],
    { ...(listQueryKey[3] as Record<string, unknown>), page: targetPage },
  ] as const;
  void qc
    .prefetchQuery({
      queryKey: nextKey,
      queryFn: ({ signal }) => {
        assertOfferReadSession();
        return listEntitiesPage(name, {
          limit: pageSize,
          offset: targetPage * pageSize,
          ...listFilters,
          includeCapacity: name === "offers" ? true : undefined,
          includeFlowCounts: flowsColumnVisible ? true : undefined,
          ...sortOptions,
          signal,
        });
      },
      staleTime: 25_000,
    })
    .catch(() => {});
}

type UseEntityPaginationEffectsParams = {
  name: EntityName;
  page: number;
  pages: number;
  pageSize: number;
  total: number;
  listQueryKey: readonly unknown[];
  listQ: UseQueryResult<Awaited<ReturnType<typeof listEntitiesPage>>, Error>;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  flowsColumnVisible: boolean;
  assertOfferReadSession: () => void;
  writeListState: (patch: Partial<CampaignListState>, options?: { replace?: boolean }) => void;
};

export function useEntityPaginationEffects({
  name,
  page,
  pages,
  pageSize,
  total,
  listQueryKey,
  listQ,
  listFilters,
  sortOptions,
  flowsColumnVisible,
  assertOfferReadSession,
  writeListState,
}: UseEntityPaginationEffectsParams) {
  const qc = useQueryClient();
  const pageNavRef = useRef(0);
  const pendingNavRef = useRef(false);
  const mountGuardRef = useRef(false);

  const goToPage = (next: number, mark = true) => {
    const target = Math.max(0, Math.trunc(next));
    pageNavRef.current = Date.now();
    if (mark && target !== page) pendingNavRef.current = true;
    writeListState({ page: target });
  };

  useEffect(() => {
    if (mountGuardRef.current) return;
    mountGuardRef.current = true;
    pageNavRef.current = Date.now();
    const cached = qc.getQueryData<{ total?: number }>(listQueryKey);
    if (!cached || typeof cached.total !== "number") return;
    const lastByCache = Math.min(Math.max(0, Math.ceil(cached.total / pageSize) - 1), maxOffsetPage(pageSize));
    if (page > lastByCache) pendingNavRef.current = true;
  }, [listQueryKey, qc, page, pageSize]);

  useEffect(() => {
    if (!listQ.isSuccess || listQ.isPlaceholderData || listQ.dataUpdatedAt < pageNavRef.current) return;
    const last = Math.min(Math.max(0, Math.ceil(total / pageSize) - 1), maxOffsetPage(pageSize));
    if (Number.isInteger(page) && page > last) {
      queueMicrotask(() => {
        pageNavRef.current = Date.now();
        pendingNavRef.current = true;
        writeListState({ page: last }, { replace: true });
      });
    }
  }, [listQ.isSuccess, listQ.isPlaceholderData, listQ.dataUpdatedAt, page, total, pageSize, writeListState]);

  useEffect(() => {
    if (!pendingNavRef.current) return;
    queueMicrotask(() => {
      if (!pendingNavRef.current) return;
      pendingNavRef.current = false;
      void qc.invalidateQueries(
        { queryKey: listQueryKey, exact: true, refetchType: "active" },
        { cancelRefetch: false },
      );
    });
  }, [listQueryKey, qc]);

  return {
    goToPage,
    prefetchPage: (targetPage: number) =>
      prefetchEntityPage({
        qc,
        name,
        targetPage,
        pages,
        pageSize,
        listQueryKey,
        listFilters,
        sortOptions,
        flowsColumnVisible,
        assertOfferReadSession,
      }),
  };
}
