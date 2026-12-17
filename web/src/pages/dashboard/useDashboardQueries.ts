/**
 * @module web/src/pages/dashboard/useDashboardQueries
 * URL state synchronization, bootstrap/standalone query orchestration, and retry/refresh logic for Dashboard.
 */
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { rangeBounds, type DateRangeValue } from "../../components/DateRange";
import { summaryDeltas } from "../../lib/comparison";
import {
  alignDashboardScopeNow,
  DASHBOARD_PANEL_OPTIONS,
  dashboardQueryParams,
  parseDashboardQuery,
  type DashboardPanelKey,
  type DashboardPreferences,
  type DashboardQueryState,
} from "../../lib/dashboard-state";
import { queryKeys } from "../../lib/query-keys";
import { rangeHours } from "../../lib/report";
import { sessionIdentity } from "../../lib/use-me";
import { RECENT_COLUMNS } from "./constants";
import {
  resolveAllSections,
  resolveCampaignsState,
  useDashboardBootstrap,
  useStandaloneQueries,
  type DashboardBucket,
} from "./dashboardQueryHooks";

function computeBucket(dateValue: DateRangeValue, range: string, since: string, until?: string): DashboardBucket {
  if (dateValue.kind === "custom") {
    return Date.parse(until!) - Date.parse(since) <= 86400_000 * 3 ? "hour" : "day";
  }
  if (range === "24h") return "hour";
  if (range === "this_year" || range === "last_year") return "month";
  return "day";
}

function useRefreshPending(dashFetching: boolean) {
  const [refreshPending, setRefreshPending] = useState(false);
  const sawFetchRef = useRef(false);
  useEffect(() => {
    if (!refreshPending) return;
    if (dashFetching) {
      sawFetchRef.current = true;
      return;
    }
    if (sawFetchRef.current) {
      sawFetchRef.current = false;
      setRefreshPending(false);
    }
  }, [refreshPending, dashFetching]);
  const startRefresh = () => {
    sawFetchRef.current = false;
    setRefreshPending(true);
  };
  return { refreshPending, startRefresh };
}

function useDashboardUrlScope(preferences: DashboardPreferences) {
  const [params, setParams] = useSearchParams();
  const querySnapshot = useMemo(
    () => ({ state: parseDashboardQuery(params), now: alignDashboardScopeNow() }),
    [params],
  );
  const queryState = querySnapshot.state;
  const [manualClock, setManualClock] = useState<{ snapshot: typeof querySnapshot; now: number } | null>(null);
  const { dateValue, campaignId, compare, compareFactor } = queryState;
  const range = dateValue.kind === "preset" ? dateValue.key : "24h";
  const identity = sessionIdentity();

  const updateQuery = (patch: Partial<DashboardQueryState>) => {
    const current = new URLSearchParams(window.location.search);
    const next = dashboardQueryParams(current, { ...parseDashboardQuery(current), ...patch });
    if (patch.dateValue && next.toString() === current.toString() && current.toString() === params.toString()) {
      setManualClock({ snapshot: querySnapshot, now: Date.now() });
    }
    setParams(next);
  };

  useEffect(() => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = dashboardQueryParams(params, queryState);
    if (canonical.toString() !== params.toString()) setParams(canonical, { replace: true });
  }, [params, queryState, setParams]);

  const scopeNow = manualClock?.snapshot === querySnapshot ? manualClock.now : querySnapshot.now;
  const { since, until } = useMemo(() => rangeBounds(dateValue, scopeNow), [dateValue, scopeNow]);
  const bucket = computeBucket(dateValue, range, since, until);
  const selectedPanels = DASHBOARD_PANEL_OPTIONS.filter((panel) => preferences.panels.includes(panel.key));
  const recentColumns = RECENT_COLUMNS.filter((column) => preferences.recentColumns.some((key) => key === column.key));
  const panelDims: DashboardPanelKey[] = useMemo(
    () => (preferences.panelColumns.length > 0 ? selectedPanels.map((panel) => panel.key) : []),
    [preferences.panelColumns.length, selectedPanels],
  );
  const compareSinceIso = useMemo(() => {
    if (compare === "off") return null;
    const factor = compare === "custom" ? Math.max(1, compareFactor) : 1;
    const windowMs = until ? Date.parse(until) - Date.parse(since) : rangeHours(range) * 3600_000;
    return new Date(Date.parse(since) - windowMs * factor).toISOString();
  }, [compare, since, until, range, compareFactor]);

  return {
    params,
    identity,
    querySnapshot,
    setManualClock,
    dateValue,
    range,
    campaignId,
    compare,
    compareFactor,
    since,
    until,
    bucket,
    selectedPanels,
    recentColumns,
    needSummary: preferences.metrics.length > 0,
    needRecent: recentColumns.length > 0,
    panelDims,
    panelDimsKey: panelDims.join(","),
    compareSinceIso,
    updateQuery,
  };
}

