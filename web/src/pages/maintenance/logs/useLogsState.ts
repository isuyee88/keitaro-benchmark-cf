/**
 * @module web/src/pages/maintenance/logs/useLogsState
 * State, URL synchronization, server-side queries, and clean mutation hook for Maintenance → Logs.
 */
import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import { fetchClicks, type ClickRow } from "../../../lib/clicks";
import { fetchConversions, type ConversionRow } from "../../../lib/conversions";
import { apiFetch } from "../../../lib/api";
import { queryKeys } from "../../../lib/query-keys";
import type { LogLabelResolver } from "../../../lib/system-log-meta";
import { mapLogRows } from "./mapLogRows";
import { useLogsClean } from "./useLogsClean";
import { logsQueryParams, parseLogsQuery, type LogsUrlState } from "../../../lib/maintenance-url";
import { nextTabIndex } from "../../../lib/tab-navigation";
import {
  EMPTY_SUMMARY,
  KNOWN_SYSTEM_CATEGORIES,
  TABS,
  newWindow,
  type HistoryCursor,
  type LogSummary,
  type RollupRun,
  type SystemAdminLog,
  type Tab,
} from "./types";

/** #528：服务端检索输入去抖——连续输入只发一次请求。 */
function useDebouncedValue(value: string, ms = 300): string {
  const [debounced, setDebounced] = useState(value);
  if (value === "" && debounced !== "") setDebounced("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return value === "" ? value : debounced;
}

interface LogsQueriesArgs {
  tab: Tab;
  revision: string;
  page: number;
  cursor: HistoryCursor | undefined;
  sinceIso: string;
  untilIso: string;
  query: string;
  level: string;
  category: string;
  action: string;
  pageSize: number;
}

function useLogsQueries(args: LogsQueriesArgs) {
  const { tab, revision, page, cursor, sinceIso, untilIso, query, level, category, action, pageSize } = args;
  const rollupParams = new URLSearchParams({ limit: String(pageSize), until_iso: untilIso });
  if (cursor) rollupParams.set("before", cursor.before);
  if (query) rollupParams.set("q", query);
  if (level) rollupParams.set("level", level);

  const systemParams = new URLSearchParams(rollupParams);
  if (category && category !== "rollup") systemParams.set("category", category);
  if (action) systemParams.set("action", action);

  const rollupEnabled = tab === "System" && (category === "" || category === "rollup") && !action;
  const systemAdminEnabled = tab === "System" && category !== "rollup";

  const rollup = useQuery({
    queryKey: queryKeys.logs.maintenance.rollupStatus(revision, page, cursor, query, level),
    queryFn: ({ signal }) =>
      apiFetch<{ ok: true; runs: RollupRun[]; next_before?: string | null }>(
        `/api/admin/rollup/status?${rollupParams}`,
        { signal },
      ),
    retry: false,
    enabled: rollupEnabled,
  });

  const systemAdminLogs = useQuery({
    queryKey: queryKeys.logs.maintenance.systemAdminLogs(revision, page, cursor, query, level, category, action),
    queryFn: ({ signal }) =>
      apiFetch<{ ok: true; logs: SystemAdminLog[]; categories?: string[]; next_before?: string | null }>(
        `/api/admin/logs/system?${systemParams}`,
        { signal },
      ),
    retry: false,
    enabled: systemAdminEnabled,
  });

  const conversions = useQuery({
    queryKey: queryKeys.logs.maintenance.receivedPostbacks(revision, page, cursor, query),
    queryFn: () =>
      fetchConversions({
        sinceIso,
        untilIso,
        limit: 100,
        idSearch: query || undefined,
        cursor: cursor ? { before: cursor.before, beforeId: Number(cursor.beforeId) || undefined } : undefined,
        contextSnapshotIso: cursor?.contextSnapshotIso,
      }),
    retry: false,
    enabled: tab === "Received postbacks",
  });

  const clicks = useQuery({
    queryKey: queryKeys.logs.maintenance.traffic(revision, page, cursor, query),
    queryFn: () =>
      fetchClicks({
        sinceIso,
        untilIso,
        limit: 100,
        idSearch: query || undefined,
        cursor: cursor
          ? { before: cursor.before, beforeId: cursor.beforeId === undefined ? undefined : String(cursor.beforeId) }
          : undefined,
      }),
    retry: false,
    enabled: tab === "Traffic log",
  });

  return { rollupEnabled, systemAdminEnabled, rollup, systemAdminLogs, conversions, clicks };
}

type RollupQuery = UseQueryResult<{ ok: true; runs: RollupRun[]; next_before?: string | null }>;
type SystemLogsQuery = UseQueryResult<{
  ok: true;
  logs: SystemAdminLog[];
  categories?: string[];
  next_before?: string | null;
}>;
type ConversionsQuery = UseQueryResult<{
  rows: ConversionRow[];
  nextBefore?: string | null;
  nextBeforeId?: number | string | null;
  contextSnapshotIso?: string;
}>;
type ClicksQuery = UseQueryResult<{
  rows: ClickRow[];
  nextBefore?: string | null;
  nextBeforeId?: number | string | null;
}>;

function pickSystemNextBefore(
  rollupEnabled: boolean,
  systemAdminEnabled: boolean,
  rollup: RollupQuery,
  systemAdminLogs: SystemLogsQuery,
): string | null {
  const candidates = [
    systemAdminEnabled ? systemAdminLogs.data?.next_before : null,
    rollupEnabled ? rollup.data?.next_before : null,
  ].filter((v): v is string => Boolean(v));
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => b.localeCompare(a))[0];
}

