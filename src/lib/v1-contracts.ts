// src/lib/v1-contracts.ts —— /api/v1/* 三平面最小契约单一事实源（SSOT）。
// 集中定义 API 版本、能力清单、维度/指标/实体目录、请求 Zod Schema、错误与成功响应信封。
import { z } from "zod";

import { SERVICE_API_SCOPES, type ServiceApiScope } from "./api-key-auth";
import { parseSummaryBound } from "./stats-summary";
export {
  EMDASH_AB_ARMS,
  expandEmdashGoTargetUrl,
  isSafeEmdashTargetUrl,
  v1EmdashClickTokensSchema,
  v1EmdashGoSchema,
  v1EmdashSubIdsSchema,
  v1EmdashUtmSchema,
  v1EmdashVisitorSchema,
  type EmdashAbArm,
  type V1EmdashBridgeContext,
  type V1EmdashGoInput,
  type V1EmdashSubIds,
} from "./v1-emdash-go";

export const V1_API_VERSION = "v1" as const;

export const V1_ENTITIES = ["campaign", "offer", "flow", "landing", "source", "network", "zone"] as const;
export type V1Entity = (typeof V1_ENTITIES)[number];

export const V1_ANALYTICS_DIMS = ["campaignId", "offerId", "flowId", "landingId", "sourceId"] as const;
export type V1AnalyticsDim = (typeof V1_ANALYTICS_DIMS)[number];

export const V1_ANALYTICS_METRICS = [
  "clicks",
  "uniques",
  "conversions",
  "rejected",
  "rebills",
  "cost",
  "revenue",
  "payout",
  "profit",
  "roi",
  "conversionRate",
] as const;
export type V1AnalyticsMetric = (typeof V1_ANALYTICS_METRICS)[number];

export const V1_WRITE_HEADERS = ["Idempotency-Key", "X-Dry-Run", "X-Actor-Trace"] as const;
export type V1WriteHeader = (typeof V1_WRITE_HEADERS)[number];

export const V1_TELEMETRY_STAGES = ["auth", "validate", "query", "plan", "quality_gate", "commit", "total"] as const;
export type V1TelemetryStage = (typeof V1_TELEMETRY_STAGES)[number];

export const V1_ENDPOINT_SCOPES = {
  capabilities: ["agent:read", "agent:operate", "read:overview"],
  overview: ["read:overview"],
  analyticsQuery: ["agent:read", "agent:operate"],
  costsIngest: ["agent:operate"],
  audit: ["agent:read", "agent:operate"],
  logsStream: ["agent:read", "agent:operate"],
  entitiesRead: ["agent:read", "agent:operate"],
  entitiesOperate: ["agent:operate"],
  entitiesDelete: ["agent:delete"],
  revisionsRollback: ["agent:operate"],
  runtimeConfigRead: ["agent:read", "agent:operate"],
  runtimeConfigOperate: ["agent:operate"],
  bundlesPublish: ["agent:operate"],
  canaryHealth: ["agent:read", "agent:operate"],
  emdashGo: ["emdash:bridge"],
} as const satisfies Record<string, readonly ServiceApiScope[]>;

export interface V1EndpointDescriptor {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  scopes: readonly ServiceApiScope[];
  idempotent: boolean;
  dryRunSupported: boolean;
}

function ep(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  scopes: readonly ServiceApiScope[],
  idempotent = true,
  dryRunSupported = false,
): V1EndpointDescriptor {
  return { method, path, scopes, idempotent, dryRunSupported };
}

