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

interface LogCursor {
  createdAt: string;
  id: string;
}

const STREAM_SPECS: Record<Exclude<V1LogStream, "clicks">, { table: string; cols: string; tieCol: string }> = {
  conversions: {
    table: "conversions",
    cols: "conversion_id, click_id, campaign_id, offer_id, status, payout, revenue, conversion_type, created_at",
    tieCol: "conversion_id",
  },
  postbacks: {
    table: "postback_outbox",
    cols: "id, conversion_id, state, attempts, available_at, created_at",
    tieCol: "id",
  },
  audit: {
    table: "entity_revisions",
    cols: "id, entity_type, entity_id, action, actor_trace, idempotency_key, created_at",
    tieCol: "id",
  },
};

function encodeLogCursor(createdAt: string, id: string | number): string {
  return btoa(JSON.stringify([createdAt, String(id)]));
}

function decodeLogCursor(raw: string | undefined): LogCursor | null | "invalid" {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(atob(raw));
    if (!Array.isArray(parsed) || parsed.length !== 2) return "invalid";
    if (typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return "invalid";
    if (!parsed[0] || !parsed[1]) return "invalid";
    return { createdAt: parsed[0], id: parsed[1] };
  } catch {
    return "invalid";
  }
}

async function queryStreamPage(
  db: D1Database,
  stream: Exclude<V1LogStream, "clicks">,
  cursor: LogCursor | null,
  limit: number,
): Promise<{ items: Record<string, unknown>[]; nextCursor: string | null }> {
  const spec = STREAM_SPECS[stream];
  const tieVal = stream === "postbacks" && cursor ? Number(cursor.id) : cursor?.id;
  const whereClause = cursor ? `WHERE (created_at < ? OR (created_at = ? AND ${spec.tieCol} < ?))` : "";
  const params = cursor ? [cursor.createdAt, cursor.createdAt, tieVal, limit + 1] : [limit + 1];
  const rows = await queryAll<Record<string, unknown>>(
    db,
    `SELECT ${spec.cols} FROM ${spec.table} ${whereClause} ORDER BY created_at DESC, ${spec.tieCol} DESC LIMIT ?`,
    params,
  );
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor =
    hasMore && items.length > 0
      ? encodeLogCursor(
          String(items[items.length - 1].created_at ?? ""),
          String(items[items.length - 1][spec.tieCol] ?? ""),
        )
      : null;
  return { items, nextCursor };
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

  const cursor = decodeLogCursor(c.req.query("cursor"));
  if (cursor === "invalid") {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_cursor", "Malformed pagination cursor"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }

  const limitRaw = Number(c.req.query("limit") ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.trunc(limitRaw)), 200) : 50;
  const qStart = nowMs();

  const page =
    stream === "clicks"
      ? { items: [] as Record<string, unknown>[], nextCursor: null }
      : await queryStreamPage(c.env.DB, stream, cursor, limit);
  adapters.telemetry.recordStage("query", elapsedMs(qStart));

  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(
      {
        stream,
        items: page.items,
        nextCursor: page.nextCursor,
        ...(stream === "clicks" ? { source: "analytics_engine", queryVia: "/api/v1/analytics/query" } : {}),
      },
      { requestId, telemetryStages: adapters.telemetry.getStages() },
    ),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}
