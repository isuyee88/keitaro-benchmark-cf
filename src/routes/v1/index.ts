// src/routes/v1/index.ts —— /api/v1/* 三平面薄 HTTP 适配器（SSOT 契约 + 端口依赖注入 + 关键节点埋点）。
//
// 端点清单（全部 Cache-Control: no-store + Server-Timing + 结构化非敏感遥测）：
//   - GET  /capabilities          (scopes: agent:read | agent:operate | read:overview)
//   - POST /analytics/query       (scopes: agent:read | agent:operate)
//   - POST /costs/ingest          (scopes: agent:operate; Idempotency-Key / X-Actor-Trace / X-Dry-Run)
//   - GET  /audit/:agentRunId     (scopes: agent:read | agent:operate)
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { Env } from "../../types";
import { apiKeyPrincipalOf, requireApiKey, type ServiceApiScope } from "../../lib/api-key-auth";
import { noStore } from "../../lib/cache";
import { evaluateProfitDataQuality } from "../../lib/profit-quality";
import {
  V1_CAPABILITIES,
  v1AgentRunIdSchema,
  v1AnalyticsQuerySchema,
  v1CostIngestSchema,
  v1Err,
  v1Ok,
  type V1CostIngestInput,
} from "../../lib/v1-contracts";
import {
  buildCostIngestData,
  createDefaultV1Adapters,
  splitMappedCostRows,
  type V1Adapters,
  type V1CostIngestData,
  type V1CostIngestSplit,
  type V1TelemetryEventMeta,
  type V1TelemetryPort,
} from "../../lib/v1-ports";
import { executeIdempotentWrite, parseWriteHeaders, type EntityRevisionInput } from "../../lib/v1-write-guard";

export type V1AdaptersFactory = (env: Env) => V1Adapters;

function nowMs(): number {
  return performance.now();
}

function elapsedMs(startedAt: number): number {
  return Math.round(Math.max(0, performance.now() - startedAt) * 100) / 100;
}

const AUTH_MS_VAR = "v1AuthMs";

type V1VarContext = { get(key: string): unknown; set(key: string, value: unknown): void };

function timedRequireApiKey(
  requiredScope: ServiceApiScope | readonly ServiceApiScope[],
): MiddlewareHandler<{ Bindings: Env }> {
  const inner = requireApiKey(requiredScope);
  return async (c, next) => {
    const authStart = nowMs();
    let authPassed = false;
    const maybeRes = await inner(c, async () => {
      authPassed = true;
      (c as unknown as V1VarContext).set(AUTH_MS_VAR, elapsedMs(authStart));
      await next();
    });
    if (!authPassed) {
      const authMs = elapsedMs(authStart);
      const timingValue = `v1-auth;dur=${authMs.toFixed(1)}, v1-total;dur=${authMs.toFixed(1)}`;
      if (maybeRes instanceof Response) {
        const headers = new Headers(maybeRes.headers);
        headers.set("Server-Timing", timingValue);
        return new Response(maybeRes.body, {
          status: maybeRes.status,
          statusText: maybeRes.statusText,
          headers,
        });
      }
      c.header("Server-Timing", timingValue);
    }
    return maybeRes;
  };
}

function recordAuthStage(c: Context<{ Bindings: Env }>, telemetry: V1TelemetryPort): number {
  const authMs = (c as unknown as V1VarContext).get(AUTH_MS_VAR);
  if (typeof authMs === "number" && Number.isFinite(authMs)) {
    telemetry.recordStage("auth", authMs);
    return authMs;
  }
  return 0;
}