export const V1_ENDPOINTS: readonly V1EndpointDescriptor[] = [
  ep("GET", "/api/v1/capabilities", V1_ENDPOINT_SCOPES.capabilities),
  ep("GET", "/api/v1/overview", V1_ENDPOINT_SCOPES.overview),
  ep("POST", "/api/v1/analytics/query", V1_ENDPOINT_SCOPES.analyticsQuery),
  ep("POST", "/api/v1/costs/ingest", V1_ENDPOINT_SCOPES.costsIngest, true, true),
  ep("GET", "/api/v1/audit/:agentRunId", V1_ENDPOINT_SCOPES.audit),
  ep("GET", "/api/v1/audit/:agentRunId", V1_ENDPOINT_SCOPES.audit),
  ep("POST", "/api/v1/revisions/:revisionId/rollback", V1_ENDPOINT_SCOPES.revisionsRollback, true, true),
  ep("GET", "/api/v1/logs/:stream", V1_ENDPOINT_SCOPES.logsStream),
  ep("GET", "/api/v1/runtime-config", V1_ENDPOINT_SCOPES.runtimeConfigRead),
  ep("PUT", "/api/v1/runtime-config", V1_ENDPOINT_SCOPES.runtimeConfigOperate, true, true),
  ep("POST", "/api/v1/bundles/:campaignId/publish", V1_ENDPOINT_SCOPES.bundlesPublish, true, true),
  ep("GET", "/api/v1/health/canary", V1_ENDPOINT_SCOPES.canaryHealth),
  ep("GET", "/api/v1/entities/:type", V1_ENDPOINT_SCOPES.entitiesRead),
  ep("POST", "/api/v1/entities/:type", V1_ENDPOINT_SCOPES.entitiesOperate, true, true),
  ep("GET", "/api/v1/entities/:type/:id", V1_ENDPOINT_SCOPES.entitiesRead),
  ep("PATCH", "/api/v1/entities/:type/:id", V1_ENDPOINT_SCOPES.entitiesOperate, true, true),
  ep("DELETE", "/api/v1/entities/:type/:id", V1_ENDPOINT_SCOPES.entitiesDelete, true, true),
  ep("POST", "/api/v1/events/emdash-go", V1_ENDPOINT_SCOPES.emdashGo, false),
  ep("POST", "/api/v1/events/emdash-cta", V1_ENDPOINT_SCOPES.emdashGo, false),
] as const;

export const V1_CAPABILITIES = {
  apiVersion: V1_API_VERSION,
  scopes: SERVICE_API_SCOPES,
  entities: V1_ENTITIES,
  dimensions: V1_ANALYTICS_DIMS,
  metrics: V1_ANALYTICS_METRICS,
  writeHeaders: V1_WRITE_HEADERS,
  telemetry: {
    serverTiming: true,
    stages: V1_TELEMETRY_STAGES,
  },
  endpoints: V1_ENDPOINTS,
} as const;

const ISO_TIMESTAMP_MESSAGE = "Must be a valid ISO-8601 timestamp with timezone";
const isoTimestampSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((val, ctx) => {
    const parsed = parseSummaryBound(val);
    if (!parsed) {
      ctx.addIssue({ code: "custom", message: ISO_TIMESTAMP_MESSAGE });
      return z.NEVER;
    }
    return parsed;
  });

const HOUR_BOUNDARY_MESSAGE = "hourUtc must be aligned to an exact UTC hour boundary (:00:00.000Z)";
const isoHourUtcSchema = isoTimestampSchema.superRefine((normalized, ctx) => {
  if (!normalized.endsWith(":00:00.000Z")) {
    ctx.addIssue({ code: "custom", message: HOUR_BOUNDARY_MESSAGE });
  }
});

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;
const PRINTABLE_ASCII_RE = /^[\x21-\x7E]{1,128}$/;

export const v1AnalyticsQuerySchema = z
  .object({
    since: isoTimestampSchema,
    until: isoTimestampSchema.optional(),
    campaignId: z.string().trim().min(1).max(128).optional(),
    dims: z
      .array(z.enum(V1_ANALYTICS_DIMS))
      .max(V1_ANALYTICS_DIMS.length)
      .transform((dims) => Array.from(new Set(dims)))
      .optional(),
    maturityLagHours: z.number().finite().min(0).max(8760).nullable().optional(),
    minCostCoverageRatio: z.number().finite().min(0).max(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.until && Date.parse(data.until) <= Date.parse(data.since)) {
      ctx.addIssue({
        code: "custom",
        path: ["until"],
        message: "until must be strictly after since",
      });
    }
  });

