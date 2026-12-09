import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { FilterRule, FilterScope } from "../../../shared/table-filters";
import {
  logRangeBounds,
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
          dateRange: { kind: "preset", key: scope === "conversions" ? "7d" : "24h" },
          filters: [],
          pageSize: 25,
        }),
        true,
      ),
  };
}
