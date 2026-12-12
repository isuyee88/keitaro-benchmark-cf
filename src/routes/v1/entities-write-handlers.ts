import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../../types";
import { invalidateConfigForEntity } from "../../lib/live-config-cache";
import {
  createV1EntityIdempotent,
  deleteV1EntityIdempotent,
  parseV1CreatableEntityType,
  parseV1PatchableEntityType,
  v1EntityCreateSchema,
  type V1CreatableEntityType,
  type V1EntityCreateInput,
  type V1PatchableEntityType,
} from "../../lib/v1-entities";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters } from "../../lib/v1-ports";
import { parseWriteHeaders, type WriteEnvelopeHeaders } from "../../lib/v1-write-guard";
import { elapsedMs, finalizeV1Response, nowMs, parseJsonBody, recordAuthStage } from "./http-helpers";

const APPROVAL_ID_RE = /^[\x21-\x7e]{4,128}$/;

type ValidatedCreate =
  | { ok: true; type: V1CreatableEntityType; input: V1EntityCreateInput; headers: WriteEnvelopeHeaders }
  | { ok: false; status: ContentfulStatusCode; code: string; message: string; details?: unknown; actorTrace?: string };

async function validateCreate(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<ValidatedCreate> {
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
  const type = parseV1CreatableEntityType(c.req.param("type"));
  if (!type) {
    adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
    return {
      ok: false,
      status: 400,
      code: "invalid_entity_type",
      message: "Unsupported creatable entity type",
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
  const parsed = v1EntityCreateSchema.safeParse(rawJson.data);
  adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      message: "Invalid entity create payload",
      details: parsed.error.issues,
      actorTrace: headerRes.headers.actorTrace,
    };
  }
  return { ok: true, type, input: parsed.data, headers: headerRes.headers };
}

export async function handleEntityCreate(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/entities/:type";
  const v = await validateCreate(c, adapters);
  if (!v.ok) {
    return finalizeV1Response(c, {
      route,
      status: v.status,
      body: v1Err(v.code, v.message, { details: v.details }),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: v.actorTrace,
    });
  }
  const commitStart = nowMs();
  const outcome = await createV1EntityIdempotent(c.env.DB, {
    type: v.type,
    input: v.input,
    headers: v.headers,
    route: `/api/v1/entities/${v.type}`,
  });
  adapters.telemetry.recordStage("commit", elapsedMs(commitStart));
  if (outcome.kind === "conflict") {
    return finalizeV1Response(c, {
      route,
      status: 409,
      body: v1Err(outcome.code, outcome.error),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: v.headers.actorTrace,
    });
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
    actorTrace: v.headers.actorTrace,
  });
}

type ValidatedDelete =
  | { ok: true; type: V1PatchableEntityType; id: string; approvalId: string; headers: WriteEnvelopeHeaders }
  | { ok: false; status: ContentfulStatusCode; code: string; message: string; actorTrace?: string };

function validateDelete(c: Context<{ Bindings: Env }>): ValidatedDelete {
  const approvalId = (c.req.header("X-Approval-Id") ?? "").trim();
  if (!APPROVAL_ID_RE.test(approvalId)) {
    return {
      ok: false,
      status: 403,
      code: "approval_required",
      message: "DELETE requires valid X-Approval-Id bound to Feishu approval",
    };
  }
  const headerRes = parseWriteHeaders(c);
  if (!headerRes.ok) {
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
    return {
      ok: false,
      status: 400,
      code: "invalid_entity_request",
      message: "Unsupported deletable entity type or missing id",
      actorTrace: headerRes.headers.actorTrace,
    };
  }
  return { ok: true, type, id, approvalId, headers: headerRes.headers };
}

export async function handleEntityDelete(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/entities/:type/:id";
  const v = validateDelete(c);
  if (!v.ok) {
    return finalizeV1Response(c, {
      route,
      status: v.status,
      body: v1Err(v.code, v.message),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: v.actorTrace,
    });
  }
  const commitStart = nowMs();
  const res = await deleteV1EntityIdempotent(c.env.DB, {
    type: v.type,
    id: v.id,
    approvalId: v.approvalId,
    headers: v.headers,
    route: `/api/v1/entities/${v.type}/${v.id}`,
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
      actorTrace: v.headers.actorTrace,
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
      actorTrace: v.headers.actorTrace,
    });
  }
  if (outcome.kind === "committed" && c.env.DOMAIN_CONFIG_CACHE) {
    await invalidateConfigForEntity(c.env, v.type, v.id).catch(() => {});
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
    actorTrace: v.headers.actorTrace,
  });
}
