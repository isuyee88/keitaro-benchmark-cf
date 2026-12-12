// src/routes/v1/index.ts —— /api/v1/* 三平面薄 HTTP 适配器（SSOT 契约 + 端口依赖注入 + 关键节点埋点）。
//
// 端点清单（全部 Cache-Control: no-store + Server-Timing + 结构化非敏感遥测）：
//   - GET  /capabilities          (scopes: agent:read | agent:operate | read:overview)
//   - POST /analytics/query       (scopes: agent:read | agent:operate)
//   - POST /costs/ingest          (scopes: agent:operate; Idempotency-Key / X-Actor-Trace / X-Dry-Run)
//   - GET  /audit/:agentRunId     (scopes: agent:read | agent:operate)
//   - POST /events/emdash-go      (scopes: emdash:bridge; Cache-Control: private, no-store, max-age=0 + Vary)
import { Hono, type Context } from "hono";

import type { Env } from "../../types";
import { evaluateProfitDataQuality } from "../../lib/profit-quality";
import {
  V1_CAPABILITIES,
  V1_ENDPOINT_SCOPES,
  v1AgentRunIdSchema,
  v1AnalyticsQuerySchema,
  v1CostIngestSchema,
  v1EmdashGoSchema,
  v1Err,
  v1Ok,
  type V1CostIngestInput,
} from "../../lib/v1-contracts";
import { createDefaultV1Adapters, type V1Adapters, type V1TelemetryPort } from "../../lib/v1-ports";
import { handleBundlePublish, handleCanaryHealth } from "./bundles-canary-handlers";
import { handleEntitiesList, handleEntityGet, handleEntityPatch } from "./entities-handlers";
import { handleEntityCreate, handleEntityDelete, handleRevisionRollback } from "./entities-write-handlers";
import { handleLogsStream } from "./logs-handlers";
import { handleRuntimeConfigGet, handleRuntimeConfigPut } from "./runtime-config-handlers";
import { parseWriteHeaders } from "../../lib/v1-write-guard";
import {
  elapsedMs,
  finalizeIdempotentV1Outcome,
  finalizeV1Response,
  makeDefer,
  nowMs,
  parseJsonBody,
  recordAuthStage,
  resolveV1Adapters,
  timedRequireApiKey,
  type V1AdaptersFactory,
} from "./http-helpers";

export type { V1AdaptersFactory } from "./http-helpers";

