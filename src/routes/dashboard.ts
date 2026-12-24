// routes/dashboard.ts —— Dashboard 单接口聚合端点：合并 summary + series + panels + recent clicks + campaigns + compare。
import { Hono, type Context } from "hono";

import type { Env } from "../types";
import { queryAll, parseD1Bookmark } from "../infra/db";
import { mayReadAdminObject, requireAdmin } from "../lib/auth";
import { loadClicksPage } from "../lib/clicks-query";
import { edgeCache, observeEdgeCache, serverTimingRecorder } from "../lib/edge-cache";
import { adminReadMode, adminReadSession } from "../lib/hot-path-session";
import { safeQueryError } from "../lib/query-error";
import { BUCKETS, DIMS, type Bucket, type Dim, type MetricConversionType } from "../lib/report";
import type { ConversionTimeBasis } from "../lib/report-metrics";
import { loadDimensionOverReport, loadTimeSeriesOverReport } from "../lib/report-over";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { isValidCampaignIdParam, loadStatsSummary, parseSummaryBound } from "../lib/stats-summary";
import { sinceFromQuery } from "../lib/time";

export const dashboard = new Hono<{ Bindings: Env }>();
dashboard.use("*", requireAdmin);

const MAX_RECENT_LIMIT = 50;
const DEFAULT_RECENT_LIMIT = 10;
const MAX_CAMPAIGNS_OPTIONS = 2000;
/** Per-section safety timeout so one stalled AE/D1 query never blocks the entire bootstrap response (#1872). */
export const DASHBOARD_SECTION_TIMEOUT_MS = 12_000;

type SectionResult<T> = { ok: true; data: T } | { ok: false; error: string };
type CampaignsSectionData = { rows: Array<{ id: string; name: string }>; truncated: boolean };

interface ParsedBootstrapParams {
  since: string;
  until?: string;
  campaignId?: string;
  bucket: Bucket;
  dims: Dim[];
  includeSummary: boolean;
  includeSeries: boolean;
  includeRecent: boolean;
  recentLimit: number;
  includeCampaigns: boolean;
  compareSince?: string;
  timeBasis: ConversionTimeBasis;
}

function parseBoolFlag(raw: string | undefined, defaultValue: boolean): boolean | null {
  if (raw === undefined) return defaultValue;
  if (raw === "1") return true;
  if (raw === "0") return false;
  return null;
}

