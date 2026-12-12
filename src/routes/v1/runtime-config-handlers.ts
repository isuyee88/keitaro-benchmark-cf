import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../../types";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters } from "../../lib/v1-ports";
import {
  readRuntimeConfigState,
  updateRuntimeConfigIdempotent,
  v1RuntimeConfigPutSchema,
  type V1RuntimeConfigPutInput,
} from "../../lib/v1-runtime-config";
import { parseWriteHeaders, type WriteEnvelopeHeaders } from "../../lib/v1-write-guard";
import { elapsedMs, finalizeV1Response, nowMs, parseJsonBody, recordAuthStage } from "./http-helpers";

export async function handleRuntimeConfigGet(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/runtime-config";

  const qStart = nowMs();
  const state = await readRuntimeConfigState(c.env.DOMAIN_CONFIG_CACHE);
  adapters.telemetry.recordStage("query", elapsedMs(qStart));

  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(state, { requestId, telemetryStages: adapters.telemetry.getStages() }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}

type ValidatedPut =
  | { ok: true; input: V1RuntimeConfigPutInput; headers: WriteEnvelopeHeaders }
  | { ok: false; status: ContentfulStatusCode; code: string; message: string; details?: unknown; actorTrace?: string };

async function validateRuntimeConfigPut(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<ValidatedPut> {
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
  const parsed = v1RuntimeConfigPutSchema.safeParse(rawJson.data);
  adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      message: "Invalid runtime-config payload",
      details: parsed.error.issues,
      actorTrace: headerRes.headers.actorTrace,
    };
  }
  return { ok: true, input: parsed.data, headers: headerRes.headers };
}

export async function handleRuntimeConfigPut(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/runtime-config";

  const v = await validateRuntimeConfigPut(c, adapters);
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
  const res = await updateRuntimeConfigIdempotent(c.env.DB, c.env.DOMAIN_CONFIG_CACHE, {
    input: v.input,
    headers: v.headers,
    route,
  });
  adapters.telemetry.recordStage("commit", elapsedMs(commitStart));

  if (res.kind === "version_conflict") {
    return finalizeV1Response(c, {
      route,
      status: 409,
      body: v1Err("version_conflict", `Expected version ${v.input.expectedVersion}, current is ${res.currentVersion}`),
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
