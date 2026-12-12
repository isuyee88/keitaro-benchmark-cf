import type { Context } from "hono";
import type { Env } from "../../types";
import { queryAll } from "../../infra/db";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters } from "../../lib/v1-ports";
import { elapsedMs, finalizeV1Response, nowMs, recordAuthStage } from "./http-helpers";

export const V1_LOG_STREAMS = ["clicks", "conversions", "postbacks", "audit"] as const;
export type V1LogStream = (typeof V1_LOG_STREAMS)[number];

export function parseV1LogStream(raw: string | undefined): V1LogStream | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  return (V1_LOG_STREAMS as readonly string[]).includes(norm) ? (norm as V1LogStream) : null;
}

export async function handleLogsStream(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/logs/:stream";

  const stream = parseV1LogStream(c.req.param("stream"));
  if (!stream) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_log_stream", "Unsupported log stream; expected clicks, conversions, postbacks, or audit"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }

  const limitRaw = Number(c.req.query("limit") ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.trunc(limitRaw)), 200) : 50;
  const qStart = nowMs();

  let items: Record<string, unknown>[] = [];
  if (stream === "conversions") {
    items = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT conversion_id, click_id, campaign_id, offer_id, status, payout, revenue, conversion_type, created_at
       FROM conversions ORDER BY created_at DESC LIMIT ?`,
      [limit],
    );
  } else if (stream === "postbacks") {
    items = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT id, conversion_id, status, attempts, next_retry_at, created_at
       FROM outbound_postback_queue ORDER BY created_at DESC LIMIT ?`,
      [limit],
    );
  } else if (stream === "audit") {
    items = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT id, entity_type, entity_id, action, actor_trace, idempotency_key, created_at
       FROM entity_revisions ORDER BY created_at DESC LIMIT ?`,
      [limit],
    );
  }
  adapters.telemetry.recordStage("query", elapsedMs(qStart));

  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(
      {
        stream,
        items,
        ...(stream === "clicks" ? { source: "analytics_engine", queryVia: "/api/v1/analytics/query" } : {}),
      },
      { requestId, telemetryStages: adapters.telemetry.getStages() },
    ),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}
