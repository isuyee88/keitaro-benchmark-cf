// src/lib/v1-ports.ts —— /api/v1/* 端口与默认适配器（D1 / AE 访问唯一经由 src/infra/db/）+ 关键节点遥测埋点。
//
// 职责划分：
//   - V1TelemetryPort：采集阶段耗时、生成标准 Server-Timing 头、输出结构化非敏感遥测日志（严禁记入密钥/token/原始 PII）。
//   - V1AnalyticsPort：封装账户币种汇总（有 ANALYTICS_SQL 走 loadStatsSummary，无则 D1-only 回落）、多维度转化分组与 zone 成本汇总。
//   - V1CostIngestPort：封装 external_bindings 批量反查与多账号隔离的 zone_account_conv_hourly UPSERT 语句构造。
//   - V1AuditPort：封装 entity_revisions 按 agentRunId 精确后缀匹配查询（零 LIKE 50-byte 限制风险）。
import type { D1PreparedStatement } from "@cloudflare/workers-types";

import type { Env } from "../types";
import { chunkedInQuery, prepareStmt, queryAll, queryOne, type DbLike } from "../infra/db";
import type { ServiceApiScope } from "./api-key-auth";
import type { ProfitBlockReason } from "./profit-quality";
import { conversionsSummarySql, sanitizeAccountCurrency, type MetricConversionType } from "./report";
import {
  queryConversionCurrencies,
  queryGroupedConversions,
  type ConversionCurrencyRow,
  type GroupedConversionRow,
} from "./report-metrics";
import { loadRuntimeSettings } from "./runtime-settings";
import { loadStatsSummary, type StatsSummaryPayload } from "./stats-summary";
import {
  roundV1Money,
  type V1AnalyticsDim,
  type V1AuditRevision,
  type V1CostIngestInput,
  type V1MappedCostRow,
  type V1TelemetryStage,
} from "./v1-contracts";

export {
  buildCostIngestData,
  splitMappedCostRows,
  type V1AuditRevision,
  type V1CostIngestData,
  type V1CostIngestSplit,
  type V1MappedCostRow,
} from "./v1-contracts";

export interface V1TelemetryEventMeta {
  replayed?: boolean;
  dryRun?: boolean;
  fxComplete?: boolean;
  safeForAutoOptimize?: boolean;
  blockReasons?: readonly ProfitBlockReason[];
  unmappedRows?: number;
}

export interface V1TelemetryEvent {
  event: "v1_api_telemetry";
  route: string;
  status: number;
  scope: ServiceApiScope | "anonymous";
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

function roundMs(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs < 0) return 0;
  return Math.round(durationMs * 100) / 100;
}

function stageMetricToken(stage: V1TelemetryStage): string {
  return `v1-${stage.replace(/_/g, "-")}`;
}

export class V1TelemetryCollector implements V1TelemetryPort {
  private readonly stageEntries = new Map<V1TelemetryStage, number>();
  private readonly logger: (payload: V1TelemetryEvent) => void;

  constructor(logger: (payload: V1TelemetryEvent) => void = (payload) => console.log(JSON.stringify(payload))) {
    this.logger = logger;
  }

  recordStage(stage: V1TelemetryStage, durationMs: number): void {
    this.stageEntries.set(stage, roundMs(durationMs));
  }

  emitEvent(event: V1TelemetryEvent): void {
    this.logger(event);
  }

