import { ApiError, apiFetch } from "./api";
import { normalizeClickPage, type ClickPage, type RawClickPage } from "./clicks";
import type { DashboardPanelKey } from "./dashboard-state";
import {
  normalizeDimensionReportRows,
  normalizeTimeSeriesReportPage,
  type Bucket,
  type ConversionTimeBasis,
  type RawReportPayload,
  type ReportRow,
  type TimeSeriesReportPage,
} from "./report";
import type { Summary } from "./stats";

export interface CampaignOption {
  id: string;
  name: string;
}

type RawSection<T> = { ok: true; data: T } | { ok: false; error: string };
export type BootstrapSection<T> = { ok: true; data: T } | { ok: false; error: string };

interface RawSummarySection extends Summary {
  ok: true;
}

interface RawCampaignsSection {
  rows: CampaignOption[];
  truncated?: boolean;
}

interface RawDashboardBootstrapPayload {
  ok: true;
  since: string;
  until?: string;
  campaignId?: string;
  bucket: Bucket;
  summary?: RawSection<RawSummarySection>;
  series?: RawSection<RawReportPayload>;
  panels?: Record<string, RawSection<RawReportPayload>>;
  recent?: RawSection<RawClickPage>;
  campaigns?: RawSection<RawCampaignsSection>;
  compareSummary?: RawSection<RawSummarySection>;
  compareSeries?: RawSection<RawReportPayload>;
}

export interface DashboardBootstrapArgs {
  sinceIso: string;
  untilIso?: string;
  campaignId?: string;
  bucket: Bucket;
  dims: readonly DashboardPanelKey[];
  includeSummary: boolean;
  includeSeries?: boolean;
  includeRecent: boolean;
  recentLimit?: number;
  includeCampaigns: boolean;
  compareSinceIso?: string | null;
  timeBasis?: ConversionTimeBasis;
  signal?: AbortSignal;
}

export type DashboardBootstrapResult =
  | { supported: false }
  | {
      supported: true;
      summary?: BootstrapSection<Summary>;
      series?: BootstrapSection<TimeSeriesReportPage>;
      panels: Partial<Record<DashboardPanelKey, BootstrapSection<ReportRow[]>>>;
      recent?: BootstrapSection<ClickPage>;
      campaigns?: BootstrapSection<{ rows: CampaignOption[]; truncated: boolean }>;
      compareSummary?: BootstrapSection<Summary>;
      compareSeries?: BootstrapSection<TimeSeriesReportPage>;
    };

function mapSection<TRaw, TOut>(
  section: RawSection<TRaw> | undefined,
  transform: (data: TRaw) => TOut,
): BootstrapSection<TOut> | undefined {
  if (!section) return undefined;
  return section.ok ? { ok: true, data: transform(section.data) } : { ok: false, error: section.error };
}

function buildBootstrapQueryString(args: DashboardBootstrapArgs): string {
  const qs = new URLSearchParams({
    since_iso: args.sinceIso,
    bucket: args.bucket,
    dims: args.dims.join(","),
    include_summary: args.includeSummary ? "1" : "0",
    include_recent: args.includeRecent ? "1" : "0",
    recent_limit: String(args.recentLimit ?? 10),
    include_campaigns: args.includeCampaigns ? "1" : "0",
  });
  if (args.includeSeries === false) qs.set("include_series", "0");
  if (args.untilIso) qs.set("until_iso", args.untilIso);
  if (args.campaignId) qs.set("campaign_id", args.campaignId);
  if (args.compareSinceIso) qs.set("compare_since_iso", args.compareSinceIso);
  if (args.timeBasis) qs.set("time_basis", args.timeBasis);
  return qs.toString();
}

function normalizeBootstrapPanels(
  dims: readonly DashboardPanelKey[],
  rawPanels: Record<string, RawSection<RawReportPayload>> | undefined,
): Partial<Record<DashboardPanelKey, BootstrapSection<ReportRow[]>>> {
  const panels: Partial<Record<DashboardPanelKey, BootstrapSection<ReportRow[]>>> = {};
  for (const dim of dims) {
    const mapped = mapSection(rawPanels?.[dim], (data) => normalizeDimensionReportRows(data, dim));
    if (mapped) panels[dim] = mapped;
  }
  return panels;
}

/**
 * Fetch consolidated Dashboard bootstrap data in a single Worker request.
 * Returns `{ supported: false }` on 404/501 so legacy mocks/backends fall back seamlessly.
 */
export async function fetchDashboardBootstrap(args: DashboardBootstrapArgs): Promise<DashboardBootstrapResult> {
  let raw: RawDashboardBootstrapPayload;
  try {
    raw = await apiFetch<RawDashboardBootstrapPayload>(`/api/dashboard/bootstrap?${buildBootstrapQueryString(args)}`, {
      signal: args.signal,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 501)) {
      return { supported: false };
    }
    throw error;
  }

  const series =
    args.includeSeries === false
      ? undefined
      : (mapSection(raw.series, (data) => normalizeTimeSeriesReportPage(data, { metrics: true })) ?? {
          ok: false as const,
          error: "Missing series payload",
        });

  return {
    supported: true,
    summary: mapSection(raw.summary, (data) => data),
    ...(series ? { series } : {}),
    panels: normalizeBootstrapPanels(args.dims, raw.panels),
    recent: mapSection(raw.recent, normalizeClickPage),
    campaigns: mapSection(raw.campaigns, (data) => ({
      rows: data.rows ?? [],
      truncated: Boolean(data.truncated),
    })),
    compareSummary: mapSection(raw.compareSummary, (data) => data),
    compareSeries: mapSection(raw.compareSeries, (data) => normalizeTimeSeriesReportPage(data, { metrics: true })),
  };
}
