/**
 * @module web/src/pages/dashboard/dashboardQueryHooks
 * Bootstrap and standalone React Query hooks and section resolvers for the Dashboard.
 */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchClicks, type ClickPage } from "../../lib/clicks";
import { readDashboardSessionCache, writeDashboardSessionCache } from "../../lib/dashboard-cache";
import {
  fetchDashboardBootstrap,
  type BootstrapSection,
  type CampaignOption,
  type DashboardBootstrapResult,
} from "../../lib/dashboard-bootstrap";
import { dashboardStandalonePlan, resolveBootstrapSection } from "../../lib/dashboard-query-policy";
import type { DashboardPanelKey } from "../../lib/dashboard-state";
import { listAllEntities } from "../../lib/entities";
import { queryKeys } from "../../lib/query-keys";
import { fetchTimeSeriesReport, type TimeSeriesPoint } from "../../lib/report";
import { fetchSummary } from "../../lib/stats";

/** Supported time-series bucket granularities for Dashboard queries. */
export type DashboardBucket = "hour" | "day" | "month";

/** Scope parameters derived from the Dashboard URL query state. */
export interface DashboardQueryScope {
  identity: string;
  since: string;
  until?: string;
  campaignId: string;
  bucket: DashboardBucket;
  panelDims: DashboardPanelKey[];
  panelDimsKey: string;
  needSummary: boolean;
  needRecent: boolean;
  compareSinceIso: string | null;
}

function toSeriesSection(
  section?: BootstrapSection<{ rows: TimeSeriesPoint[] }>,
): BootstrapSection<TimeSeriesPoint[]> | undefined {
  if (!section) return undefined;
  return section.ok ? { ok: true, data: section.data.rows } : section;
}

function buildBootstrapScopeHash(scope: DashboardQueryScope): string {
  return JSON.stringify([
    scope.since,
    scope.until ?? "",
    scope.campaignId,
    scope.bucket,
    scope.panelDimsKey,
    scope.needSummary,
    scope.needRecent,
    scope.compareSinceIso ?? "",
  ]);
}

function resolveCampaignTruncated(bootstrapData?: Extract<DashboardBootstrapResult, { supported: true }>): boolean {
  return Boolean(bootstrapData?.campaigns?.ok && bootstrapData.campaigns.data.truncated);
}

/**
 * Fetches the consolidated Dashboard bootstrap payload and computes the standalone fallback plan.
 */
export function useDashboardBootstrap(
  scope: DashboardQueryScope,
  activeRetries: { scope: string; summary?: boolean; series?: boolean; campaigns?: boolean },
) {
  const qc = useQueryClient();
  const bootstrapKey = queryKeys.dashboard.bootstrap({
    since: scope.since,
    until: scope.until,
    campaignId: scope.campaignId,
    bucket: scope.bucket,
    panelDimsKey: scope.panelDimsKey,
    needSummary: scope.needSummary,
    needRecent: scope.needRecent,
    compareSinceIso: scope.compareSinceIso,
    identity: scope.identity,
  });
  const scopeHash = buildBootstrapScopeHash(scope);
  const campaignsKey = queryKeys.dashboard.campaigns(scope.identity);
  const bootstrapQuery = useQuery({
    queryKey: bootstrapKey,
    queryFn: async ({ signal }) => {
      const result = await fetchDashboardBootstrap({
        sinceIso: scope.since,
        untilIso: scope.until,
        campaignId: scope.campaignId || undefined,
        bucket: scope.bucket,
        dims: scope.panelDims,
        includeSummary: scope.needSummary,
        includeRecent: scope.needRecent,
        recentLimit: 10,
        includeCampaigns: !qc.getQueryData(campaignsKey),
        compareSinceIso: scope.compareSinceIso,
        signal,
      });
      if (result.supported) {
        writeDashboardSessionCache(scope.identity, scopeHash, result);
      }
      return result;
    },
    initialData: () => readDashboardSessionCache(scope.identity, scopeHash),
    initialDataUpdatedAt: 0,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[10] === scope.identity ? keepPreviousData(previousData) : undefined,
    staleTime: 60_000,
    retry: false,
  });
  const bootstrapData = bootstrapQuery.data?.supported ? bootstrapQuery.data : undefined;
  const fallbackEnabled = bootstrapQuery.data?.supported === false;
  const bootstrapError = bootstrapQuery.isError ? (bootstrapQuery.error as Error) : null;
  const cachedCampaigns = qc.getQueryData<CampaignOption[]>(campaignsKey);
  const plan = dashboardStandalonePlan({
    bootstrapPending: bootstrapQuery.isPending,
    bootstrapError,
    fallbackEnabled,
    needSummary: scope.needSummary,
    needRecent: scope.needRecent,
    compareSinceIso: scope.compareSinceIso,
    campaignsTruncated: resolveCampaignTruncated(bootstrapData),
    hasBootstrapSummary: Boolean(bootstrapData?.summary),
    hasBootstrapCompareSummary: Boolean(bootstrapData?.compareSummary),
    hasBootstrapSeries: Boolean(bootstrapData?.series),
    hasBootstrapCompareSeries: Boolean(bootstrapData?.compareSeries),
    hasBootstrapRecent: Boolean(bootstrapData?.recent),
    hasBootstrapCampaigns: Boolean(bootstrapData?.campaigns),
    cachedCampaigns: Boolean(cachedCampaigns),
    retries: activeRetries,
  });
  return { bootstrapQuery, bootstrapData, fallbackEnabled, bootstrapError, cachedCampaigns, plan };
}

