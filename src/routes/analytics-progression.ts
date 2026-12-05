import { Hono } from "hono";
import { PROGRESSION_PROBE_PREFIX, PROGRESSION_SCHEMA, progressionProbeId } from "../../shared/progression-contract";
import { adminRateLimitKey, requireAdmin } from "../lib/auth";
import { writeProgressionEvent } from "../lib/progression-ae";
import { emptyProgressionProbeBody } from "../lib/progression-probe-body";
import { inspectProgression, progressionDataset } from "../lib/progression-query";
import type { Env } from "../types";
import { progressionRollupDiagnostic } from "./progression-rollup-diagnostic";

export const analyticsProgression = new Hono<{ Bindings: Env }>();
analyticsProgression.use("*", requireAdmin);
analyticsProgression.route("/rollup-diagnostic", progressionRollupDiagnostic);

async function limited(env: Env, key: string): Promise<"allowed" | "limited" | "unavailable"> {
  try {
    // Dedicated per-admin key shares the existing 10/minute binding, never the login bucket.
    const outcome = await env.ADMIN_RATE_LIMITER.limit({ key });
    return outcome.success === true ? "allowed" : "limited";
  } catch {
    return "unavailable";
  }
}

function workerVersion(env: Env) {
  const version = env.CF_VERSION_METADATA;
  return version ? { id: version.id, tag: version.tag, timestamp: version.timestamp } : null;
}

analyticsProgression.get("/status", async (c) => {
  const params = new URL(c.req.url).searchParams;
  const probeIds = params.getAll("probe_id");
  if (
    [...params.keys()].some((key) => key !== "probe_id") ||
    probeIds.length > 1 ||
    (probeIds.length === 1 && (c.env.ENVIRONMENT !== "preview" || !progressionProbeId.safeParse(probeIds[0]).success))
  ) {
    return c.json({ ok: false, reason: "invalid_query", captureState: "not_enabled" }, 400);
  }
  const limit = await limited(c.env, adminRateLimitKey(c, "analytics-progression"));
  if (limit !== "allowed") {
    if (limit === "limited") c.header("Retry-After", "60");
    return c.json(
      {
        ok: false,
        queryState: "unavailable",
        captureState: "not_enabled",
        reason: limit === "limited" ? "rate_limited" : "limiter_unavailable",
      },
      limit === "limited" ? 429 : 503,
    );
  }
  const status = await inspectProgression(c.env, probeIds[0]);
  const ready = status.queryState === "ready";
  return c.json({ ok: ready, ...status, workerVersion: workerVersion(c.env) }, ready ? 200 : 503);
});

analyticsProgression.post("/probe", async (c) => {
  // Authentication middleware runs first. No writer/SQL/limiter in any other env.
  if (c.env.ENVIRONMENT !== "preview" || progressionDataset(c.env.ENVIRONMENT) !== "preview")
    return c.json({ ok: false, status: 404 }, 404);
  if (new URL(c.req.url).search !== "" || !(await emptyProgressionProbeBody(c.req.raw)))
    return c.json({ ok: false, reason: "invalid_probe_request" }, 400);
  const limit = await limited(c.env, adminRateLimitKey(c, "analytics-progression"));
  if (limit !== "allowed") {
    if (limit === "limited") c.header("Retry-After", "60");
    return c.json(
      { ok: false, captureState: "not_enabled", reason: limit === "limited" ? "rate_limited" : "limiter_unavailable" },
      limit === "limited" ? 429 : 503,
    );
  }
  if (typeof c.env.PROGRESSION_AE?.writeDataPoint !== "function")
    return c.json({ ok: false, captureState: "not_enabled", reason: "binding_missing" }, 503);
  const probeId = crypto.randomUUID();
  const context = {
    schema: PROGRESSION_SCHEMA,
    clickId: crypto.randomUUID(),
    // Reserved synthetic references; these are not real Campaign/Flow decisions.
    campaignId: "24600000000000000001",
    flowId: "24600000000000000002",
    landingId: "24600000000000000003",
    sourceId: "",
    occurredAt: new Date().toISOString(),
    flowSchemaRevision: crypto.randomUUID(),
    selectionStage: "before",
    captureGeneration: `${PROGRESSION_PROBE_PREFIX}${probeId}`,
    country: "",
    device: "",
    os: "",
    browser: "",
  } as const;
  try {
    writeProgressionEvent(c.env.PROGRESSION_AE, {
      ...context,
      eventId: crypto.randomUUID(),
      kind: "landing_view",
      actualOfferId: "",
      responseKind: "html",
      fromLanding: false,
    });
    writeProgressionEvent(c.env.PROGRESSION_AE, {
      ...context,
      eventId: crypto.randomUUID(),
      kind: "offer_visit",
      actualOfferId: "24600000000000000004",
      responseKind: "http302",
      fromLanding: true,
    });
  } catch {
    // A synchronous second-write error can leave one submitted point. Never retry.
    return c.json({ ok: false, captureState: "not_enabled", reason: "write_failed" }, 503);
  }
  return c.json(
    {
      ok: true,
      probeId,
      pointsSubmitted: 2,
      ingestion: "unconfirmed",
      captureState: "not_enabled",
      workerVersion: workerVersion(c.env),
    },
    202,
  );
});
