import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { FilterRule, FilterScope } from "../../../shared/table-filters";
import {
  defaultRangeForScope,
  logRangeBounds,
  MAX_LOG_SEARCH_LENGTH,
  type LogCursor,
  readLogLocation,
  readLogSnapshotValue,
  resetLogObservation,
  writeLogLocation,
  MAX_LOG_PAGE_INDEX,
  readLogPageState,
  readLogQuery,
  readLogSnapshot,
  writeLogPageState,
  writeLogQuery,
} from "./log-query";

const SEARCH_DEBOUNCE_MS = 250;

/**
 * #1538: the search box is a view of the unified URL query. Local typing stays responsive,
 * while the debounced value is written through `applySearch` (which clears page/cursor/snapshot
 * state). Browser Back/Forward/reload/reset wins over stale local typing.
 */
export function useLogSearchInput(search: string, applySearch: (value: string) => void) {
  const [input, setInput] = useState(search);
  const requested = useRef(search);
  const applyRef = useRef(applySearch);
  useEffect(() => {
    applyRef.current = applySearch;
  }, [applySearch]);
  // Adopt an external navigation (Back/Forward/reload/reset) unless it just echoes our own debounce.
  useEffect(() => {
    if (requested.current === search) return;
    requested.current = search;
    setInput(search);
  }, [search]);
  useEffect(() => {
    const next = input.trim().slice(0, MAX_LOG_SEARCH_LENGTH);
    if (next === search || next === requested.current) return;
    const timer = setTimeout(() => {
      requested.current = next;
      applyRef.current(next);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [input, search]);
  return [input, setInput] as const;
}

/** Views are keyed by query/snapshot; page and column navigation preserve that observation. */
export function useLogQuery<C extends LogCursor>(
  scope: FilterScope,
  parseCursor: (value: unknown) => C | undefined,
  allowEmptyCursor = false,
  columns?: readonly string[],
) {
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const params = useMemo(() => readLogLocation(search, hash), [search, hash]);
  const selection = useMemo(() => readLogQuery(new URLSearchParams(search), scope), [search, scope]);
  const [initialSnapshot] = useState(() => Date.now());
  const [revision, setRevision] = useState(() => crypto.randomUUID());
  const restoredSnapshot = readLogSnapshot(params);
  const snapshot = restoredSnapshot ?? initialSnapshot;
  // Old bookmarks did not carry a snapshot. Upgrade them without discarding valid cursor history.
  // A malformed explicit snapshot cannot safely identify the population of a later page.
  const invalidSnapshot = params.has("snapshot") && restoredSnapshot === undefined;
  const pageState = useMemo(
    () =>
      invalidSnapshot ? { page: 0, cursors: [undefined] } : readLogPageState(params, parseCursor, allowEmptyCursor),
    [invalidSnapshot, params, parseCursor, allowEmptyCursor],
  );
  const canAdvance = pageState.page < MAX_LOG_PAGE_INDEX;
  const canonical = writeLogPageState(params, pageState);
  const snapshotIso = new Date(snapshot).toISOString();
  canonical.set("snapshot", snapshotIso);
  const queryContextSnapshot = readLogSnapshotValue(params.get("context_snapshot"));
  const contextSnapshotIso =
    scope === "conversions" && !invalidSnapshot
      ? queryContextSnapshot === undefined
        ? (pageState.cursors[pageState.page]?.contextSnapshotIso ?? snapshotIso)
        : new Date(queryContextSnapshot).toISOString()
      : snapshotIso;
  if (contextSnapshotIso === snapshotIso) canonical.delete("context_snapshot");
  else canonical.set("context_snapshot", contextSnapshotIso);
  // Persist local-storage defaults too, so Back after a reload does not pick up newer preferences.
  if (!params.get("cols") && columns?.length) canonical.set("cols", columns.join(","));
  const { search: canonicalSearch, hash: canonicalHash } = writeLogLocation(canonical);
  const ready = search === canonicalSearch && hash === canonicalHash;
  useEffect(() => {
    if (!ready) void navigate({ search: canonicalSearch, hash: canonicalHash }, { replace: true });
  }, [ready, canonicalSearch, canonicalHash, navigate]);
  const bounds = useMemo(() => logRangeBounds(selection.dateRange, snapshot), [selection.dateRange, snapshot]);
  const refresh = () => {
    const next = resetLogObservation(params);
    const freshSnapshot = new Date().toISOString();
    next.set("snapshot", freshSnapshot);
    // Always bump revision so custom/historical ranges also refetch without remounting the page.
    setRevision(crypto.randomUUID());
    void navigate(writeLogLocation(next), { replace: true });
  };
  const changeQuery = (next: URLSearchParams, replace = false) => {
    const nextWithSnapshot = new URLSearchParams(next);
    nextWithSnapshot.set("snapshot", new Date().toISOString());
    const location = writeLogLocation(nextWithSnapshot);
    if (location.search === search && location.hash === hash) refresh();
    else void navigate(location, { replace });
  };
  const applySearch = (value: string) => {
    const search = value.trim().slice(0, MAX_LOG_SEARCH_LENGTH);
    if (search === selection.search) return;
    changeQuery(writeLogQuery(params, { ...selection, search }));
  };
  return {
    ...selection,
    ...bounds,
    ready,
    contextSnapshotIso,
    page: pageState.page,
    canAdvance,
    cursor: pageState.cursors[pageState.page],
    revision,
    refresh,
    apply: (filters: FilterRule[], dateRange = selection.dateRange) =>
      changeQuery(writeLogQuery(params, { ...selection, filters, dateRange })),
    applySearch,
    setPageSize: (pageSize: number) => changeQuery(writeLogQuery(params, { ...selection, pageSize }), true),
    previous: () => {
      const page = Math.max(0, pageState.page - 1);
      void navigate(
        writeLogLocation(writeLogPageState(params, { page, cursors: pageState.cursors.slice(0, page + 1) })),
      );
    },
    next: (cursor?: C) => {
      if (!canAdvance || (cursor === undefined && !allowEmptyCursor)) return;
      const nextCursor = cursor === undefined ? undefined : parseCursor(cursor);
      if (cursor !== undefined && nextCursor === undefined) return;
      const page = pageState.page + 1;
      void navigate(
        writeLogLocation(
          writeLogPageState(params, { page, cursors: [...pageState.cursors.slice(0, page), nextCursor] }),
        ),
      );
    },
    resetQuery: () =>
      changeQuery(
        writeLogQuery(params, {
          dateRange: defaultRangeForScope(scope),
          filters: [],
          pageSize: 25,
          search: "",
        }),
        true,
      ),
  };
}