export type V1AnalyticsQueryInput = z.infer<typeof v1AnalyticsQuerySchema>;

export const v1CostIngestRowSchema = z.object({
  hourUtc: isoHourUtcSchema,
  externalCampaignId: z.string().trim().min(1).max(128),
  zoneId: z.string().trim().max(128).default(""),
  spend: z.number().finite().min(0),
  clicks: z.number().int().min(0).default(0),
  conversions: z.number().int().min(0).default(0),
  revenue: z.number().finite().default(0),
});

export const v1CostIngestSchema = z.object({
  platform: z.string().trim().min(1).max(64),
  accountId: z.string().trim().min(1).max(128),
  currency: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(CURRENCY_CODE_RE, "currency must be a 3-letter uppercase ISO code"))
    .default("USD"),
  rows: z.array(v1CostIngestRowSchema).min(1).max(200),
});

export type V1CostIngestRow = z.infer<typeof v1CostIngestRowSchema>;
export type V1CostIngestInput = z.infer<typeof v1CostIngestSchema>;

export const v1AgentRunIdSchema = z
  .string()
  .regex(PRINTABLE_ASCII_RE, "agentRunId must be 1..128 printable ASCII non-whitespace characters");

export interface V1ResponseMeta {
  requestId: string;
  apiVersion: typeof V1_API_VERSION;
  [key: string]: unknown;
}

export interface V1OkEnvelope<T> {
  ok: true;
  success: true;
  data: T;
  meta: V1ResponseMeta;
}

export interface V1ErrorDetail {
  code: string;
  message: string;
  retryable: boolean;
  details?: unknown;
}

export interface V1ErrEnvelope {
  ok: false;
  success: false;
  error: V1ErrorDetail;
}

export interface V1ResponseMetaInput {
  requestId: string;
  apiVersion?: typeof V1_API_VERSION;
  [key: string]: unknown;
}

export interface V1MappedCostRow {
  row: V1CostIngestRow;
  campaignId: string;
}

export interface V1CostIngestSplit {
  mapped: V1MappedCostRow[];
  mappedSpend: number;
  unmappedRows: number;
  unmappedSpend: number;
  unmappedCampaignIds: string[];
}

export interface V1CostIngestData {
  dryRun: boolean;
  mappedRows: number;
  mappedSpend: number;
  unmappedRows: number;
  unmappedSpend: number;
  unmappedCampaignIds: string[];
  wouldUpsertCount: number;
}

export function splitMappedCostRows(
  input: V1CostIngestInput,
  bindings: ReadonlyMap<string, string>,
): V1CostIngestSplit {
  const mappedByKey = new Map<string, V1MappedCostRow>();
  const unmappedSet = new Set<string>();
  let mappedSpend = 0;
  let unmappedRows = 0;
  let unmappedSpend = 0;

  for (const row of input.rows) {
    const campaignId = bindings.get(row.externalCampaignId);
    if (campaignId) {
      const dedupeKey = `${row.hourUtc}\0${campaignId}\0${row.zoneId}`;
      const existing = mappedByKey.get(dedupeKey);
      if (existing) {
        existing.row = {
          ...existing.row,
          spend: roundV1Money(existing.row.spend + row.spend),
          clicks: existing.row.clicks + row.clicks,
          conversions: existing.row.conversions + row.conversions,
          revenue: roundV1Money(existing.row.revenue + row.revenue),
        };
      } else {
        mappedByKey.set(dedupeKey, { row: { ...row }, campaignId });
      }
      mappedSpend += row.spend;
    } else {
      unmappedRows += 1;
      unmappedSpend += row.spend;
      unmappedSet.add(row.externalCampaignId);
    }
  }

  return {
    mapped: Array.from(mappedByKey.values()),
    mappedSpend: roundV1Money(mappedSpend),
    unmappedRows,
    unmappedSpend: roundV1Money(unmappedSpend),
    unmappedCampaignIds: Array.from(unmappedSet).sort(),
  };
}

