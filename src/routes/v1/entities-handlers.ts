import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../../types";
import { invalidateConfigForEntity } from "../../lib/live-config-cache";
import {
  getV1EntityById,
  listV1Entities,
  parseV1PatchableEntityType,
  parseV1ReadableEntityType,
  patchV1EntityIdempotent,
  v1EntityPatchSchema,
  type V1EntityPatchInput,
  type V1PatchableEntityType,
} from "../../lib/v1-entities";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters } from "../../lib/v1-ports";
import { parseWriteHeaders, type WriteEnvelopeHeaders } from "../../lib/v1-write-guard";
import { elapsedMs, finalizeV1Response, nowMs, parseJsonBody, recordAuthStage } from "./http-helpers";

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

type ValidatedPatch =
  | {
      ok: true;
      type: V1PatchableEntityType;
      id: string;
      input: V1EntityPatchInput;
      headers: WriteEnvelopeHeaders;
    }
  | {
      ok: false;
      status: ContentfulStatusCode;
      code: string;
      message: string;
      details?: unknown;
      actorTrace?: string;
    };

async function validateEntityPatchRequest(
  c: Context<{ Bindings: Env }>,
  adapters: V1Adapters,
): Promise<ValidatedPatch> {
  const validateStart = nowMs();
  const headerRes = parseWriteHeaders(c);
  if (!headerRes.ok) {
    adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
    return {
      ok: false,
      status: headerRes.status as ContentfulStatusCode,
      code: headerRes.code,
      message: headerRes.error,
    };
  }
  const type = parseV1PatchableEntityType(c.req.param("type"));
  const id = (c.req.param("id") ?? "").trim();
  if (!type || !id) {
    adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
    return {
      ok: false,
      status: 400,
      code: "invalid_entity_request",
      message: "Unsupported patchable entity type or missing id",
      actorTrace: headerRes.headers.actorTrace,
    };
  }
  const rawJson = await parseJsonBody(c);
  if (!rawJson.ok) {
    adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
    return {
      ok: false,
      status: 400,
      code: "invalid_json",
      message: "Request body must be valid JSON",
      actorTrace: headerRes.headers.actorTrace,
    };
  }
  const parsed = v1EntityPatchSchema.safeParse(rawJson.data);
  adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      message: "Invalid entity patch payload",
      details: parsed.error.issues,
      actorTrace: headerRes.headers.actorTrace,
    };
  }
  return { ok: true, type, id, input: parsed.data, headers: headerRes.headers };
}

export async function handleEntityPatch(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/entities/:type/:id";

  const validated = await validateEntityPatchRequest(c, adapters);
  if (!validated.ok) {
    return finalizeV1Response(c, {
      route,
      status: validated.status,
      body: v1Err(validated.code, validated.message, { details: validated.details }),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: validated.actorTrace,
    });
  }

  const commitStart = nowMs();
  const res = await patchV1EntityIdempotent(c.env.DB, {
    type: validated.type,
    id: validated.id,
    input: validated.input,
    headers: validated.headers,
    route: `/api/v1/entities/${validated.type}/${validated.id}`,
  });
  adapters.telemetry.recordStage("commit", elapsedMs(commitStart));
  if (!res.found) {
    return finalizeV1Response(c, {
      route,
      status: 404,
      body: v1Err("not_found", "Entity not found"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: validated.headers.actorTrace,
    });
  }
  const outcome = res.outcome;
  if (outcome.kind === "conflict") {
    return finalizeV1Response(c, {
      route,
      status: 409,
      body: v1Err(outcome.code, outcome.error),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: validated.headers.actorTrace,
    });
  }
  if (outcome.kind === "committed" && c.env.DOMAIN_CONFIG_CACHE) {
    await invalidateConfigForEntity(c.env, validated.type, validated.id).catch(() => {});
  }
  const revisionId =
    outcome.kind === "committed"
      ? outcome.revisionIds[0]
      : outcome.kind === "replayed"
        ? (outcome.revisionId ?? undefined)
        : undefined;
  return finalizeV1Response(c, {
    route,
    status: outcome.statusCode as ContentfulStatusCode,
    body: v1Ok(outcome.body, {
      requestId,
      replayed: outcome.kind === "replayed",
      dryRun: outcome.kind === "dry_run",
      revisionId,
      telemetryStages: adapters.telemetry.getStages(),
    }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
    actorTrace: validated.headers.actorTrace,
  });
}