/**
 * Runs standalone fallback queries when bootstrap is unsupported, truncated, or selectively retried.
 */
export function useStandaloneQueries(args: {
  since: string;
  until?: string;
  campaignId: string;
  bucket: DashboardBucket;
  compareSinceIso: string | null;
  identity: string;
  bootstrapCampaignRows?: CampaignOption[];
  plan: ReturnType<typeof dashboardStandalonePlan>;
}) {
  const { since, until, campaignId, bucket, compareSinceIso, identity, bootstrapCampaignRows, plan } = args;
  const compareSummaryQuery = useQuery({
    queryKey: queryKeys.dashboard.summary(compareSinceIso ?? "", since, campaignId, identity),
    queryFn: () => fetchSummary(compareSinceIso!, { untilIso: since, campaignId: campaignId || undefined }),
    retry: false,
    enabled: plan.compareSummary,
  });
  const compareSeriesQuery = useQuery({
    queryKey: queryKeys.dashboard.compareSeries(bucket, compareSinceIso ?? "", since, campaignId, identity),
    queryFn: () =>
      fetchTimeSeriesReport(bucket, compareSinceIso!, {
        metrics: true,
        campaignId: campaignId || undefined,
        untilIso: since,
      }),
    retry: false,
    enabled: plan.compareSeries,
  });
  const campaignsQuery = useQuery({
    queryKey: queryKeys.dashboard.campaigns(identity),
    queryFn: async () =>
      (await listAllEntities("campaigns")).map((row) => ({ id: String(row.id), name: String(row.name ?? row.id) })),
    initialData: bootstrapCampaignRows,
    retry: false,
    enabled: plan.campaigns,
  });
  const summaryQuery = useQuery({
    queryKey: queryKeys.dashboard.summary(since, until, campaignId, identity),
    queryFn: () => fetchSummary(since, { untilIso: until, campaignId: campaignId || undefined }),
    retry: false,
    enabled: plan.summary,
  });
  const seriesQuery = useQuery({
    queryKey: queryKeys.dashboard.series(bucket, since, until, campaignId, identity),
    queryFn: () =>
      fetchTimeSeriesReport(bucket, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
    enabled: plan.series,
  });
  const recentQuery = useQuery({
    queryKey: queryKeys.dashboard.recent(since, until, campaignId, identity),
    queryFn: () => fetchClicks({ sinceIso: since, untilIso: until, limit: 10, campaignId: campaignId || undefined }),
    retry: false,
    enabled: plan.recent,
  });
  return { compareSummaryQuery, compareSeriesQuery, campaignsQuery, summaryQuery, seriesQuery, recentQuery };
}

/**
 * Resolves campaign options and error state across bootstrap and standalone queries.
 */
export function resolveCampaignsState(
  useStandalone: boolean,
  campaignsQuery: ReturnType<typeof useStandaloneQueries>["campaignsQuery"],
  bootstrapData?: Extract<DashboardBootstrapResult, { supported: true }>,
  cachedCampaigns?: CampaignOption[],
): { campaignOptions: CampaignOption[]; campaignsError: Error | null } {
  let campaignOptions: CampaignOption[] = cachedCampaigns ?? [];
  if (useStandalone) campaignOptions = campaignsQuery.data ?? [];
  else if (bootstrapData?.campaigns?.ok && !bootstrapData.campaigns.data.truncated) {
    campaignOptions = bootstrapData.campaigns.data.rows;
  }
  let campaignsError: Error | null = null;
  if (useStandalone) campaignsError = campaignsQuery.isError ? (campaignsQuery.error as Error) : null;
  else if (bootstrapData?.campaigns && !bootstrapData.campaigns.ok) {
    campaignsError = new Error(bootstrapData.campaigns.error);
  }
  return { campaignOptions, campaignsError };
}

/**
 * Resolves each Dashboard section's pending/error/data state from bootstrap or standalone queries.
 */
export function resolveAllSections(args: {
  scope: DashboardQueryScope;
  boot: ReturnType<typeof useDashboardBootstrap>;
  standalone: ReturnType<typeof useStandaloneQueries>;
}) {
  const { scope, boot, standalone } = args;
  const { bootstrapQuery, bootstrapData, bootstrapError, plan } = boot;
  return {
    summaryState: resolveBootstrapSection(
      scope.needSummary,
      plan.summary,
      bootstrapQuery.isPending,
      bootstrapError,
      bootstrapData?.summary,
      standalone.summaryQuery,
    ),
    compareSummaryState: resolveBootstrapSection(
      !!scope.compareSinceIso && scope.needSummary,
      plan.compareSummary,
      bootstrapQuery.isPending,
      bootstrapError,
      bootstrapData?.compareSummary,
      standalone.compareSummaryQuery,
    ),
    seriesState: resolveBootstrapSection(
      true,
      plan.series,
      bootstrapQuery.isPending,
      bootstrapError,
      toSeriesSection(bootstrapData?.series),
      standalone.seriesQuery,
    ),
    compareSeriesState: resolveBootstrapSection(
      !!scope.compareSinceIso,
      plan.compareSeries,
      bootstrapQuery.isPending,
      bootstrapError,
      toSeriesSection(bootstrapData?.compareSeries),
      standalone.compareSeriesQuery,
    ),
    recentState: resolveBootstrapSection<ClickPage>(
      scope.needRecent,
      plan.recent,
      bootstrapQuery.isPending,
      bootstrapError,
      bootstrapData?.recent,
      standalone.recentQuery,
    ),
  };
}