async function handleCapabilities(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  return finalizeV1Response(c, {
    route: "/api/v1/capabilities",
    status: 200,
    body: v1Ok(V1_CAPABILITIES, { requestId }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}

async function handleAnalyticsQuery(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/analytics/query";

  const validateStart = nowMs();
  const rawJson = await parseJsonBody(c);
  if (!rawJson.ok) {
    adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_json", "Request body must be valid JSON"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }
  const parsed = v1AnalyticsQuerySchema.safeParse(rawJson.data);
  adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
  if (!parsed.success) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("validation_error", "Invalid analytics query payload", { details: parsed.error.issues }),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }

  const queryStart = nowMs();
  const result = await adapters.analytics.queryAnalytics(parsed.data);
  adapters.telemetry.recordStage("query", elapsedMs(queryStart));

  const qualityStart = nowMs();
  const nowIso = new Date().toISOString();
  const totalUnconvertedCount = result.summary.unconvertedCount + Math.max(0, result.foreignSpendRows);
  const dataQuality = evaluateProfitDataQuality({
    unconvertedCount: totalUnconvertedCount,
    mappedSpend: result.mappedSpend,
    unmappedSpend: result.unmappedSpend,
    minCostCoverageRatio: parsed.data.minCostCoverageRatio,
    windowEndIso: parsed.data.until ?? nowIso,
    nowIso,
    maturityLagHours: parsed.data.maturityLagHours,
  });
  adapters.telemetry.recordStage("quality_gate", elapsedMs(qualityStart));

  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(
      { summary: result.summary, rows: result.rows, dataQuality },
      { requestId, dataAsOf: dataQuality.dataAsOf, telemetryStages: adapters.telemetry.getStages() },
    ),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
    meta: {
      fxComplete: dataQuality.fxComplete,
      safeForAutoOptimize: dataQuality.safeForAutoOptimize,
      blockReasons: dataQuality.blockReasons,
    },
  });
}

async function validateCostIngestRequest(
  c: Context<{ Bindings: Env }>,
  telemetry: V1TelemetryPort,
): Promise<
  | { ok: true; headers: ReturnType<typeof parseWriteHeaders> & { ok: true }; input: V1CostIngestInput }
  | { ok: false; code: string; message: string; details?: unknown; actorTrace?: string }
> {
  const validateStart = nowMs();
  const headerResult = parseWriteHeaders(c);
  if (!headerResult.ok) {
    telemetry.recordStage("validate", elapsedMs(validateStart));
    return { ok: false, code: headerResult.code, message: headerResult.error };
  }

  const rawJson = await parseJsonBody(c);
  if (!rawJson.ok) {
    telemetry.recordStage("validate", elapsedMs(validateStart));
    return {
      ok: false,
      code: "invalid_json",
      message: "Request body must be valid JSON",
      actorTrace: headerResult.headers.actorTrace,
    };
  }

  const parsed = v1CostIngestSchema.safeParse(rawJson.data);
  telemetry.recordStage("validate", elapsedMs(validateStart));
  if (!parsed.success) {
    return {
      ok: false,
      code: "validation_error",
      message: "Invalid cost ingest payload",
      details: parsed.error.issues,
      actorTrace: headerResult.headers.actorTrace,
    };
  }

  return { ok: true, headers: headerResult, input: parsed.data };
}

async function handleCostIngest(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/costs/ingest";

  const validated = await validateCostIngestRequest(c, adapters.telemetry);
  if (!validated.ok) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err(validated.code, validated.message, { details: validated.details }),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: validated.actorTrace,
    });
  }

  const input = validated.input;
  const headers = validated.headers.headers;
  const commitStart = nowMs();
  const outcome = await adapters.costIngest.ingestIdempotent({
    headers,
    route,
    input,
    onPlanComplete: (durationMs) => adapters.telemetry.recordStage("plan", durationMs),
  });
  adapters.telemetry.recordStage("commit", elapsedMs(commitStart));

  return finalizeIdempotentV1Outcome(c, {
    route,
    requestId,
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
    actorTrace: headers.actorTrace,
    outcome,
    extraMeta: (body) => ({ unmappedRows: body.unmappedRows }),
  });
}

async function handleAuditQuery(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/audit/:agentRunId";

  const validateStart = nowMs();
  const rawRunId = c.req.param("agentRunId") ?? "";
  const parsedRunId = v1AgentRunIdSchema.safeParse(rawRunId);
  const rawLimit = c.req.query("limit");
  const limit = rawLimit !== undefined && /^\d+$/.test(rawLimit) ? Number(rawLimit) : 100;
  adapters.telemetry.recordStage("validate", elapsedMs(validateStart));

  if (!parsedRunId.success) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_agent_run_id", parsedRunId.error.issues[0]?.message ?? "Invalid agentRunId"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }

  const queryStart = nowMs();
  const revisions = await adapters.audit.listByAgentRunId(parsedRunId.data, limit);
  adapters.telemetry.recordStage("query", elapsedMs(queryStart));

  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(
      { agentRunId: parsedRunId.data, revisions },
      { requestId, telemetryStages: adapters.telemetry.getStages() },
    ),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}

async function handleEmdashGo(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/events/emdash-go";

  const validateStart = nowMs();
  const rawJson = await parseJsonBody(c);
  if (!rawJson.ok) {
    adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_json", "Request body must be valid JSON"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      antiMixup: true,
    });
  }
  const parsed = v1EmdashGoSchema.safeParse(rawJson.data);
  adapters.telemetry.recordStage("validate", elapsedMs(validateStart));
  if (!parsed.success) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("validation_error", "Invalid emdash-go payload", { details: parsed.error.issues }),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      antiMixup: true,
    });
  }

  const commitStart = nowMs();
  const cf = (c.req.raw as { cf?: Record<string, unknown> }).cf;
  const result = await adapters.emdashBridge.issueOutbound(parsed.data, { defer: makeDefer(c), cf });
  adapters.telemetry.recordStage("commit", elapsedMs(commitStart));

  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(result, { requestId, telemetryStages: adapters.telemetry.getStages() }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
    antiMixup: true,
  });
}

