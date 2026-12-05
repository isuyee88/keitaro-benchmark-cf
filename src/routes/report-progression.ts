import { Hono } from "hono";
import { PROGRESSION_SCHEMA, progressionProbeId } from "../../shared/progression-contract";
import {
  disabledProgressionSummary,
  PROGRESSION_REPORT_VERSION,
  PROGRESSION_SAMPLING,
  progressionRangeSchema,
  progressionReportRequestSchema,
  type ProgressionReportRequest,
} from "../../shared/progression-report-contract";
import type { ProgressionUnavailableReason } from "../../shared/progression-report-metadata";
import { adminRateLimitKey, requireAdmin } from "../lib/auth";
import { flowVisibleForCampaignExprSql } from "../lib/flow-visibility";
import { progressionDataset } from "../lib/progression-query";
import { readProgressionAggregate } from "../lib/progression-report";
import { readProgressionLandingMetrics } from "../lib/progression-landing-metrics";
import { readCapturedProgressionSummary } from "../lib/progression-capture-report";
import type { Env } from "../types";
import { queryOne } from "../infra/db";

export const reportProgression = new Hono<{ Bindings: Env }>();
export const reportProgressionDiagnostic = new Hono<{ Bindings: Env }>();
reportProgression.use("*", requireAdmin);
reportProgressionDiagnostic.use("*", requireAdmin);
const MEMBERSHIP_READ_TIMEOUT_MS = 1000;

async function boundedMembership<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Progression membership deadline")), MEMBERSHIP_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function exactParameters(params: URLSearchParams, names: string[]): boolean {
  return (
    [...params.keys()].every((key) => names.includes(key)) && names.every((key) => params.getAll(key).length === 1)
  );
}
async function limited(env: Env, key: string): Promise<"allowed" | "rate_limited" | "limiter_unavailable"> {
  try {
    const result = await env.ADMIN_RATE_LIMITER.limit({ key });
    if (typeof result?.success !== "boolean") return "limiter_unavailable";
    return result.success ? "allowed" : "rate_limited";
  } catch {
    return "limiter_unavailable";
  }
}
function workerVersion(env: Env) {
  const v = env.CF_VERSION_METADATA;
  return v ? { id: v.id, tag: v.tag, timestamp: v.timestamp } : null;
}

reportProgression.get("/", async (c) => {
  const now = Date.now(),
    checkedAt = new Date(now).toISOString();
  const params = new URL(c.req.url).searchParams;
  if (!exactParameters(params, ["campaign_id", "flow_id", "since_iso", "until_iso"]))
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const parsed = progressionReportRequestSchema.safeParse({
    campaignId: params.get("campaign_id"),
    flowId: params.get("flow_id"),
    since: params.get("since_iso"),
    until: params.get("until_iso"),
  });
  if (!parsed.success || Date.parse(parsed.data.until) > now) return c.json({ ok: false, code: "invalid_query" }, 400);
  const request: ProgressionReportRequest = parsed.data;
  const unavailable = (reason: ProgressionUnavailableReason) => ({
    ok: false,
    code: reason,
    summary: disabledProgressionSummary(request, checkedAt, reason),
  });
  if (!progressionDataset(c.env.ENVIRONMENT)) return c.json(unavailable("environment_unknown"), 503);
  if (typeof c.env.ANALYTICS_SQL?.query !== "function" || typeof c.env.DB?.prepare !== "function")
    return c.json(unavailable("binding_missing"), 503);
  const limit = await limited(c.env, adminRateLimitKey(c, "report-progression"));
  if (limit !== "allowed") {
    if (limit === "rate_limited") c.header("Retry-After", "60");
    return c.json(unavailable(limit), limit === "rate_limited" ? 429 : 503);
  }
  try {
    const flow = await boundedMembership(
      queryOne<{ id: string; campaign_id: string }>(
        c.env.DB,
        `SELECT CAST(f.id AS TEXT) AS id, CAST(c.id AS TEXT) AS campaign_id FROM flows f
JOIN campaigns c ON c.id = ?
WHERE f.id = ? AND f.archived_at IS NULL AND c.archived_at IS NULL
  AND ${flowVisibleForCampaignExprSql("f", "c.id")} LIMIT 1`,
        [request.campaignId, request.flowId],
      ),
    );
    if (!flow) return c.json({ ok: false, code: "scope_not_found" }, 404);
    if (flow.id !== request.flowId || flow.campaign_id !== request.campaignId)
      return c.json(unavailable("scope_unavailable"), 503);
  } catch {
    return c.json(unavailable("scope_unavailable"), 503);
  }
  const summary = await readCapturedProgressionSummary(c.env, request, checkedAt);
  if (summary.capture.state === "unavailable")
    return c.json({ ok: false, code: summary.metrics.lpViews.reason, summary }, 503);
  return c.json({ ok: true, summary });
});