export function buildCostIngestData(split: V1CostIngestSplit, dryRun: boolean): V1CostIngestData {
  return {
    dryRun,
    mappedRows: split.mapped.length,
    mappedSpend: split.mappedSpend,
    unmappedRows: split.unmappedRows,
    unmappedSpend: split.unmappedSpend,
    unmappedCampaignIds: split.unmappedCampaignIds,
    wouldUpsertCount: split.mapped.length,
  };
}

export function buildCostIngestRevisionAfter(split: V1CostIngestSplit): {
  mappedRows: number;
  mappedSpend: number;
  unmappedRows: number;
  unmappedSpend: number;
  campaignIds: string[];
} {
  return {
    mappedRows: split.mapped.length,
    mappedSpend: split.mappedSpend,
    unmappedRows: split.unmappedRows,
    unmappedSpend: split.unmappedSpend,
    campaignIds: Array.from(new Set(split.mapped.map((m) => m.campaignId))).sort(),
  };
}

export interface V1AuditRevision {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  before: unknown;
  after: unknown;
  actorTrace: string;
  idempotencyKey: string | null;
  createdAt: string;
}

export interface V1TelemetryEventMeta {
  replayed?: boolean;
  dryRun?: boolean;
  fxComplete?: boolean;
  safeForAutoOptimize?: boolean;
  blockReasons?: readonly string[];
  unmappedRows?: number;
}

export interface V1TelemetryEvent {
  event: "v1_api_telemetry";
  route: string;
  status: number;
  scope: ServiceApiScope | "anonymous";
  traceId?: string;
  correlationId?: string;
  actorTrace?: string;
  totalMs: number;
  stages: Record<string, number>;
  meta?: V1TelemetryEventMeta;
}

export interface V1TelemetryPort {
  recordStage(stage: V1TelemetryStage, durationMs: number, attrs?: Record<string, unknown>): void;
  emitEvent(event: V1TelemetryEvent): void;
  toServerTimingHeader(): string;
  getStages(): Record<string, number>;
}

export function roundV1Ms(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs < 0) return 0;
  return Math.round(durationMs * 100) / 100;
}

export class V1TelemetryCollector implements V1TelemetryPort {
  private readonly stageEntries = new Map<V1TelemetryStage, number>();
  private readonly logger: (payload: V1TelemetryEvent) => void;

  constructor(logger: (payload: V1TelemetryEvent) => void = (payload) => console.log(JSON.stringify(payload))) {
    this.logger = logger;
  }

  recordStage(stage: V1TelemetryStage, durationMs: number): void {
    this.stageEntries.set(stage, roundV1Ms(durationMs));
  }

  emitEvent(event: V1TelemetryEvent): void {
    this.logger(event);
  }

  toServerTimingHeader(): string {
    return Array.from(this.stageEntries.entries())
      .map(([stage, ms]) => `v1-${stage.replace(/_/g, "-")};dur=${ms.toFixed(1)}`)
      .join(", ");
  }

  getStages(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [stage, ms] of this.stageEntries.entries()) {
      out[`${stage}_ms`] = ms;
    }
    return out;
  }
}

export function roundV1Money(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function v1Ok<T>(data: T, meta: V1ResponseMetaInput): V1OkEnvelope<T> {
  return {
    ok: true,
    success: true,
    data,
    meta: {
      ...meta,
      requestId: meta.requestId,
      apiVersion: meta.apiVersion ?? V1_API_VERSION,
    },
  };
}

export function v1Err(
  code: string,
  message: string,
  opts: { retryable?: boolean; details?: unknown } = {},
): V1ErrEnvelope {
  return {
    ok: false,
    success: false,
    error: {
      code,
      message,
      retryable: opts.retryable ?? false,
      ...(opts.details !== undefined ? { details: opts.details } : {}),
    },
  };
}
