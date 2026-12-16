import type { BootstrapSection } from "./dashboard-bootstrap";

export interface ResolvedSection<T> {
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  data?: T;
}

export interface DashboardStandaloneInput {
  bootstrapPending: boolean;
  bootstrapError: Error | null;
  fallbackEnabled: boolean;
  needSummary: boolean;
  needRecent: boolean;
  compareSinceIso: string | null;
  campaignsTruncated: boolean;
  hasBootstrapSummary: boolean;
  hasBootstrapCompareSummary: boolean;
  hasBootstrapSeries: boolean;
  hasBootstrapCompareSeries: boolean;
  hasBootstrapRecent: boolean;
  hasBootstrapCampaigns: boolean;
  cachedCampaigns: boolean;
  retries: { summary?: boolean; series?: boolean; campaigns?: boolean };
}

export interface DashboardStandalonePlan {
  compareSummary: boolean;
  compareSeries: boolean;
  campaigns: boolean;
  summary: boolean;
  series: boolean;
  recent: boolean;
}

/**
 * 决定哪些 section 需要降级为独立查询。
 * bootstrap 已覆盖的 section 不重复取数；legacy/error/截断/重试/缺口才启用对应查询。
 */
export function dashboardStandalonePlan(input: DashboardStandaloneInput): DashboardStandalonePlan {
  const missing = (present: boolean) =>
    !input.bootstrapPending && (input.fallbackEnabled || (!input.bootstrapError && !present));
  return {
    compareSummary: !!input.compareSinceIso && missing(input.hasBootstrapCompareSummary),
    compareSeries: !!input.compareSinceIso && missing(input.hasBootstrapCompareSeries),
    campaigns:
      Boolean(input.retries.campaigns) ||
      input.fallbackEnabled ||
      input.campaignsTruncated ||
      (!input.bootstrapPending && !input.bootstrapError && !input.hasBootstrapCampaigns && !input.cachedCampaigns),
    summary: input.needSummary && (Boolean(input.retries.summary) || missing(input.hasBootstrapSummary)),
    series: Boolean(input.retries.series) || missing(input.hasBootstrapSeries),
    recent: input.needRecent && missing(input.hasBootstrapRecent),
  };
}

export function resolveBootstrapSection<T>(
  enabled: boolean,
  useStandalone: boolean,
  bootstrapPending: boolean,
  bootstrapError: Error | null,
  bootstrapSection: BootstrapSection<T> | undefined,
  standalone: { isPending: boolean; isError: boolean; error: unknown; data?: T },
): ResolvedSection<T> {
  if (!enabled) return { isPending: false, isError: false, error: null };
  if (useStandalone) {
    return {
      isPending: standalone.isPending,
      isError: standalone.isError,
      error:
        standalone.error instanceof Error
          ? standalone.error
          : standalone.error
            ? new Error(String(standalone.error))
            : null,
      data: standalone.data,
    };
  }
  if (bootstrapPending) return { isPending: true, isError: false, error: null };
  if (bootstrapError) return { isPending: false, isError: true, error: bootstrapError };
  if (!bootstrapSection) return { isPending: true, isError: false, error: null };
  if (!bootstrapSection.ok) return { isPending: false, isError: true, error: new Error(bootstrapSection.error) };
  return { isPending: false, isError: false, error: null, data: bootstrapSection.data };
}
