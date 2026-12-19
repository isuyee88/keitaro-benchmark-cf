/**
 * cf-rum-sync.ts —— Cloudflare Web Analytics (RUM) GraphQL 小时同步与归因回填。
 *
 * 每小时由 src/cron.ts 调度，回看最近 N 个完整小时：
 *   1. 拉取 Cloudflare GraphQL `rumWebVitalsEventsAdaptiveGroups`；
 *   2. 将微秒级分位数（TTFB/LCP/INP/FCP）换算为整数毫秒，负值/非有限值统一归一为 null（绝不伪造 0）；
 *   3. 委托 `cf-rum-attribution.ts` 回填 `campaign_id` 与 `landing_id`；
 *   4. 按主键 `(hour_utc, source_kind, request_host, request_path, country, device, browser)` 幂等 UPSERT。
 */
import type { Env } from "../types";
import { executeBatch, prepareStmt } from "../infra/db";
import {
  loadAttributionContext,
  normalizeHost,
  resolveAttribution,
  type AttributionContext,
} from "./cf-rum-attribution";

const CF_GRAPHQL_ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";
const CF_RUM_TIMEOUT_MS = 12_000;
const CF_RUM_GRAPHQL_LIMIT = 10_000;
const MAX_SPLIT_QUERIES = 15;
const MIN_SPLIT_WINDOW_MS = 60_000;
const UPSERT_BATCH_SIZE = 100;

export interface CfRumSyncResult {
  attempted: boolean;
  skippedReason?: string;
  fetchedRows: number;
  upsertedRows: number;
}

interface CfRumGroup {
  count?: number | null;
  dimensions?: {
    datetimeHour?: string | null;
    requestHost?: string | null;
    requestPath?: string | null;
    countryName?: string | null;
    deviceType?: string | null;
    userAgentBrowser?: string | null;
  } | null;
  quantiles?: {
    timeToFirstByteP50?: number | null;
    timeToFirstByteP75?: number | null;
    largestContentfulPaintP75?: number | null;
    cumulativeLayoutShiftP75?: number | null;
    interactionToNextPaintP75?: number | null;
    firstContentfulPaintP75?: number | null;
  } | null;
}

type MetricTuple = [number | null, number | null, number | null, number | null, number | null, number | null];

interface NormalizedRumRow {
  hourUtc: string;
  requestHost: string;
  requestPath: string;
  campaignId: string;
  landingId: string;
  country: string;
  device: string;
  browser: string;
  samples: number;
  metrics: MetricTuple;
}

/** Convert Cloudflare GraphQL microsecond quantile to rounded milliseconds; negative/non-finite -> null. */
export function normalizeRumMetricMs(us: number | null | undefined): number | null {
  if (typeof us !== "number" || !Number.isFinite(us) || us < 0) return null;
  return Math.round(us / 1000);
}

/** Preserve finite non-negative CLS decimal; negative/non-finite -> null. */
export function normalizeRumCls(val: number | null | undefined): number | null {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return null;
  return val;
}

function normalizeHourIso(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return null;
  return new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString();
}

function normalizeCountry(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return /^[A-Z]{2}$/.test(v) ? v : "";
}

const DEVICE_ALIASES: Record<string, string> = {
  desktop: "desktop",
  pc: "desktop",
  computer: "desktop",
  mobile: "mobile",
  phone: "mobile",
  smartphone: "mobile",
  tablet: "tablet",
  ipad: "tablet",
  bot: "bot",
  robot: "bot",
  crawler: "bot",
};

function normalizeDevice(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!v) return "";
  return DEVICE_ALIASES[v] ?? "other";
}

function normalizeBrowser(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!v) return "";
  if (v.includes("edge") || v.includes("edg/")) return "edge";
  if (v.includes("opera") || v.includes("opr")) return "opera";
  if (v.includes("firefox") || v.includes("fxios")) return "firefox";
  if (v.includes("chrome") || v.includes("chromium") || v.includes("crios")) return "chrome";
  if (v.includes("safari")) return "safari";
  return "other";
}

