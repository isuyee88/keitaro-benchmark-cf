import { displayReportMetric, hasConversionMetrics } from "../../../shared/report-capabilities";
import type { DateRangeValue } from "../components/DateRange";
import { customRangeFromQueryValues, customRangeToQueryValues } from "./calendar";
import { presetRange, type ReportRow } from "./report";

export const DASHBOARD_COMPARE_FACTORS = [1, 2, 3, 7, 14, 30] as const;

export interface DashboardQueryState {
  dateValue: DateRangeValue;
  campaignId: string;
  compare: "off" | "prev" | "custom";
  compareFactor: number;
}

/** The URL is the source of truth for shared, refreshed and history-restored scopes. */
export function parseDashboardQuery(params: URLSearchParams): DashboardQueryState {
  const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
  const compare = params.get("compare");
  const factor = Number(params.get("compareFactor") ?? "1");
  return {
    dateValue: custom
      ? { kind: "custom", range: custom }
      : { kind: "preset", key: presetRange(params.get("range")) ?? "24h" },
    campaignId: params.get("campaign") ?? "",
    compare: compare === "prev" || compare === "custom" ? compare : "off",
    compareFactor: DASHBOARD_COMPARE_FACTORS.some((allowed) => allowed === factor) ? factor : 1,
  };
}

/** Replace only Dashboard-owned parameters; bookmarks may contain unrelated repeated keys. */
export function dashboardQueryParams(existing: URLSearchParams, state: DashboardQueryState): URLSearchParams {
  const next = new URLSearchParams(existing);
  for (const key of ["range", "since", "until", "campaign", "compare", "compareFactor"]) next.delete(key);
  if (state.dateValue.kind === "custom") {
    const bounds = customRangeToQueryValues(state.dateValue.range);
    next.set("since", bounds.since);
    next.set("until", bounds.until);
  } else if (state.dateValue.key !== "24h") {
    next.set("range", state.dateValue.key);
  }
  if (state.campaignId) next.set("campaign", state.campaignId);
  if (state.compare !== "off") next.set("compare", state.compare);
  if (state.compareFactor !== 1) next.set("compareFactor", String(state.compareFactor));
  return next;
}

export const DASHBOARD_PREFS_KEY = "dashboard-prefs";
export const DASHBOARD_METRIC_KEYS = ["clicks", "uniques", "conversions", "cost", "revenue", "profit", "roi"] as const;
export const DASHBOARD_PANEL_OPTIONS = [
  { key: "campaignId", label: "Campaign" },
  { key: "landingId", label: "Landing page" },
  { key: "offerId", label: "Offer" },
  { key: "sourceId", label: "Source" },
  { key: "country", label: "Country" },
  { key: "device", label: "Device" },
  { key: "os", label: "OS" },
  { key: "browser", label: "Browser" },
] as const;
export const DASHBOARD_PANEL_COLUMN_OPTIONS = [
  { key: "clicks", label: "Clicks" },
  { key: "uniques", label: "UC (campaign)" },
  { key: "conversions", label: "Conv." },
] as const;
export const DASHBOARD_RECENT_COLUMN_OPTIONS = [
  { key: "id", label: "Click UUID" },
  { key: "ts", label: "Date and time" },
  { key: "campaign", label: "Campaign" },
  { key: "os", label: "OS Logo" },
  { key: "browser", label: "Browser" },
  { key: "ip", label: "IP" },
  { key: "dest", label: "Destination" },
] as const;

export type DashboardPanelKey = (typeof DASHBOARD_PANEL_OPTIONS)[number]["key"];
export type DashboardPanelColumnKey = (typeof DASHBOARD_PANEL_COLUMN_OPTIONS)[number]["key"];
export type DashboardRecentColumnKey = (typeof DASHBOARD_RECENT_COLUMN_OPTIONS)[number]["key"];