function deriveSystemLogsState(
  rollupEnabled: boolean,
  systemAdminEnabled: boolean,
  rollup: RollupQuery,
  systemAdminLogs: SystemLogsQuery,
) {
  const active = systemAdminEnabled ? systemAdminLogs : rollup;
  const isFetching = (rollupEnabled && rollup.isFetching) || (systemAdminEnabled && systemAdminLogs.isFetching);
  const error = (systemAdminEnabled ? systemAdminLogs.error : null) ?? (rollupEnabled ? rollup.error : null);
  const loading = (rollupEnabled && rollup.isLoading) || (systemAdminEnabled && systemAdminLogs.isLoading);
  const systemNextBefore = pickSystemNextBefore(rollupEnabled, systemAdminEnabled, rollup, systemAdminLogs);
  const nextCursor: HistoryCursor | undefined = systemNextBefore ? { before: systemNextBefore } : undefined;
  return { active, isFetching, error, loading, nextCursor };
}

function deriveActiveLogsState(
  tab: Tab,
  q: {
    rollupEnabled: boolean;
    systemAdminEnabled: boolean;
    rollup: RollupQuery;
    systemAdminLogs: SystemLogsQuery;
    conversions: ConversionsQuery;
    clicks: ClicksQuery;
  },
) {
  if (tab === "System") {
    return deriveSystemLogsState(q.rollupEnabled, q.systemAdminEnabled, q.rollup, q.systemAdminLogs);
  }
  if (tab === "Received postbacks") {
    const d = q.conversions.data;
    const nextCursor = d?.nextBefore
      ? { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined, contextSnapshotIso: d.contextSnapshotIso }
      : undefined;
    return {
      active: q.conversions,
      isFetching: q.conversions.isFetching,
      error: q.conversions.error,
      loading: q.conversions.isLoading,
      nextCursor,
    };
  }
  if (tab === "Traffic log") {
    const d = q.clicks.data;
    const nextCursor = d?.nextBefore ? { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined } : undefined;
    return {
      active: q.clicks,
      isFetching: q.clicks.isFetching,
      error: q.clicks.error,
      loading: q.clicks.isLoading,
      nextCursor,
    };
  }
  return { active: null, isFetching: false, error: null, loading: false, nextCursor: undefined };
}

function useLogsUrlSync() {
  const [params, setParams] = useSearchParams();
  const urlState = useMemo(() => parseLogsQuery(params), [params]);
  const [window, setWindow] = useState(newWindow);

  const updateLogsUrl = (patch: Partial<LogsUrlState>, options?: { replace?: boolean }) => {
    const current = new URLSearchParams(location.search);
    setParams(logsQueryParams(current, { ...parseLogsQuery(current), ...patch }), options);
  };

  const switchTab = (nextTab: Tab) => {
    if (nextTab === urlState.tab) return;
    setWindow(newWindow());
    updateLogsUrl({ tab: nextTab, q: "", level: "", category: "", action: "" });
  };

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const nextIndex = nextTabIndex(event.key, TABS.indexOf(urlState.tab), TABS.length);
    if (nextIndex === null) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
    switchTab(TABS[nextIndex]);
  };

  // #528：检索下沉到服务端——跨页命中历史记录，而不是只过滤已加载的一页。
  const query = useDebouncedValue(urlState.q.trim());
  const [prev, setPrev] = useState({
    query,
    level: urlState.level,
    category: urlState.category,
    action: urlState.action,
  });
  if (
    prev.query !== query ||
    prev.level !== urlState.level ||
    prev.category !== urlState.category ||
    prev.action !== urlState.action
  ) {
    setPrev({ query, level: urlState.level, category: urlState.category, action: urlState.action });
    setWindow(newWindow());
  }

  return { ...urlState, query, window, setWindow, updateLogsUrl, switchTab, onTabKeyDown };
}

