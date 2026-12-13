import { Hono } from "hono";
import type { Context } from "hono";

import { PROGRESSION_SCHEMA } from "../../shared/progression-constants";
import { adminRateLimitKey, requireAdmin } from "../lib/auth";
import {
  acquireRollup,
  failRollup,
  publishRollup,
  readRollup,
  recordRollupSource,
  writeRollupGroups,
} from "../lib/progression-rollup-store";
import { readRollupSource } from "../lib/progression-rollup-query";
import type { RollupFailure, RollupGroup, RollupIdentity } from "../lib/progression-rollup-contract";
import type { Env } from "../types";

const DIAGNOSTIC_NAMESPACE = "synthetic:progression-rollup-diagnostic";
const DIAGNOSTIC_CAMPAIGN = "24600000000000000001";
const DIAGNOSTIC_FLOW = "24600000000000000002";
const DIAGNOSTIC_GENERATION = "probe:def17dce-eff5-46c9-86d2-1fd9f50da6e9";
const DIAGNOSTIC_HOUR = "2026-11-09T20:00:00.000Z";
const MAX_BODY_BYTES = 64;

const identity: RollupIdentity = Object.freeze({
  namespace: DIAGNOSTIC_NAMESPACE,
  resourceRole: "preview",
  eventSchema: PROGRESSION_SCHEMA,
  timeAxis: "analytics-engine-timestamp",
  campaignId: DIAGNOSTIC_CAMPAIGN,
  captureGeneration: DIAGNOSTIC_GENERATION,
  hourStartUtc: DIAGNOSTIC_HOUR,
});

export const progressionRollupDiagnostic = new Hono<{ Bindings: Env }>();
progressionRollupDiagnostic.use("*", requireAdmin);
type DiagnosticContext = Context<{ Bindings: Env }>;

function noStore(c: { header(name: string, value: string): void }): void {
  c.header("Cache-Control", "no-store");
}

function workerVersion(env: Env): string | null {
  return env.CF_VERSION_METADATA?.id ?? null;
}

function invalidRequest(c: DiagnosticContext) {
  noStore(c);
  return c.json({ ok: false, code: "invalid_request" }, 400);
}

function failureStatus(code: RollupFailure): 409 | 503 {
  return code === "quota_exhausted" || code === "lease_busy" ? 409 : 503;
}

function failureResponse(c: DiagnosticContext, code: RollupFailure) {
  noStore(c);
  return c.json({ ok: false, synthetic: true, captureState: "not_enabled", code, reason: code }, failureStatus(code));
}

async function limiter(env: Env, key: string): Promise<"allowed" | "rate_limited" | "limiter_unavailable"> {
  try {
    const result = await env.ADMIN_RATE_LIMITER.limit({ key });
    if (typeof result?.success !== "boolean") return "limiter_unavailable";
    return result.success ? "allowed" : "rate_limited";
  } catch {
    return "limiter_unavailable";
  }
}

async function parseAttempt(c: DiagnosticContext): Promise<1 | 2 | null> {
  const contentType = (c.req.header("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return null;
  const contentLength = c.req.header("content-length");
  if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_BODY_BYTES))
    return null;
  const stream = c.req.raw.body;
  if (!stream) return null;
  const reader = stream.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_BODY_BYTES - length) {
        // Reject immediately; client-controlled cancellation must not delay the response.
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  try {
    // Preserve the BOM so strict JSON whitespace validation also rejects it.
    const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length));
    const match = /^[ \t\r\n]*\{[ \t\r\n]*"attempt"[ \t\r\n]*:[ \t\r\n]*([12])[ \t\r\n]*\}[ \t\r\n]*$/.exec(body);
    return match ? (Number(match[1]) as 1 | 2) : null;
  } catch {
    return null;
  }
}

function aggregate(groups: RollupGroup[]) {
  return groups.reduce(
    (totals, group) => ({
      events: totals.events + group.events,
      lpViews: totals.lpViews + group.lpViews,
      lpClicks: totals.lpClicks + group.lpClicks,
      offerVisits: totals.offerVisits + group.offerVisits,
    }),
    { events: 0, lpViews: 0, lpClicks: 0, offerVisits: 0 },
  );
}