function parseDimsParam(raw: string | undefined): Dim[] | null {
  if (raw === undefined || raw.trim() === "") return [];
  const unique = [
    ...new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  return unique.every((dim): dim is Dim => DIMS.includes(dim as Dim)) ? unique : null;
}

function parseBoundsAndScope(
  c: Context<{ Bindings: Env }>,
):
  | { ok: true; since: string; until?: string; campaignId?: string; compareSince?: string }
  | { ok: false; error: string } {
  const rawSince = c.req.query("since_iso");
  const since = rawSince === undefined ? sinceFromQuery(undefined) : parseSummaryBound(rawSince);
  if (!since) return { ok: false, error: "bad ?since_iso= (ISO-8601 required)" };

  const rawUntil = c.req.query("until_iso");
  const until = rawUntil === undefined ? undefined : parseSummaryBound(rawUntil);
  if (until === null) return { ok: false, error: "bad ?until_iso= (ISO-8601 required)" };
  if (until && Date.parse(until) <= Date.parse(since))
    return { ok: false, error: "?until_iso= must be after ?since_iso=" };

  const campaignId = c.req.query("campaign_id") || undefined;
  if (campaignId !== undefined && !isValidCampaignIdParam(campaignId)) {
    return { ok: false, error: "bad ?campaign_id= (1..128 characters required)" };
  }

  const rawCompareSince = c.req.query("compare_since_iso");
  const compareSince = rawCompareSince === undefined ? undefined : parseSummaryBound(rawCompareSince);
  if (compareSince === null) return { ok: false, error: "bad ?compare_since_iso= (ISO-8601 required)" };
  if (compareSince && Date.parse(compareSince) >= Date.parse(since)) {
    return { ok: false, error: "?compare_since_iso= must be before ?since_iso=" };
  }
  return { ok: true, since, until, campaignId, compareSince };
}

function parseBootstrapFlags(c: Context<{ Bindings: Env }>):
  | {
      ok: true;
      includeSummary: boolean;
      includeSeries: boolean;
      includeRecent: boolean;
      recentLimit: number;
      includeCampaigns: boolean;
      timeBasis: ConversionTimeBasis;
    }
  | { ok: false; error: string } {
  const includeSummary = parseBoolFlag(c.req.query("include_summary"), true);
  if (includeSummary === null) return { ok: false, error: "bad ?include_summary=, 0|1" };

  const includeSeries = parseBoolFlag(c.req.query("include_series"), true);
  if (includeSeries === null) return { ok: false, error: "bad ?include_series=, 0|1" };

  const includeRecent = parseBoolFlag(c.req.query("include_recent"), true);
  if (includeRecent === null) return { ok: false, error: "bad ?include_recent=, 0|1" };

  const includeCampaigns = parseBoolFlag(c.req.query("include_campaigns"), false);
  if (includeCampaigns === null) return { ok: false, error: "bad ?include_campaigns=, 0|1" };

  const rawRecentLimit = c.req.query("recent_limit");
  const recentLimit = rawRecentLimit === undefined ? DEFAULT_RECENT_LIMIT : Number(rawRecentLimit);
  if (!Number.isInteger(recentLimit) || recentLimit < 1 || recentLimit > MAX_RECENT_LIMIT) {
    return { ok: false, error: `bad ?recent_limit=, 1..${MAX_RECENT_LIMIT}` };
  }

  const rawTimeBasis = c.req.query("time_basis");
  if (rawTimeBasis !== undefined && rawTimeBasis !== "" && rawTimeBasis !== "conversion" && rawTimeBasis !== "click") {
    return { ok: false, error: "bad ?time_basis=, conversion|click" };
  }
  return {
    ok: true,
    includeSummary,
    includeSeries,
    includeRecent,
    recentLimit,
    includeCampaigns,
    timeBasis: rawTimeBasis === "click" ? "click" : "conversion",
  };
}

function parseBootstrapParams(
  c: Context<{ Bindings: Env }>,
): { ok: true; data: ParsedBootstrapParams } | { ok: false; error: string } {
  const bounds = parseBoundsAndScope(c);
  if (!bounds.ok) return bounds;

  const rawBucket = c.req.query("bucket") ?? "hour";
  if (!BUCKETS.includes(rawBucket as Bucket)) return { ok: false, error: `bad ?bucket=, one of ${BUCKETS.join(",")}` };

  const dims = parseDimsParam(c.req.query("dims"));
  if (dims === null) return { ok: false, error: `bad ?dims=, allowed: ${DIMS.join(",")}` };

  const flags = parseBootstrapFlags(c);
  if (!flags.ok) return flags;

  return {
    ok: true,
    data: {
      since: bounds.since,
      until: bounds.until,
      campaignId: bounds.campaignId,
      compareSince: bounds.compareSince,
      bucket: rawBucket as Bucket,
      dims,
      includeSummary: flags.includeSummary,
      includeSeries: flags.includeSeries,
      includeRecent: flags.includeRecent,
      recentLimit: flags.recentLimit,
      includeCampaigns: flags.includeCampaigns,
      timeBasis: flags.timeBasis,
    },
  };
}

async function runSection<T>(c: Context<{ Bindings: Env }>, fn: () => Promise<T>): Promise<SectionResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const data = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("dashboard section timed out")), DASHBOARD_SECTION_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, data };
  } catch {
    return { ok: false, error: safeQueryError(c).error };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface DashboardRuntimeContext {
  conversionTypes: MetricConversionType[] | undefined;
  accountCurrency: string | undefined;
  statsCacheTtlSeconds: number | undefined;
  reportTimezone: string;
}

async function readRuntimeContextOnce(env: Env): Promise<DashboardRuntimeContext> {
  if (!env.DOMAIN_CONFIG_CACHE) {
    return {
      conversionTypes: undefined,
      accountCurrency: undefined,
      statsCacheTtlSeconds: undefined,
      reportTimezone: "Asia/Shanghai",
    };
  }
  try {
    const runtime = await loadRuntimeSettings(env);
    return {
      conversionTypes: runtime.conversionTypes,
      accountCurrency: runtime.main?.currency ?? "USD",
      statsCacheTtlSeconds: runtime.system?.statsCacheTtlSeconds,
      reportTimezone: runtime.main?.reportTimezone ?? "Asia/Shanghai",
    };
  } catch {
    return {
      conversionTypes: undefined,
      accountCurrency: undefined,
      statsCacheTtlSeconds: undefined,
      reportTimezone: "Asia/Shanghai",
    };
  }
}

async function loadCampaignOptionsSection(c: Context<{ Bindings: Env }>): Promise<SectionResult<CampaignsSectionData>> {
  if (!mayReadAdminObject(c, "campaigns")) return { ok: false, error: "forbidden" };
  return runSection(c, async () => {
    if (!c.env.DB) throw new Error("D1 unavailable");
    const bookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
    const db = adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), bookmark);
    const rows = await queryAll<{ id: string | number; name: string | null }>(
      db,
      `SELECT id, name FROM campaigns WHERE archived_at IS NULL ORDER BY id ASC LIMIT ${MAX_CAMPAIGNS_OPTIONS + 1}`,
    );
    const truncated = rows.length > MAX_CAMPAIGNS_OPTIONS;
    return {
      rows: (truncated ? rows.slice(0, MAX_CAMPAIGNS_OPTIONS) : rows).map((r) => ({
        id: String(r.id),
        name: String(r.name ?? r.id),
      })),
      truncated,
    };
  });
}

