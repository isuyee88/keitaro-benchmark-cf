// src/routes/v1/http-helpers.ts —— /api/v1/* 共用鉴权计时中间件、响应封装与防串号头工具。
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { Env } from "../../types";
import { apiKeyPrincipalOf, requireApiKey, type ServiceApiScope } from "../../lib/api-key-auth";
import { noStore } from "../../lib/cache";
import { parseTraceParent } from "../../lib/traffic-channel";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters, V1TelemetryEventMeta, V1TelemetryPort } from "../../lib/v1-ports";
import type { IdempotentWriteOutcome } from "../../lib/v1-write-guard";

export type V1AdaptersFactory = (env: Env) => V1Adapters;

const AUTH_MS_VAR = "v1AuthMs";
const ADAPTERS_VAR = "v1Adapters";
const EMDASH_GO_CACHE_CONTROL = "private, no-store, max-age=0";
const EMDASH_GO_VARY = "Cookie, Accept-Encoding";
const CORRELATION_ID_RE = /^[\x21-\x7E]{1,128}$/;

export interface V1RequestTrace {
  traceId?: string;
  correlationId?: string;
}

export function extractV1Trace(c: Context<{ Bindings: Env }>): V1RequestTrace {
  const parsed = parseTraceParent(c.req.header("traceparent"));
  const rawCorrelationId = c.req.header("x-correlation-id")?.trim();
  const correlationId = rawCorrelationId && CORRELATION_ID_RE.test(rawCorrelationId) ? rawCorrelationId : undefined;
  return {
    ...(parsed ? { traceId: parsed.traceId } : {}),
    ...(correlationId ? { correlationId } : {}),
  };
}

type V1VarContext = { get(key: string): unknown; set(key: string, value: unknown): void };

export function nowMs(): number {
  return performance.now();
}

export function elapsedMs(startedAt: number): number {
  return Math.round(Math.max(0, performance.now() - startedAt) * 100) / 100;
}

export function resolveV1Adapters(c: Context<{ Bindings: Env }>, adaptersFactory: V1AdaptersFactory): V1Adapters {
  const existing = (c as unknown as V1VarContext).get(ADAPTERS_VAR) as V1Adapters | undefined;
  if (existing) return existing;
  const created = adaptersFactory(c.env);
  (c as unknown as V1VarContext).set(ADAPTERS_VAR, created);
  return created;
}

export function applyAntiMixupHeaders(c: Context<{ Bindings: Env }>): void {
  c.header("Cache-Control", EMDASH_GO_CACHE_CONTROL);
  c.header("Vary", EMDASH_GO_VARY);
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

export function timedRequireApiKey(
  route: string,
  requiredScope: ServiceApiScope | readonly ServiceApiScope[],
  adaptersFactory: V1AdaptersFactory,
  opts?: { antiMixup?: boolean },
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
      if (opts?.antiMixup) {
        applyAntiMixupHeaders(c);
      } else {
        noStore(c);
      }
      const trace = extractV1Trace(c);
      if (trace.traceId) {
        c.header("X-Trace-Id", trace.traceId);
      }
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
        ...(trace.traceId ? { traceId: trace.traceId } : {}),
        ...(trace.correlationId ? { correlationId: trace.correlationId } : {}),
        totalMs: authMs,
        stages: adapters.telemetry.getStages(),
      });
      return c.json(v1Err(mapped.code, mapped.message, { retryable: mapped.retryable }), mapped.status);
    }
    return maybeRes;
  };
}

export function recordAuthStage(c: Context<{ Bindings: Env }>, telemetry: V1TelemetryPort): number {
  const authMs = (c as unknown as V1VarContext).get(AUTH_MS_VAR);
  if (typeof authMs === "number" && Number.isFinite(authMs)) {
    telemetry.recordStage("auth", authMs);
    return authMs;
  }
  return 0;
}

export function finalizeV1Response(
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
    antiMixup?: boolean;
  },
): Response {
  const totalMs = Math.round((opts.authMs + elapsedMs(opts.startedAt)) * 100) / 100;
  opts.telemetry.recordStage("total", totalMs);
  if (opts.antiMixup) {
    applyAntiMixupHeaders(c);
  } else {
    noStore(c);
  }
  const trace = extractV1Trace(c);
  if (trace.traceId) {
    c.header("X-Trace-Id", trace.traceId);
  }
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
    ...(trace.traceId ? { traceId: trace.traceId } : {}),
    ...(trace.correlationId ? { correlationId: trace.correlationId } : {}),
    ...(opts.actorTrace ? { actorTrace: opts.actorTrace } : {}),
    totalMs,
    stages: opts.telemetry.getStages(),
    ...(opts.meta ? { meta: opts.meta } : {}),
  });
  return c.json(opts.body, opts.status);
}

export async function parseJsonBody(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

export function makeDefer(c: Context<{ Bindings: Env }>): (task: Promise<unknown>) => void {
  return (task) => {
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      /* app.request tests may run without an ExecutionContext */
    }
  };
}

/**
 * 集中收敛 /api/v1/* 幂等写操作（committed / replayed / dry_run / conflict）的横切响应封装：
 * 统一处理 409 冲突映射、revisionId 提取、onCommitted 钩子（如缓存失效）与遥测信封。
 */
export async function finalizeIdempotentV1Outcome<T>(
  c: Context<{ Bindings: Env }>,
  opts: {
    route: string;
    requestId: string;
    startedAt: number;
    authMs: number;
    telemetry: V1TelemetryPort;
    actorTrace: string;
    outcome: IdempotentWriteOutcome<T>;
    onCommitted?: () => Promise<void> | void;
    extraMeta?: (body: T) => Record<string, unknown>;
  },
): Promise<Response> {
  const { outcome } = opts;
  if (outcome.kind === "conflict") {
    return finalizeV1Response(c, {
      route: opts.route,
      status: 409,
      body: v1Err(outcome.code, outcome.error),
      startedAt: opts.startedAt,
      authMs: opts.authMs,
      telemetry: opts.telemetry,
      actorTrace: opts.actorTrace,
    });
  }
  if (outcome.kind === "committed" && opts.onCommitted) {
    await opts.onCommitted();
  }
  const isDryRun = outcome.kind === "dry_run";
  const isReplayed = outcome.kind === "replayed";
  const revisionId =
    outcome.kind === "committed" ? outcome.revisionIds[0] : isReplayed ? (outcome.revisionId ?? undefined) : undefined;
  return finalizeV1Response(c, {
    route: opts.route,
    status: outcome.statusCode as ContentfulStatusCode,
    body: v1Ok(outcome.body, {
      requestId: opts.requestId,
      replayed: isReplayed,
      dryRun: isDryRun,
      revisionId,
      telemetryStages: opts.telemetry.getStages(),
    }),
    startedAt: opts.startedAt,
    authMs: opts.authMs,
    telemetry: opts.telemetry,
    actorTrace: opts.actorTrace,
    ...(opts.extraMeta ? { meta: { replayed: isReplayed, dryRun: isDryRun, ...opts.extraMeta(outcome.body) } } : {}),
  });
}