// #465：落地页维度 LP 指标（LP clicks / LP CTR），按 landingId 跨 flow/campaign 聚合。
// GET /api/report/progression/landings?since_iso=..&until_iso=..[&campaign_id=..]
// 仅读 PROGRESSION AE；reads are bounded (limit literal), no new counter/write.
reportProgression.get("/landings", async (c) => {
  const params = new URL(c.req.url).searchParams;
  const allowed = ["since_iso", "until_iso", "campaign_id"];
  if (
    [...params.keys()].some((key) => !allowed.includes(key)) ||
    allowed.filter((k) => params.get(k) !== null).length === 0
  )
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const rawSince = params.get("since_iso");
  if (!/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(rawSince ?? "") || !Number.isFinite(Date.parse(rawSince ?? "")))
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const rawUntil = params.get("until_iso");
  const untilISO = rawUntil === null ? undefined : /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(rawUntil) ? rawUntil : null;
  if (untilISO === null) return c.json({ ok: false, code: "invalid_query" }, 400);
  if (untilISO !== undefined && Date.parse(untilISO) <= Date.parse(rawSince!))
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const campaignId = params.get("campaign_id");
  if (campaignId !== null && !/^[1-9][0-9]{0,19}$/.test(campaignId))
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const role = progressionDataset(c.env.ENVIRONMENT);
  if (role === null) return c.json({ ok: false, code: "environment_unknown" }, 503);
  if (typeof c.env.ANALYTICS_SQL?.query !== "function") return c.json({ ok: false, code: "binding_missing" }, 503);
  const limit = await limited(c.env, adminRateLimitKey(c, "report-progression-landings"));
  if (limit !== "allowed") {
    if (limit === "rate_limited") c.header("Retry-After", "60");
    return c.json({ ok: false, code: limit }, limit === "rate_limited" ? 429 : 503);
  }
  const result = await readProgressionLandingMetrics(c.env.ANALYTICS_SQL, role, rawSince!, {
    ...(untilISO === undefined ? {} : { untilISO }),
    ...(campaignId === null ? {} : { campaignId }),
  });
  if (result.queryState !== "ready") return c.json({ ok: false, code: result.reason }, 503);
  return c.json({ ok: true, since: rawSince, rows: result.rows });
});

const ACCEPTED_PROBE = "def17dce-eff5-46c9-86d2-1fd9f50da6e9";
const DIAGNOSTIC_SCOPE = { campaignId: "24600000000000000001", flowId: "24600000000000000002" } as const;
// Historical B1 receipt only. This is a bounded read capability, not an event submit API.
const DIAGNOSTIC_START = Date.parse("2026-11-09T20:35:00.000Z");
const DIAGNOSTIC_END = Date.parse("2026-11-09T20:50:00.000Z");
const ACCEPTED_PROBE_TIME = Date.parse("2026-11-09T20:38:47.000Z");

reportProgressionDiagnostic.get("/", async (c) => {
  if (c.env.ENVIRONMENT !== "preview") return c.json({ ok: false, status: 404 }, 404);
  const params = new URL(c.req.url).searchParams;
  if (!exactParameters(params, ["probe_id", "since_iso", "until_iso"]))
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const probeId = params.get("probe_id"),
    now = Date.now();
  const parsedRange = progressionRangeSchema.safeParse({
    since: params.get("since_iso"),
    until: params.get("until_iso"),
  });
  if (!progressionProbeId.safeParse(probeId).success || probeId !== ACCEPTED_PROBE || !parsedRange.success)
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const range = parsedRange.data,
    since = Date.parse(range.since),
    until = Date.parse(range.until);
  if (
    until - since > 15 * 60_000 ||
    since < DIAGNOSTIC_START ||
    until > DIAGNOSTIC_END ||
    until > now ||
    since > ACCEPTED_PROBE_TIME ||
    until <= ACCEPTED_PROBE_TIME
  )
    return c.json({ ok: false, code: "invalid_query" }, 400);
  const limit = await limited(c.env, adminRateLimitKey(c, "report-progression-diagnostic"));
  if (limit !== "allowed") {
    if (limit === "rate_limited") c.header("Retry-After", "60");
    return c.json(
      { ok: false, synthetic: true, captureState: "not_enabled", reason: limit },
      limit === "rate_limited" ? 429 : 503,
    );
  }
  const generation = `probe:${ACCEPTED_PROBE}`;
  const base = {
    synthetic: true,
    captureState: "not_enabled",
    reason: "capture_not_enabled",
    version: PROGRESSION_REPORT_VERSION,
    schema: PROGRESSION_SCHEMA,
    probeId,
    scope: DIAGNOSTIC_SCOPE,
    requestedRange: range,
    datasetRole: "preview",
    generation,
    timeAxis: "analytics-engine-timestamp",
    sampling: PROGRESSION_SAMPLING,
    checkedAt: new Date(now).toISOString(),
    workerVersion: workerVersion(c.env),
  } as const;
  const include = await readProgressionAggregate(
    c.env.ANALYTICS_SQL,
    "preview",
    DIAGNOSTIC_SCOPE,
    range,
    generation,
    "probe_include",
  );
  if (include.queryState !== "ready") return c.json({ ok: false, ...base, include }, 503);
  const exclude = await readProgressionAggregate(
    c.env.ANALYTICS_SQL,
    "preview",
    DIAGNOSTIC_SCOPE,
    range,
    generation,
    "probe_exclude",
  );
  return c.json(
    { ok: exclude.queryState === "ready", ...base, include, exclude },
    exclude.queryState === "ready" ? 200 : 503,
  );
});