dashboard.get("/bootstrap", async (c) => {
  const parsed = parseBootstrapParams(c);
  if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 400);

  const {
    since,
    until,
    campaignId,
    bucket,
    dims,
    includeSummary,
    includeSeries,
    includeRecent,
    recentLimit,
    includeCampaigns,
    timeBasis,
  } = parsed.data;
  const kv = observeEdgeCache(edgeCache(), serverTimingRecorder(c));
  // #1872: Kick off runtime-independent queries (recent clicks + campaign options) before awaiting KV runtime settings.
  const recentPromise = includeRecent
    ? runSection(c, () => loadClicksPage(c.env, { since, until, campaignId, limit: recentLimit }))
    : undefined;
  const campaignsPromise = includeCampaigns ? loadCampaignOptionsSection(c) : undefined;
  const runtimeContext = await readRuntimeContextOnce(c.env);
  const { conversionTypes, accountCurrency, statsCacheTtlSeconds, reportTimezone } = runtimeContext;
  const seriesFilters = campaignId ? { campaignId } : {};

  const [summary, series, panelEntries, recent, campaigns, compare] = await Promise.all([
    includeSummary
      ? runSection(c, () =>
          loadStatsSummary(
            c.env,
            { since, until, campaignId },
            { kv, conversionTypes, accountCurrency, statsCacheTtlSeconds },
          ),
        )
      : undefined,
    includeSeries
      ? runSection(c, () =>
          loadTimeSeriesOverReport(
            c.env,
            { bucket, since, until, metrics: true, timeBasis, filters: seriesFilters, reportTimezone },
            { kv, conversionTypes },
          ),
        )
      : undefined,
    Promise.all(
      dims.map(
        async (dim) =>
          [
            dim,
            await runSection(c, () =>
              loadDimensionOverReport(
                c.env,
                { dim, since, until, campaignId, metrics: true, timeBasis },
                { kv, conversionTypes },
              ),
            ),
          ] as const,
      ),
    ),
    recentPromise,
    campaignsPromise,
    loadCompareSections(c, parsed.data, kv, runtimeContext),
  ]);

  return c.json({
    ok: true,
    since,
    timezone: reportTimezone,
    ...(until ? { until } : {}),
    ...(campaignId ? { campaignId } : {}),
    bucket,
    ...(summary ? { summary } : {}),
    ...(series ? { series } : {}),
    panels: Object.fromEntries(panelEntries),
    ...(recent ? { recent } : {}),
    ...(campaigns ? { campaigns } : {}),
    ...(compare.compareSummary ? { compareSummary: compare.compareSummary } : {}),
    ...(compare.compareSeries ? { compareSeries: compare.compareSeries } : {}),
  });
});

async function loadCompareSections(
  c: Context<{ Bindings: Env }>,
  params: ParsedBootstrapParams,
  kv: ReturnType<typeof observeEdgeCache>,
  runtimeContext: DashboardRuntimeContext,
) {
  const { compareSince, since, campaignId, bucket, timeBasis, includeSummary, includeSeries } = params;
  if (!compareSince) return { compareSummary: undefined, compareSeries: undefined };
  const { conversionTypes, accountCurrency, statsCacheTtlSeconds } = runtimeContext;
  const filters = campaignId ? { campaignId } : {};
  const [compareSummary, compareSeries] = await Promise.all([
    includeSummary
      ? runSection(c, () =>
          loadStatsSummary(
            c.env,
            { since: compareSince, until: since, campaignId },
            { kv, conversionTypes, accountCurrency, statsCacheTtlSeconds },
          ),
        )
      : undefined,
    includeSeries
      ? runSection(c, () =>
          loadTimeSeriesOverReport(
            c.env,
            {
              bucket,
              since: compareSince,
              until: since,
              metrics: true,
              timeBasis,
              filters,
              reportTimezone: runtimeContext.reportTimezone,
            },
            { kv, conversionTypes },
          ),
        )
      : undefined,
  ]);
  return { compareSummary, compareSeries };
}
