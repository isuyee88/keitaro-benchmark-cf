import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import type { FilterRule, FilterScope } from "../../../shared/table-filters";
import { logRangeBounds, readLogQuery, writeLogQuery } from "./log-query";

interface LogSession<C> {
  search: string;
  snapshot: number;
  revision: string;
  page: number;
  cursors: Array<C | undefined>;
}

/** Both log views mount with search as their React key, resetting snapshots/cursors on navigation. */
export function useLogQuery<C>(scope: FilterScope) {
  const [params, setParams] = useSearchParams();
  const search = params.toString();
  const selection = useMemo(() => readLogQuery(new URLSearchParams(search), scope), [search, scope]);
  const [stored, setSession] = useState<LogSession<C>>(() => ({
    search,
    snapshot: Date.now(),
    revision: crypto.randomUUID(),
    page: 0,
    cursors: [undefined],
  }));
  // #447：列选择（cols）写进 URL 但不再触发视图重挂载（重挂载会关掉列面板）。
  // 此后就地同步 search，保留 snapshot/revision/分页游标——否则 ready 永远 false，
  // 行清空、导出按钮禁用。其余参数变化仍走重挂载路径。
  useEffect(() => {
    if (stored.search === search) return;
    const prev = new URLSearchParams(stored.search);
    const next = new URLSearchParams(search);
    prev.delete("cols");
    next.delete("cols");
    if (prev.toString() === next.toString()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- #447：仅 cols 变化时必须就地同步 search（保留 snapshot/游标），走重挂载会关闭列面板
      setSession((current) => ({ ...current, search }));
    }
  }, [search, stored.search]);
  const ready = stored.search === search;
  const session = stored;
  const bounds = useMemo(
    () => logRangeBounds(selection.dateRange, session.snapshot),
    [selection.dateRange, session.snapshot],
  );
  const refresh = () =>
    setSession((current) => ({
      ...current,
      snapshot: Date.now(),
      revision: crypto.randomUUID(),
      page: 0,
      cursors: [undefined],
    }));
  const resetPage = () => setSession((current) => ({ ...current, page: 0, cursors: [undefined] }));
  const navigate = (next: URLSearchParams, replace = false) => {
    const nextSearch = next.toString();
    if (nextSearch === search) {
      refresh();
      return;
    }
    // The keyed destination mount supplies its own fresh snapshot and revision.
    // Updating the old mount can issue a superseded query or outlive a cancelled navigation.
    setParams(next, { replace });
  };
  const apply = (filters: FilterRule[], range = selection.dateRange) => {
    navigate(writeLogQuery(params, { ...selection, filters, dateRange: range }));
  };
  return {
    ...selection,
    ...bounds,
    ready,
    page: session.page,
    cursor: session.cursors[session.page],
    revision: session.revision,
    refresh,
    resetPage,
    apply,
    setPageSize: (pageSize: number) => navigate(writeLogQuery(params, { ...selection, pageSize }), true),
    previous: () => setSession((current) => ({ ...current, page: Math.max(0, current.page - 1) })),
    next: (cursor?: C) =>
      setSession((current) => ({
        ...current,
        page: current.page + 1,
        cursors: [...current.cursors.slice(0, current.page + 1), cursor],
      })),
    resetQuery: () =>
      navigate(writeLogQuery(params, { dateRange: { kind: "preset", key: "24h" }, filters: [], pageSize: 25 }), true),
  };
}
