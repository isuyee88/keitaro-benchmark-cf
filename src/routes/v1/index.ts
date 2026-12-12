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
  V1_ENDPOINT_SCOPES,
  v1AgentRunIdSchema,
  v1AnalyticsQuerySchema,
  v1CostIngestSchema,
  v1Err,
  v1Ok,
  type V1CostIngestInput,
} from "../../lib/v1-contracts";
import {
  createDefaultV1Adapters,
  type V1Adapters,
  type V1TelemetryEventMeta,
  type V1TelemetryPort,
} from "../../lib/v1-ports";
import { parseWriteHeaders } from "../../lib/v1-write-guard";

export type V1AdaptersFactory = (env: Env) => V1Adapters;

function nowMs(): number {
  return performance.now();
}

function elapsedMs(startedAt: number): number {
  return Math.round(Math.max(0, performance.now() - startedAt) * 100) / 100;
}

const AUTH_MS_VAR = "v1AuthMs";
const ADAPTERS_VAR = "v1Adapters";

type V1VarContext = { get(key: string): unknown; set(key: string, value: unknown): void };

function resolveV1Adapters(c: Context<{ Bindings: Env }>, adaptersFactory: V1AdaptersFactory): V1Adapters {
  const existing = (c as unknown as V1VarContext).get(ADAPTERS_VAR) as V1Adapters | undefined;
  if (existing) return existing;
  const created = adaptersFactory(c.env);
  (c as unknown as V1VarContext).set(ADAPTERS_VAR, created);
  return created;
}

async function mapAuthRejectionBody(res: Response): Promise<{
  status: ContentfulStatusCode;
  code: string;
  message: string;
  retryable: boolean;
}> {
  let rawError = "";
  try {
    const parsed = (await res.clone().json()) as { error?: unknown };
    if (typeof parsed?.error === "string") rawError = parsed.error.trim();
  } catch {
    /* keep default mapping */
  }
  const status = res.status;
  if (status === 401) {
    if (rawError === "key expired") {
      return { status: 401, code: "key_expired", message: "API key has expired", retryable: false };
    }
    return { status: 401, code: "unauthorized", message: rawError || "Unauthorized", retryable: false };
  }
  if (status === 403) {
    return { status: 403, code: "forbidden", message: rawError || "Insufficient API key scope", retryable: false };
  }
  if (status === 503) {
    return {
      status: 503,
      code: "auth_unavailable",
      message: rawError || "Authentication service unavailable",
      retryable: true,
    };
  }
  return {
    status: (status >= 400 && status <= 599 ? status : 401) as ContentfulStatusCode,
    code: "auth_error",
    message: rawError || "Authentication failed",
    retryable: status >= 500,
  };
}

function timedRequireApiKey(
  route: string,
  requiredScope: ServiceApiScope | readonly ServiceApiScope[],
  adaptersFactory: V1AdaptersFactory,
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
      const adapters = resolveV1Adapters(c, adaptersFactory);
      adapters.telemetry.recordStage("auth", authMs);
      adapters.telemetry.recordStage("total", authMs);
      const mapped =
        maybeRes instanceof Response
          ? await mapAuthRejectionBody(maybeRes)
          : { status: 401 as ContentfulStatusCode, code: "unauthorized", message: "Unauthorized", retryable: false };
      noStore(c);
      const serverTiming = adapters.telemetry.toServerTimingHeader();
      if (serverTiming) {
        c.header("Server-Timing", serverTiming);
      }
      const principal = apiKeyPrincipalOf(c);
      adapters.telemetry.emitEvent({
        event: "v1_api_telemetry",
        route,
        status: mapped.status,
        scope: principal?.scope ?? "anonymous",
        totalMs: authMs,
        stages: adapters.telemetry.getStages(),
      });
      return c.json(v1Err(mapped.code, mapped.message, { retryable: mapped.retryable }), mapped.status);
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

  return router;
}

export const v1Router = createV1Router();