function finalizeV1Response(
  c: Context<{ Bindings: Env }>,
  opts: {
    route: string;
    status: ContentfulStatusCode;
    body: unknown;
    startedAt: number;
    authMs: number;
    telemetry: V1TelemetryPort;
    actorTrace?: string;
    meta?: V1TelemetryEventMeta;
  },
): Response {
  const totalMs = Math.round((opts.authMs + elapsedMs(opts.startedAt)) * 100) / 100;
  opts.telemetry.recordStage("total", totalMs);
  noStore(c);
  const serverTiming = opts.telemetry.toServerTimingHeader();
  if (serverTiming) {
    c.header("Server-Timing", serverTiming);
  }
  const principal = apiKeyPrincipalOf(c);
  opts.telemetry.emitEvent({
    event: "v1_api_telemetry",
    route: opts.route,
    status: opts.status,
    scope: principal?.scope ?? "anonymous",
    ...(opts.actorTrace ? { actorTrace: opts.actorTrace } : {}),
    totalMs,
    stages: opts.telemetry.getStages(),
    ...(opts.meta ? { meta: opts.meta } : {}),
  });
  return c.json(opts.body, opts.status);
}

async function parseJsonBody(c: Context<{ Bindings: Env }>): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

function buildCostIngestRevision(
  input: V1CostIngestInput,
  split: V1CostIngestSplit,
  actorTrace: string,
  idempotencyKey: string,
): EntityRevisionInput {
  const campaignIds = Array.from(new Set(split.mapped.map((m) => m.campaignId))).sort();
  return {
    entityType: "cost_ingest",
    entityId: `${input.platform}:${input.accountId}`,
    action: "ingest_costs",
    before: null,
    after: {
      mappedRows: split.mapped.length,
      mappedSpend: split.mappedSpend,
      unmappedRows: split.unmappedRows,
      unmappedSpend: split.unmappedSpend,
      campaignIds,
    },
    actorTrace,
    idempotencyKey,
  };
}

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
  const dataQuality = evaluateProfitDataQuality({
    unconvertedCount: result.summary.unconvertedCount,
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
  const outcome = await executeIdempotentWrite<V1CostIngestData>(c.env.DB, {
    headers,
    method: "POST",
    path: route,
    payload: input,
    plan: async () => {
      const planStart = nowMs();
      const bindings = await adapters.costIngest.lookupCampaignBindings(
        input.platform,
        input.accountId,
        input.rows.map((r) => r.externalCampaignId),
      );
      const split = splitMappedCostRows(input, bindings);
      const statements = headers.dryRun ? [] : adapters.costIngest.buildZoneUpsertStatements(input, split.mapped);
      const revision = buildCostIngestRevision(input, split, headers.actorTrace, headers.idempotencyKey);
      adapters.telemetry.recordStage("plan", elapsedMs(planStart));
      return {
        statusCode: 200,
        responseBody: buildCostIngestData(split, false),
        statements,
        revisions: [revision],
      };
    },
    dryRunBody: (planned) => ({ ...planned.responseBody, dryRun: true }),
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
      actorTrace: headers.actorTrace,
    });
  }

  const isDryRun = outcome.kind === "dry_run";
  const isReplayed = outcome.kind === "replayed";
  return finalizeV1Response(c, {
    route,
    status: outcome.statusCode as ContentfulStatusCode,
    body: v1Ok(outcome.body, {
      requestId,
      replayed: isReplayed,
      dryRun: isDryRun,
      telemetryStages: adapters.telemetry.getStages(),
    }),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
    actorTrace: headers.actorTrace,
    meta: {
      replayed: isReplayed,
      dryRun: isDryRun,
      unmappedRows: outcome.body.unmappedRows,
    },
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

export function createV1Router(adaptersFactory: V1AdaptersFactory = createDefaultV1Adapters): Hono<{ Bindings: Env }> {
  const router = new Hono<{ Bindings: Env }>();

  router.get("/capabilities", timedRequireApiKey(["agent:read", "agent:operate", "read:overview"]), (c) =>
    handleCapabilities(c, adaptersFactory(c.env)),
  );
  router.post("/analytics/query", timedRequireApiKey(["agent:read", "agent:operate"]), (c) =>
    handleAnalyticsQuery(c, adaptersFactory(c.env)),
  );
  router.post("/costs/ingest", timedRequireApiKey(["agent:operate"]), (c) =>
    handleCostIngest(c, adaptersFactory(c.env)),
  );
  router.get("/audit/:agentRunId", timedRequireApiKey(["agent:read", "agent:operate"]), (c) =>
    handleAuditQuery(c, adaptersFactory(c.env)),
  );

  return router;
}

export const v1Router = createV1Router();
