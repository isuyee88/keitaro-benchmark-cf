import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import type { FilterRule, FilterScope } from "../../../shared/table-filters";
import {
  logRangeBounds,
  MAX_LOG_PAGE_INDEX,
  readLogPageState,
  readLogQuery,
  readLogSnapshot,
  writeLogPageState,
  writeLogQuery,
} from "./log-query";

/** Views are keyed by query/snapshot; page and column navigation preserve that observation. */
export function useLogQuery<C>(
  scope: FilterScope,
  parseCursor: (value: unknown) => C | undefined,
  allowEmptyCursor = false,
  columns?: readonly string[],
) {
  const [params, setParams] = useSearchParams();
  const search = params.toString();
  const selection = useMemo(() => readLogQuery(new URLSearchParams(search), scope), [search, scope]);
  const [initialSnapshot] = useState(() => Date.now());
  const [revision, setRevision] = useState(() => crypto.randomUUID());
  const restoredSnapshot = readLogSnapshot(params);
  const snapshot = restoredSnapshot ?? initialSnapshot;
  // Old bookmarks did not carry a snapshot. Upgrade them without discarding valid cursor history.
  // A malformed explicit snapshot cannot safely identify the population of a later page.
  const pageState =
    params.has("snapshot") && restoredSnapshot === undefined
      ? { page: 0, cursors: [undefined] }
      : readLogPageState(params, parseCursor, allowEmptyCursor);
  const canAdvance = pageState.page < MAX_LOG_PAGE_INDEX;
  const canonical = writeLogPageState(params, pageState);
  const snapshotIso = new Date(snapshot).toISOString();
  canonical.set("snapshot", snapshotIso);
  // Persist local-storage defaults too, so Back after a reload does not pick up newer preferences.
  if (!params.get("cols") && columns?.length) canonical.set("cols", columns.join(","));
  const canonicalSearch = canonical.toString();
  const ready = search === canonicalSearch;
  useEffect(() => {
    if (!ready) setParams(new URLSearchParams(canonicalSearch), { replace: true });
  }, [ready, canonicalSearch, setParams]);
  const bounds = useMemo(() => logRangeBounds(selection.dateRange, snapshot), [selection.dateRange, snapshot]);
  const refresh = () => {
    const next = writeLogPageState(params, { page: 0, cursors: [undefined] });
    const freshSnapshot = new Date().toISOString();
    next.set("snapshot", freshSnapshot);
    // A fixed clock or a custom range still needs a fresh request, even when its URL is unchanged.
    if (freshSnapshot === snapshotIso) setRevision(crypto.randomUUID());
    setParams(next, { replace: true });
  };
  const navigate = (next: URLSearchParams, replace = false) => {
    if (next.toString() === search) refresh();
    else setParams(next, { replace });
  };
  return {
    ...selection,
    ...bounds,
    ready,
    snapshotIso,
    page: pageState.page,
    canAdvance,
    cursor: pageState.cursors[pageState.page],
    revision,
    refresh,
    apply: (filters: FilterRule[], dateRange = selection.dateRange) =>
      navigate(writeLogQuery(params, { ...selection, filters, dateRange })),
    setPageSize: (pageSize: number) => navigate(writeLogQuery(params, { ...selection, pageSize }), true),
    previous: () => {
      const page = Math.max(0, pageState.page - 1);
      setParams(writeLogPageState(params, { page, cursors: pageState.cursors.slice(0, page + 1) }));
    },
    next: (cursor?: C) => {
      if (!canAdvance) return;
      const page = pageState.page + 1;
      setParams(writeLogPageState(params, { page, cursors: [...pageState.cursors.slice(0, page), cursor] }));
    },
    resetQuery: () =>
      navigate(
        writeLogQuery(params, {
          dateRange: { kind: "preset", key: scope === "conversions" ? "7d" : "24h" },
          filters: [],
          pageSize: 25,
        }),
        true,
      ),
  };
}