progressionRollupDiagnostic.get("/", async (c) => {
  noStore(c);
  if (c.env.ENVIRONMENT !== "preview") return c.json({ ok: false, status: 404 }, 404);
  if (new URL(c.req.url).search !== "") return c.json({ ok: false, code: "invalid_request" }, 400);
  const limited = await limiter(c.env, adminRateLimitKey(c, "progression-rollup-diagnostic"));
  if (limited !== "allowed") {
    if (limited === "rate_limited") c.header("Retry-After", "60");
    return c.json(
      { ok: false, synthetic: true, captureState: "not_enabled", code: limited },
      limited === "rate_limited" ? 429 : 503,
    );
  }
  const result = await readRollup(c.env.DB, identity, DIAGNOSTIC_FLOW);
  if (result.state === "unavailable") {
    return c.json(
      {
        ok: false,
        synthetic: true,
        captureState: "not_enabled",
        ...result,
        code: result.reason ?? "invalid_snapshot",
      },
      503,
    );
  }
  return c.json(
    {
      ok: true,
      synthetic: true,
      captureState: "not_enabled",
      ...result,
    },
    200,
  );
});

async function runDiagnosticPublishPipeline(
  db: D1Database,
  analyticsSql: Env["ANALYTICS_SQL"],
  lease: Parameters<typeof failRollup>[1],
  deadlineAt: number,
) {
  const sourceResult = await readRollupSource(analyticsSql, identity);
  if (!sourceResult.ok) {
    await failRollup(db, lease, sourceResult.code);
    return { ok: false as const, code: sourceResult.code };
  }
  const source = sourceResult.source;
  const sourceRecorded = await recordRollupSource(db, lease, source);
  if (!sourceRecorded.ok) {
    await failRollup(db, lease, sourceRecorded.code);
    return { ok: false as const, code: sourceRecorded.code };
  }
  const groupsWritten = await writeRollupGroups(db, lease, source.groups, deadlineAt);
  if (!groupsWritten.ok) {
    await failRollup(db, lease, groupsWritten.code);
    return { ok: false as const, code: groupsWritten.code };
  }
  const published = await publishRollup(db, lease, deadlineAt);
  if (!published.ok) {
    // A transport error after the CAS may have committed. Keep publication_unknown
    // unknown; marking the lease failed here could overwrite a real published state.
    if (published.code !== "publication_unknown") await failRollup(db, lease, published.code);
    return { ok: false as const, code: published.code };
  }
  return { ok: true as const, source };
}

progressionRollupDiagnostic.post("/", async (c) => {
  noStore(c);
  if (c.env.ENVIRONMENT !== "preview") return c.json({ ok: false, status: 404 }, 404);
  if (new URL(c.req.url).search !== "") return c.json({ ok: false, code: "invalid_request" }, 400);
  const attempt = await parseAttempt(c);
  if (attempt === null) return invalidRequest(c);
  const limited = await limiter(c.env, adminRateLimitKey(c, "progression-rollup-diagnostic"));
  if (limited !== "allowed") {
    if (limited === "rate_limited") c.header("Retry-After", "60");
    return c.json(
      { ok: false, synthetic: true, captureState: "not_enabled", code: limited },
      limited === "rate_limited" ? 429 : 503,
    );
  }
  const acquired = await acquireRollup(c.env.DB, identity, attempt, workerVersion(c.env));
  if (!acquired.ok) return failureResponse(c, acquired.code);
  const lease = acquired.lease;
  const pipeline = await runDiagnosticPublishPipeline(c.env.DB, c.env.ANALYTICS_SQL, lease, Date.now() + 20_000);
  if (!pipeline.ok) return failureResponse(c, pipeline.code);
  const source = pipeline.source;
  const read = await readRollup(c.env.DB, identity, DIAGNOSTIC_FLOW);
  if (
    read.state !== "published" ||
    read.published?.snapshotId !== lease.snapshotId ||
    read.published.fence !== lease.fence
  )
    return failureResponse(c, read.reason ?? "publication_unknown");
  return c.json(
    {
      ok: true,
      synthetic: true,
      captureState: "not_enabled",
      ...read,
      snapshotId: lease.snapshotId,
      source: {
        groupCount: source.groups.length,
        aggregate: aggregate(source.groups),
        statistics: source.statistics,
        queryCompletedAt: source.queryCompletedAt,
      },
    },
    200,
  );
});
