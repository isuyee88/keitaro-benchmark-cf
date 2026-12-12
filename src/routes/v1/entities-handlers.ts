import type { Context } from "hono";
import type { Env } from "../../types";
import { getV1EntityById, listV1Entities, parseV1ReadableEntityType } from "../../lib/v1-entities";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters } from "../../lib/v1-ports";
import { elapsedMs, finalizeV1Response, nowMs, recordAuthStage } from "./http-helpers";

export async function handleEntitiesList(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/entities/:type";
  const type = parseV1ReadableEntityType(c.req.param("type"));
  if (!type) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_entity_type", "Unsupported entity type"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number(limitRaw) : 50;
  const state = c.req.query("state") ?? undefined;
  const qStart = nowMs();
  const items = await listV1Entities(c.env.DB, type, {
    state,
    limit: Number.isFinite(limit) ? limit : 50,
  });
  adapters.telemetry.recordStage("query", elapsedMs(qStart));
  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok({ type, items }, { requestId }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}

export async function handleEntityGet(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/entities/:type/:id";
  const type = parseV1ReadableEntityType(c.req.param("type"));
  const id = c.req.param("id") ?? "";
  if (!type || !id.trim()) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_entity_request", "Unsupported entity type or missing id"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }
  const qStart = nowMs();
  const item = await getV1EntityById(c.env.DB, type, id);
  adapters.telemetry.recordStage("query", elapsedMs(qStart));
  if (!item) {
    return finalizeV1Response(c, {
      route,
      status: 404,
      body: v1Err("not_found", "Entity not found"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }
  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok({ type, item }, { requestId }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}