export interface DashboardPreferences {
  metrics: Array<(typeof DASHBOARD_METRIC_KEYS)[number]>;
  panels: DashboardPanelKey[];
  panelColumns: DashboardPanelColumnKey[];
  recentColumns: DashboardRecentColumnKey[];
}

type ReadonlyPreferences = {
  readonly [Key in keyof DashboardPreferences]: Readonly<DashboardPreferences[Key]>;
};

/** Fresh arrays keep modal drafts and restored defaults separate from applied choices. */
export function defaultDashboardPreferences(): DashboardPreferences {
  return {
    metrics: [...DASHBOARD_METRIC_KEYS],
    panels: ["campaignId", "landingId", "offerId", "sourceId"],
    panelColumns: DASHBOARD_PANEL_COLUMN_OPTIONS.map((column) => column.key),
    recentColumns: DASHBOARD_RECENT_COLUMN_OPTIONS.map((column) => column.key),
  };
}

function knownSelection<T extends string>(value: unknown, options: readonly T[], fallback: readonly T[]): T[] {
  return Array.isArray(value) ? options.filter((key) => value.includes(key)) : [...fallback];
}

function normalizePreferences(value: unknown): DashboardPreferences {
  const defaults = defaultDashboardPreferences();
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  const input = value as Record<string, unknown>;
  return {
    metrics: knownSelection(input.metrics, DASHBOARD_METRIC_KEYS, defaults.metrics),
    panels: knownSelection(
      input.panels,
      DASHBOARD_PANEL_OPTIONS.map((panel) => panel.key),
      defaults.panels,
    ),
    panelColumns: knownSelection(
      input.panelColumns,
      DASHBOARD_PANEL_COLUMN_OPTIONS.map((column) => column.key),
      defaults.panelColumns,
    ),
    recentColumns: knownSelection(
      input.recentColumns,
      DASHBOARD_RECENT_COLUMN_OPTIONS.map((column) => column.key),
      defaults.recentColumns,
    ),
  };
}

/** Invalid storage is never allowed to introduce unsupported report dimensions or columns. */
export function parseDashboardPreferences(stored: string | null): DashboardPreferences {
  if (!stored) return defaultDashboardPreferences();
  try {
    return normalizePreferences(JSON.parse(stored));
  } catch {
    return defaultDashboardPreferences();
  }
}

export function serializeDashboardPreferences(preferences: ReadonlyPreferences): string {
  return JSON.stringify(normalizePreferences(preferences));
}

export const DASHBOARD_SCOPE_BUCKET_MS = 60_000;

/**
 * Aligns a timestamp to a 60-second bucket for preset Dashboard ranges so route switches
 * and quick reloads within the same window hit React Query / session SWR caches.
 */
export function alignDashboardScopeNow(now = Date.now(), bucketMs = DASHBOARD_SCOPE_BUCKET_MS): number {
  return Math.floor(now / bucketMs) * bucketMs;
}

/** Phase 4 SSOT: Dashboard bootstrap queryKey shared by Dashboard.tsx and prefetch.ts. */
export function dashboardBootstrapQueryKey(params: {
  since: string;
  until?: string;
  campaignId: string;
  bucket: "hour" | "day" | "month";
  panelDimsKey: string;
  needSummary: boolean;
  needRecent: boolean;
  compareSinceIso: string | null;
  identity?: string;
}): readonly unknown[] {
  const key = [
    "dash",
    "bootstrap",
    params.since,
    params.until,
    params.campaignId,
    params.bucket,
    params.panelDimsKey,
    params.needSummary,
    params.needRecent,
    params.compareSinceIso,
  ];
  return params.identity ? [...key, params.identity] : key;
}

/** Missing conversion attribution must not become a known zero after row normalization. */
export function dashboardPanelMetricValue(
  dimension: DashboardPanelKey,
  metric: DashboardPanelColumnKey,
  row: Pick<ReportRow, DashboardPanelColumnKey>,
): number | string {
  return displayReportMetric(metric, hasConversionMetrics([dimension]), () => row[metric]);
}