function mountV1EntityRoutes(router: Hono<{ Bindings: Env }>, adaptersFactory: V1AdaptersFactory) {
  router.get(
    "/entities/:type",
    timedRequireApiKey("/api/v1/entities/:type", V1_ENDPOINT_SCOPES.entitiesRead, adaptersFactory),
    (c) => handleEntitiesList(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.post(
    "/entities/:type",
    timedRequireApiKey("/api/v1/entities/:type", V1_ENDPOINT_SCOPES.entitiesOperate, adaptersFactory),
    (c) => handleEntityCreate(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.get(
    "/entities/:type/:id",
    timedRequireApiKey("/api/v1/entities/:type/:id", V1_ENDPOINT_SCOPES.entitiesRead, adaptersFactory),
    (c) => handleEntityGet(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.patch(
    "/entities/:type/:id",
    timedRequireApiKey("/api/v1/entities/:type/:id", V1_ENDPOINT_SCOPES.entitiesOperate, adaptersFactory),
    (c) => handleEntityPatch(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.delete(
    "/entities/:type/:id",
    timedRequireApiKey("/api/v1/entities/:type/:id", V1_ENDPOINT_SCOPES.entitiesDelete, adaptersFactory),
    (c) => handleEntityDelete(c, resolveV1Adapters(c, adaptersFactory)),
  );
}

export function createV1Router(adaptersFactory: V1AdaptersFactory = createDefaultV1Adapters): Hono<{ Bindings: Env }> {
  const router = new Hono<{ Bindings: Env }>();

  router.get(
    "/capabilities",
    timedRequireApiKey("/api/v1/capabilities", V1_ENDPOINT_SCOPES.capabilities, adaptersFactory),
    (c) => handleCapabilities(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.post(
    "/analytics/query",
    timedRequireApiKey("/api/v1/analytics/query", V1_ENDPOINT_SCOPES.analyticsQuery, adaptersFactory),
    (c) => handleAnalyticsQuery(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.post(
    "/costs/ingest",
    timedRequireApiKey("/api/v1/costs/ingest", V1_ENDPOINT_SCOPES.costsIngest, adaptersFactory),
    (c) => handleCostIngest(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.get(
    "/audit/:agentRunId",
    timedRequireApiKey("/api/v1/audit/:agentRunId", V1_ENDPOINT_SCOPES.audit, adaptersFactory),
    (c) => handleAuditQuery(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.post(
    "/revisions/:revisionId/rollback",
    timedRequireApiKey("/api/v1/revisions/:revisionId/rollback", V1_ENDPOINT_SCOPES.revisionsRollback, adaptersFactory),
    (c) => handleRevisionRollback(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.get(
    "/logs/:stream",
    timedRequireApiKey("/api/v1/logs/:stream", V1_ENDPOINT_SCOPES.logsStream, adaptersFactory),
    (c) => handleLogsStream(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.get(
    "/runtime-config",
    timedRequireApiKey("/api/v1/runtime-config", V1_ENDPOINT_SCOPES.runtimeConfigRead, adaptersFactory),
    (c) => handleRuntimeConfigGet(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.put(
    "/runtime-config",
    timedRequireApiKey("/api/v1/runtime-config", V1_ENDPOINT_SCOPES.runtimeConfigOperate, adaptersFactory),
    (c) => handleRuntimeConfigPut(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.post(
    "/bundles/:campaignId/publish",
    timedRequireApiKey("/api/v1/bundles/:campaignId/publish", V1_ENDPOINT_SCOPES.bundlesPublish, adaptersFactory),
    (c) => handleBundlePublish(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.get(
    "/health/canary",
    timedRequireApiKey("/api/v1/health/canary", V1_ENDPOINT_SCOPES.canaryHealth, adaptersFactory),
    (c) => handleCanaryHealth(c, resolveV1Adapters(c, adaptersFactory)),
  );
  mountV1EntityRoutes(router, adaptersFactory);
  router.post(
    "/events/emdash-go",
    timedRequireApiKey("/api/v1/events/emdash-go", V1_ENDPOINT_SCOPES.emdashGo, adaptersFactory, { antiMixup: true }),
    (c) => handleEmdashGo(c, resolveV1Adapters(c, adaptersFactory)),
  );
  router.post(
    "/events/emdash-cta",
    timedRequireApiKey("/api/v1/events/emdash-cta", V1_ENDPOINT_SCOPES.emdashGo, adaptersFactory, { antiMixup: true }),
    (c) => handleEmdashGo(c, resolveV1Adapters(c, adaptersFactory)),
  );

  return router;
}

export const v1Router = createV1Router();