function useLogsDerivedAndActions(opts: {
  tab: ReturnType<typeof useLogsUrlSync>["tab"];
  q: ReturnType<typeof useLogsQueries>;
  t: ReturnType<typeof useTranslation>["t"];
  logLabel: LogLabelResolver;
  setWindow: ReturnType<typeof useLogsUrlSync>["setWindow"];
}) {
  const { tab, q, t, logLabel, setWindow } = opts;
  const availableCategories = useMemo(() => {
    const merged = new Set<string>(KNOWN_SYSTEM_CATEGORIES);
    for (const c of q.systemAdminLogs.data?.categories ?? []) merged.add(c);
    return [...merged];
  }, [q.systemAdminLogs.data?.categories]);

  const rows = useMemo(
    () =>
      mapLogRows({
        tab,
        rollupEnabled: q.rollupEnabled,
        systemAdminEnabled: q.systemAdminEnabled,
        rollupRuns: q.rollup.data?.runs,
        systemAdminLogs: q.systemAdminLogs.data?.logs,
        conversions: q.conversions.data?.rows,
        clicks: q.clicks.data?.rows,
        t,
        logLabel,
      }),
    [
      tab,
      q.rollupEnabled,
      q.systemAdminEnabled,
      q.rollup.data,
      q.systemAdminLogs.data,
      q.conversions.data,
      q.clicks.data,
      t,
      logLabel,
    ],
  );

  const summary = useMemo<LogSummary>(() => {
    if (tab !== "Received postbacks") return EMPTY_SUMMARY;
    return {
      total: rows.length,
      success: rows.filter((r) => r.level === "APPROVED").length,
      failed: rows.filter((r) => r.level === "REJECTED").length,
    };
  }, [tab, rows]);
  const showSummary = tab === "Received postbacks" && q.conversions.isSuccess && !q.conversions.isError;
  const activeState = deriveActiveLogsState(tab, q);

  const reload = () => setWindow(newWindow());
  const next = () => {
    if (!activeState.nextCursor || activeState.isFetching || activeState.error) return;
    setWindow((current) => ({
      ...current,
      page: current.page + 1,
      cursors: [...current.cursors.slice(0, current.page + 1), activeState.nextCursor!],
    }));
  };
  const prevPage = () => setWindow((current) => ({ ...current, page: Math.max(0, current.page - 1) }));
  const retryActive = () => {
    if (tab === "System") {
      if (q.systemAdminEnabled) void q.systemAdminLogs.refetch();
      if (q.rollupEnabled) void q.rollup.refetch();
    } else {
      void activeState.active?.refetch();
    }
  };

  return { availableCategories, rows, summary, showSummary, activeState, reload, next, prevPage, retryActive };
}

export function useLogsState() {
  const { t } = useTranslation();
  const logLabel = useMemo<LogLabelResolver>(
    () => (key, defaultValue, values) => t(key, defaultValue, values ?? {}),
    [t],
  );
  const {
    tab,
    q: search,
    level,
    category,
    action,
    query,
    window,
    setWindow,
    updateLogsUrl,
    switchTab,
    onTabKeyDown,
  } = useLogsUrlSync();
  const [selectedDetail, setSelectedDetail] = useState<SystemAdminLog | null>(null);

  const cursor = window.cursors[window.page];
  const untilIso = new Date(window.snapshot).toISOString();
  const sinceIso = new Date(window.snapshot - 7 * 24 * 3600_000).toISOString();
  const pageSize = 100;
  const q = useLogsQueries({
    tab,
    revision: window.revision,
    page: window.page,
    cursor,
    sinceIso,
    untilIso,
    query,
    level,
    category,
    action,
    pageSize,
  });

  const { availableCategories, rows, summary, showSummary, activeState, reload, next, prevPage, retryActive } =
    useLogsDerivedAndActions({ tab, q, t, logLabel, setWindow });

  return {
    t,
    logLabel,
    tab,
    search,
    level,
    category,
    action,
    selectedDetail,
    setSelectedDetail,
    window,
    pageSize,
    sinceIso,
    untilIso,
    availableCategories,
    rows,
    summary,
    showSummary,
    ...activeState,
    ...useLogsClean(tab, t),
    updateLogsUrl,
    switchTab,
    onTabKeyDown,
    reload,
    next,
    prevPage,
    retryActive,
  };
}