function buildGraphQlQuery(hasSiteTags: boolean): string {
  const vars = hasSiteTags
    ? "$accountTag: String!, $start: Time!, $end: Time!, $siteTags: [String!], $limit: Int!"
    : "$accountTag: String!, $start: Time!, $end: Time!, $limit: Int!";
  const filter = hasSiteTags
    ? "{ datetime_geq: $start, datetime_lt: $end, siteTag_in: $siteTags }"
    : "{ datetime_geq: $start, datetime_lt: $end }";
  return `query RumWebVitalsSync(${vars}) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      rumWebVitalsEventsAdaptiveGroups(filter: ${filter}, limit: $limit) {
        count
        dimensions { datetimeHour requestHost requestPath countryName deviceType userAgentBrowser }
        quantiles {
          timeToFirstByteP50 timeToFirstByteP75 largestContentfulPaintP75
          cumulativeLayoutShiftP75 interactionToNextPaintP75 firstContentfulPaintP75
        }
      }
    }
  }
}`;
}

async function fetchRumWindow(
  fetchFn: typeof fetch,
  token: string,
  accountId: string,
  startIso: string,
  endIso: string,
  siteTags: readonly string[],
): Promise<CfRumGroup[]> {
  const variables: Record<string, unknown> = {
    accountTag: accountId,
    start: startIso,
    end: endIso,
    limit: CF_RUM_GRAPHQL_LIMIT,
    ...(siteTags.length > 0 ? { siteTags: [...siteTags] } : {}),
  };
  const response = await fetchFn(CF_GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: buildGraphQlQuery(siteTags.length > 0), variables }),
    signal: AbortSignal.timeout(CF_RUM_TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Cloudflare GraphQL HTTP ${response.status}: ${text.slice(0, 200)}`);
  }
  const payload = (await response.json()) as {
    data?: { viewer?: { accounts?: Array<{ rumWebVitalsEventsAdaptiveGroups?: CfRumGroup[] }> } };
    errors?: Array<{ message?: string }>;
  };
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const msgs = payload.errors.map((e) => e.message || "unknown").join("; ");
    throw new Error(`Cloudflare GraphQL error: ${msgs.slice(0, 300)}`);
  }
  const groups = payload.data?.viewer?.accounts?.[0]?.rumWebVitalsEventsAdaptiveGroups;
  return Array.isArray(groups) ? groups : [];
}

function buildContiguousWindows(hours: readonly string[]) {
  const windows: Array<{ startMs: number; endMs: number; hours: string[] }> = [];
  for (const h of [...new Set(hours)].sort()) {
    const startMs = Date.parse(h);
    const last = windows[windows.length - 1];
    if (last && last.endMs === startMs) {
      last.endMs += 3_600_000;
      last.hours.push(h);
    } else {
      windows.push({ startMs, endMs: startMs + 3_600_000, hours: [h] });
    }
  }
  return windows;
}

async function collectRumGroups(
  fetchFn: typeof fetch,
  token: string,
  accountId: string,
  normalizedHours: string[],
  siteTags: string[],
): Promise<Array<{ group: CfRumGroup; fallbackHour: string | null }>> {
  const out: Array<{ group: CfRumGroup; fallbackHour: string | null }> = [];
  for (const win of buildContiguousWindows(normalizedHours)) {
    let queries = 0;
    const visit = async (startMs: number, endMs: number): Promise<void> => {
      queries++;
      const groups = await fetchRumWindow(
        fetchFn,
        token,
        accountId,
        new Date(startMs).toISOString(),
        new Date(endMs).toISOString(),
        siteTags,
      );
      if (
        groups.length >= CF_RUM_GRAPHQL_LIMIT &&
        queries < MAX_SPLIT_QUERIES &&
        endMs - startMs > MIN_SPLIT_WINDOW_MS
      ) {
        const mid = startMs + Math.floor((endMs - startMs) / 2);
        await visit(startMs, mid);
        await visit(mid, endMs);
        return;
      }
      if (groups.length >= CF_RUM_GRAPHQL_LIMIT) {
        console.warn(
          JSON.stringify({
            event: "cf-rum-sync-truncated",
            start: new Date(startMs).toISOString(),
            rows: groups.length,
          }),
        );
      }
      const fallbackHour = win.hours.length === 1 ? win.hours[0] : null;
      for (const group of groups) out.push({ group, fallbackHour });
    };
    await visit(win.startMs, win.endMs);
  }
  return out;
}

interface MetricAccumulator {
  base: Omit<NormalizedRumRow, "samples" | "metrics">;
  samples: number;
  count: number;
  sums: number[];
  weights: number[];
  singleMetrics?: MetricTuple;
}

function extractMetrics(q: NonNullable<CfRumGroup["quantiles"]> | Record<string, never>): MetricTuple {
  return [
    normalizeRumMetricMs(q.timeToFirstByteP50),
    normalizeRumMetricMs(q.timeToFirstByteP75),
    normalizeRumMetricMs(q.largestContentfulPaintP75),
    normalizeRumCls(q.cumulativeLayoutShiftP75),
    normalizeRumMetricMs(q.interactionToNextPaintP75),
    normalizeRumMetricMs(q.firstContentfulPaintP75),
  ];
}

function accumulateGroup(
  merged: Map<string, MetricAccumulator>,
  item: { group: CfRumGroup; fallbackHour: string | null },
  hourSet: Set<string>,
  ctx: AttributionContext,
): void {
  const dim = item.group.dimensions ?? {};
  const hourUtc = normalizeHourIso(dim.datetimeHour) ?? item.fallbackHour;
  if (!hourUtc || !hourSet.has(hourUtc)) return;

  const requestHost = normalizeHost(dim.requestHost);
  const requestPath = typeof dim.requestPath === "string" ? dim.requestPath.trim() : "";
  const country = normalizeCountry(dim.countryName);
  const device = normalizeDevice(dim.deviceType);
  const browser = normalizeBrowser(dim.userAgentBrowser);
  const rawCount = item.group.count;
  const samples = typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0 ? Math.round(rawCount) : 0;
  const metrics = extractMetrics(item.group.quantiles ?? {});
  const pk = JSON.stringify([hourUtc, requestHost, requestPath, country, device, browser]);

  let acc = merged.get(pk);
  if (!acc) {
    const { campaignId, landingId } = resolveAttribution(requestHost, requestPath, ctx);
    acc = {
      base: { hourUtc, requestHost, requestPath, campaignId, landingId, country, device, browser },
      samples: 0,
      count: 0,
      sums: [0, 0, 0, 0, 0, 0],
      weights: [0, 0, 0, 0, 0, 0],
      singleMetrics: metrics,
    };
    merged.set(pk, acc);
  }
  acc.count += 1;
  acc.samples += samples;
  if (acc.count > 1) acc.singleMetrics = undefined;
  const w = samples > 0 ? samples : 1;
  for (let i = 0; i < 6; i++) {
    const val = metrics[i];
    if (val !== null) {
      acc.sums[i] += val * w;
      acc.weights[i] += w;
    }
  }
}

function finalizeAccumulator(acc: MetricAccumulator): NormalizedRumRow {
  const metrics =
    acc.count === 1 && acc.singleMetrics
      ? acc.singleMetrics
      : (acc.sums.map((s, i) => {
          const w = acc.weights[i];
          if (w <= 0) return null;
          return i === 3 ? Math.round((s / w) * 1_000_000) / 1_000_000 : Math.round(s / w);
        }) as MetricTuple);
  return { ...acc.base, samples: acc.samples, metrics };
}

const UPSERT_SQL = `INSERT INTO rum_vitals_hourly (
  hour_utc, source_kind, request_host, request_path, campaign_id, landing_id,
  country, device, browser, samples,
  ttfb_p50_ms, ttfb_p75_ms, lcp_p75_ms, cls_p75, inp_p75_ms, fcp_p75_ms,
  updated_at
) VALUES (?, 'cf_rum', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(hour_utc, source_kind, request_host, request_path, country, device, browser)
DO UPDATE SET
  campaign_id = CASE WHEN excluded.campaign_id != '' THEN excluded.campaign_id ELSE rum_vitals_hourly.campaign_id END,
  landing_id = CASE WHEN excluded.landing_id != '' THEN excluded.landing_id ELSE rum_vitals_hourly.landing_id END,
  samples = excluded.samples,
  ttfb_p50_ms = excluded.ttfb_p50_ms,
  ttfb_p75_ms = excluded.ttfb_p75_ms,
  lcp_p75_ms = excluded.lcp_p75_ms,
  cls_p75 = excluded.cls_p75,
  inp_p75_ms = excluded.inp_p75_ms,
  fcp_p75_ms = excluded.fcp_p75_ms,
  updated_at = excluded.updated_at`;

function resolveSyncConfig(env: Env) {
  const secrets = env as unknown as Record<string, string | undefined>;
  if (
    String(secrets.CF_RUM_SYNC_ENABLED ?? "")
      .trim()
      .toLowerCase() === "off"
  ) {
    return { skip: "disabled" as const };
  }
  const token = (secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN || "").trim();
  const accountId = (secrets.CF_ACCOUNT_ID || secrets.CLOUDFLARE_ACCOUNT_ID || "").trim();
  if (!token || !accountId) return { skip: "missing_credentials" as const };
  if (!env.DB || typeof (env.DB as { prepare?: unknown }).prepare !== "function") {
    return { skip: "missing_db" as const };
  }
  const siteTags = (secrets.CF_RUM_SITE_TAGS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return { token, accountId, siteTags };
}

/** Sync Cloudflare Web Analytics (RUM) Core Web Vitals for complete UTC hours into D1 `rum_vitals_hourly`. */
export async function syncCfRumVitals(
  env: Env,
  hours: string[],
  opts?: { fetchFn?: typeof fetch },
): Promise<CfRumSyncResult> {
  const cfg = resolveSyncConfig(env);
  if ("skip" in cfg) return { attempted: false, skippedReason: cfg.skip, fetchedRows: 0, upsertedRows: 0 };

  const normalizedHours = hours.map((h) => normalizeHourIso(h)).filter((h): h is string => h !== null);
  if (normalizedHours.length === 0) return { attempted: true, fetchedRows: 0, upsertedRows: 0 };

  const rawGroups = await collectRumGroups(
    opts?.fetchFn ?? fetch,
    cfg.token,
    cfg.accountId,
    normalizedHours,
    cfg.siteTags,
  );
  if (rawGroups.length === 0) return { attempted: true, fetchedRows: 0, upsertedRows: 0 };

  const ctx = await loadAttributionContext(env.DB);
  const hourSet = new Set(normalizedHours);
  const merged = new Map<string, MetricAccumulator>();
  for (const item of rawGroups) accumulateGroup(merged, item, hourSet, ctx);

  const rows = [...merged.values()].map(finalizeAccumulator);
  let upsertedRows = 0;
  for (let i = 0; i < rows.length; i += UPSERT_BATCH_SIZE) {
    const chunk = rows.slice(i, i + UPSERT_BATCH_SIZE);
    await executeBatch(
      env.DB,
      chunk.map((r) =>
        prepareStmt(env.DB, UPSERT_SQL, [
          r.hourUtc,
          r.requestHost,
          r.requestPath,
          r.campaignId,
          r.landingId,
          r.country,
          r.device,
          r.browser,
          r.samples,
          ...r.metrics,
        ]),
      ),
    );
    upsertedRows += chunk.length;
  }
  return { attempted: true, fetchedRows: rawGroups.length, upsertedRows };
}