  toServerTimingHeader(): string {
    return Array.from(this.stageEntries.entries())
      .map(([stage, ms]) => `${stageMetricToken(stage)};dur=${ms.toFixed(1)}`)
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

export interface V1AnalyticsReadResult {
  summary: StatsSummaryPayload;
  rows: GroupedConversionRow[];
  mappedSpend: number;
  unmappedSpend: number;
}

export interface V1AnalyticsPort {
  queryAnalytics(params: {
    since: string;
    until?: string;
    campaignId?: string;
    dims?: readonly V1AnalyticsDim[];
  }): Promise<V1AnalyticsReadResult>;
}

export interface V1CostIngestPort {
  lookupCampaignBindings(
    platform: string,
    accountId: string,
    externalIds: readonly string[],
  ): Promise<Map<string, string>>;
  buildZoneUpsertStatements(input: V1CostIngestInput, mappedRows: readonly V1MappedCostRow[]): D1PreparedStatement[];
}

export interface V1AuditPort {
  listByAgentRunId(agentRunId: string, limit?: number): Promise<V1AuditRevision[]>;
}

export interface V1Adapters {
  telemetry: V1TelemetryPort;
  analytics: V1AnalyticsPort;
  costIngest: V1CostIngestPort;
  audit: V1AuditPort;
}

interface D1ConversionSummaryRow {
  conversions?: number;
  rejected?: number;
  rebills?: number;
  revenue?: number;
  payout?: number;
  unconverted_count?: number;
}

interface ZoneSpendAggRow {
  mapped_spend: number | null;
}

interface BindingRow {
  external_id: string;
  internal_id: string;
}

interface EntityRevisionDbRow {
  id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: string | null;
  after_json: string | null;
  actor_trace: string;
  idempotency_key: string | null;
  created_at: string;
}

function asNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseJsonSafe(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function queryZoneAccountSpend(
  db: DbLike,
  params: { since: string; until?: string; campaignId?: string },
): Promise<number> {
  const where = ["hour_utc >= ?"];
  const bindings: string[] = [params.since];
  if (params.until) {
    where.push("hour_utc < ?");
    bindings.push(params.until);
  }
  if (params.campaignId) {
    where.push("campaign_id = ?");
    bindings.push(params.campaignId);
  }
  const row = await queryOne<ZoneSpendAggRow>(
    db,
    `SELECT COALESCE(SUM(spend), 0) AS mapped_spend FROM zone_account_conv_hourly WHERE ${where.join(" AND ")}`,
    bindings,
  );
  return roundV1Money(asNum(row?.mapped_spend));
}

const DEFAULT_CONVERSION_TYPES: MetricConversionType[] = [
  { id: "sale", includeInConversions: true, includeInRevenue: true },
  { id: "lead", includeInConversions: true, includeInRevenue: true },
  { id: "rebill", includeInConversions: true, includeInRevenue: true },
];

async function queryD1OnlySummary(
  env: Env,
  params: { since: string; until?: string; campaignId?: string },
  zoneSpend: number,
): Promise<StatsSummaryPayload> {
  const runtime = env.DOMAIN_CONFIG_CACHE ? await loadRuntimeSettings(env) : undefined;
  const accountCurrency = sanitizeAccountCurrency(runtime?.main?.currency ?? "USD");
  const effectiveTypes = runtime?.conversionTypes ?? DEFAULT_CONVERSION_TYPES;
  const baseSql = conversionsSummarySql(effectiveTypes, Boolean(params.until), accountCurrency);
  const campaignClause = params.campaignId ? "\n  AND campaign_id = ?" : "";
  const bindings = [params.since];
  if (params.until) bindings.push(params.until);
  if (params.campaignId) bindings.push(params.campaignId);

  const [conv, currencyRows] = await Promise.all([
    queryOne<D1ConversionSummaryRow>(env.DB, `${baseSql}${campaignClause}`, bindings),
    queryConversionCurrencies(env.DB, params.since, params.until, params.campaignId, runtime?.conversionTypes),
  ]);

  return buildD1SummaryPayload(params, conv, currencyRows, zoneSpend);
}

function buildD1SummaryPayload(
  params: { since: string; until?: string; campaignId?: string },
  conv: D1ConversionSummaryRow | null,
  currencyRows: ConversionCurrencyRow[],
  cost: number,
): StatsSummaryPayload {
  const conversions = asNum(conv?.conversions);
  const rejected = asNum(conv?.rejected);
  const rebills = asNum(conv?.rebills);
  const revenue = asNum(conv?.revenue);
  const payout = asNum(conv?.payout);
  const unconvertedCount = Math.max(0, Math.trunc(asNum(conv?.unconverted_count)));
  const profit = roundV1Money(revenue - cost);
  return {
    ok: true,
    since: params.since,
    ...(params.until ? { until: params.until } : {}),
    ...(params.campaignId ? { campaignId: params.campaignId } : {}),
    clicks: 0,
    uniques: 0,
    conversions,
    rejected,
    rebills,
    cost,
    revenue,
    payout,
    profit,
    roi: cost > 0 ? Math.round((profit / cost) * 10000) / 10000 : 0,
    conversionRate: 0,
    currencies: currencyRows.map((row) => row.currency),
    currencyBreakdown: currencyRows,
    unconvertedCount,
    fxComplete: unconvertedCount === 0,
  };
}

function mergeZoneSpendIntoSummary(summary: StatsSummaryPayload, zoneSpend: number): StatsSummaryPayload {
  if (zoneSpend <= 0 || summary.cost > 0) return summary;
  const profit = roundV1Money(summary.revenue - zoneSpend);
  return {
    ...summary,
    cost: zoneSpend,
    profit,
    roi: zoneSpend > 0 ? Math.round((profit / zoneSpend) * 10000) / 10000 : 0,
  };
}

function createDefaultAnalyticsPort(env: Env): V1AnalyticsPort {
  return {
    async queryAnalytics(params) {
      const zoneSpend = await queryZoneAccountSpend(env.DB, params);
      const hasAnalyticsSql = Boolean(
        env.ANALYTICS_SQL && typeof (env.ANALYTICS_SQL as { query?: unknown }).query === "function",
      );
      const summary = hasAnalyticsSql
        ? mergeZoneSpendIntoSummary(await loadStatsSummary(env, params), zoneSpend)
        : await queryD1OnlySummary(env, params, zoneSpend);

      const dims = params.dims && params.dims.length > 0 ? [...params.dims] : [];
      const rows =
        dims.length > 0
          ? ((await queryGroupedConversions(
              env.DB,
              dims,
              params.since,
              params.campaignId ? { campaignId: params.campaignId } : undefined,
              params.until,
            )) ?? [])
          : [];

      const mappedSpend = zoneSpend > 0 ? zoneSpend : Math.max(0, summary.cost);
      return { summary, rows, mappedSpend, unmappedSpend: 0 };
    },
  };
}

function createDefaultCostIngestPort(db: DbLike): V1CostIngestPort {
  return {
    async lookupCampaignBindings(platform, accountId, externalIds) {
      const uniqueIds = Array.from(new Set(externalIds));
      if (uniqueIds.length === 0) return new Map();
      const rows = await chunkedInQuery<BindingRow>(
        db,
        (placeholders) =>
          `SELECT external_id, internal_id
           FROM external_bindings
           WHERE external_id IN (${placeholders})
             AND platform = ?
             AND account_id = ?
             AND entity_type = 'campaign'
             AND status = 'active'`,
        uniqueIds,
        [platform, accountId],
      );
      return new Map(rows.map((r) => [r.external_id, r.internal_id]));
    },

    buildZoneUpsertStatements(input, mappedRows) {
      const nowIso = new Date().toISOString();
      return mappedRows.map(({ row, campaignId }) =>
        prepareStmt(
          db,
          `INSERT INTO zone_account_conv_hourly
            (hour_utc, platform, account_id, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue, currency, updated_at)
           VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(hour_utc, platform, account_id, campaign_id, zone_id) DO UPDATE SET
             clicks = excluded.clicks,
             conversions = excluded.conversions,
             spend = excluded.spend,
             revenue = excluded.revenue,
             currency = excluded.currency,
             updated_at = excluded.updated_at`,
          [
            row.hourUtc,
            input.platform,
            input.accountId,
            campaignId,
            row.zoneId,
            row.clicks,
            row.conversions,
            row.spend,
            row.revenue,
            input.currency,
            nowIso,
          ],
        ),
      );
    },
  };
}

const DEFAULT_AUDIT_LIMIT = 100;
const MAX_AUDIT_LIMIT = 200;

function createDefaultAuditPort(db: DbLike): V1AuditPort {
  return {
    async listByAgentRunId(agentRunId, limit = DEFAULT_AUDIT_LIMIT) {
      const boundedLimit = Math.max(1, Math.min(MAX_AUDIT_LIMIT, Math.trunc(limit)));
      const suffix = `:${agentRunId}`;
      const suffixLen = suffix.length;
      const rows = await queryAll<EntityRevisionDbRow>(
        db,
        `SELECT id, entity_type, entity_id, action, before_json, after_json, actor_trace, idempotency_key, created_at
         FROM entity_revisions
         WHERE actor_trace = ?
            OR (length(actor_trace) > ? AND substr(actor_trace, -?) = ?)
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
        [agentRunId, suffixLen, suffixLen, suffix, boundedLimit],
      );
      return rows.map((row) => ({
        id: row.id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        action: row.action,
        before: parseJsonSafe(row.before_json),
        after: parseJsonSafe(row.after_json),
        actorTrace: row.actor_trace,
        idempotencyKey: row.idempotency_key,
        createdAt: row.created_at,
      }));
    },
  };
}

export function createDefaultV1Adapters(env: Env): V1Adapters {
  return {
    telemetry: new V1TelemetryCollector(),
    analytics: createDefaultAnalyticsPort(env),
    costIngest: createDefaultCostIngestPort(env.DB),
    audit: createDefaultAuditPort(env.DB),
  };
}