function buildRetryHandlers(args: {
  bootstrapScopeKey: string;
  setRetryFlags: React.Dispatch<
    React.SetStateAction<{ scope: string; summary?: boolean; series?: boolean; campaigns?: boolean }>
  >;
  boot: ReturnType<typeof useDashboardBootstrap>;
  standalone: ReturnType<typeof useStandaloneQueries>;
}) {
  const { bootstrapScopeKey, setRetryFlags, boot, standalone } = args;
  return {
    retryCampaigns: () => (boot.plan.campaigns ? standalone.campaignsQuery.refetch() : boot.bootstrapQuery.refetch()),
    retrySummary: () => {
      if (boot.bootstrapError) return boot.bootstrapQuery.refetch();
      setRetryFlags({ scope: bootstrapScopeKey, summary: true });
      return standalone.summaryQuery.refetch();
    },
    retrySeries: () => {
      if (boot.bootstrapError) return boot.bootstrapQuery.refetch();
      setRetryFlags({ scope: bootstrapScopeKey, series: true });
      return standalone.seriesQuery.refetch();
    },
    retryCompareSummary: () =>
      boot.plan.compareSummary ? standalone.compareSummaryQuery.refetch() : boot.bootstrapQuery.refetch(),
    retryCompareSeries: () =>
      boot.plan.compareSeries ? standalone.compareSeriesQuery.refetch() : boot.bootstrapQuery.refetch(),
    retryRecent: () => (boot.plan.recent ? standalone.recentQuery.refetch() : boot.bootstrapQuery.refetch()),
  };
}

/**
 * Orchestrates Dashboard URL query state, consolidated bootstrap fetching, standalone query fallbacks,
 * comparison windows, and manual refresh state.
 */
export function useDashboardQueries(preferences: DashboardPreferences) {
  const qc = useQueryClient();
  const dashFetching = useIsFetching({ queryKey: queryKeys.dashboard.all() }) > 0;
  const { refreshPending, startRefresh } = useRefreshPending(dashFetching);
  const scope = useDashboardUrlScope(preferences);
  const bootstrapScopeKey = JSON.stringify([
    scope.since,
    scope.until ?? "",
    scope.campaignId,
    scope.bucket,
    scope.panelDimsKey,
    scope.needSummary,
    scope.needRecent,
    scope.compareSinceIso ?? "",
  ]);
  const [retryFlags, setRetryFlags] = useState<{
    scope: string;
    summary?: boolean;
    series?: boolean;
    campaigns?: boolean;
  }>({ scope: "" });
  const boot = useDashboardBootstrap(
    scope,
    retryFlags.scope === bootstrapScopeKey ? retryFlags : { scope: bootstrapScopeKey },
  );
  const campData = boot.bootstrapData?.campaigns;
  const standalone = useStandaloneQueries({
    since: scope.since,
    until: scope.until,
    campaignId: scope.campaignId,
    bucket: scope.bucket,
    compareSinceIso: scope.compareSinceIso,
    identity: scope.identity,
    bootstrapCampaignRows: campData?.ok && !campData.data.truncated ? campData.data.rows : undefined,
    plan: boot.plan,
  });
  const sections = resolveAllSections({ scope, boot, standalone });
  const { campaignOptions, campaignsError } = resolveCampaignsState(
    boot.plan.campaigns,
    standalone.campaignsQuery,
    boot.bootstrapData,
    boot.cachedCampaigns,
  );
  const deltas = useMemo(
    () => summaryDeltas(sections.summaryState.data, sections.compareSummaryState.data),
    [sections.summaryState.data, sections.compareSummaryState.data],
  );
  const refresh = () => {
    if (new URLSearchParams(window.location.search).toString() !== scope.params.toString()) return;
    startRefresh();
    const nextNow = Date.now();
    const nextBounds = rangeBounds(scope.dateValue, nextNow);
    if (nextBounds.since === scope.since && nextBounds.until === scope.until) {
      setRetryFlags({ scope: bootstrapScopeKey });
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard.all() });
    } else scope.setManualClock({ snapshot: scope.querySnapshot, now: nextNow });
  };
  return {
    dashFetching,
    refreshPending,
    ...scope,
    refresh,
    bootstrapQuery: boot.bootstrapQuery,
    bootstrapData: boot.bootstrapData,
    bootstrapError: boot.bootstrapError,
    fallbackEnabled: boot.fallbackEnabled,
    campaignOptions,
    campaignsError,
    ...standalone,
    ...sections,
    deltas,
    points: !sections.seriesState.isPending && !sections.seriesState.isError ? (sections.seriesState.data ?? []) : [],
    comparePoints:
      !sections.compareSeriesState.isPending && !sections.compareSeriesState.isError
        ? (sections.compareSeriesState.data ?? [])
        : [],
    ...buildRetryHandlers({ bootstrapScopeKey, setRetryFlags, boot, standalone }),
  };
}
