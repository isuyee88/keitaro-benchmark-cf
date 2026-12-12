// src/lib/v1-ports.ts —— /api/v1/* 端口与默认适配器（D1 / AE 访问唯一经由 src/infra/db/）+ 关键节点遥测埋点。
//
// 职责划分：
//   - V1TelemetryPort：采集阶段耗时、生成标准 Server-Timing 头、输出结构化非敏感遥测日志（严禁记入密钥/token/原始 PII）。
//   - V1AnalyticsPort：封装账户币种汇总（有 ANALYTICS_SQL 走 loadStatsSummary，无则 D1-only 回落）、多维度转化分组与 zone 成本汇总。
//   - V1CostIngestPort：封装 external_bindings 批量反查与多账号隔离的 zone_account_conv_hourly UPSERT 语句构造。
//   - V1AuditPort：封装 entity_revisions 按 agentRunId 精确后缀匹配查询（零 LIKE 50-byte 限制风险）。
//   - V1EmdashBridgePort：封装 EmDash `/go` 出站 clickId 签发、目标 URL 展开、非阻塞 DO 归因调度与 CLICK_AE 落盘。
import type { D1PreparedStatement } from "@cloudflare/workers-types";

import type { Env } from "../types";
import { chunkedInQuery, prepareStmt, queryAll, queryOne, type DbLike } from "../infra/db";
import { conversionMetricConditions, sanitizeAccountCurrency, type MetricConversionType } from "./report";
import { queryConversionCurrencies, queryGroupedConversions, type GroupedConversionRow } from "./report-metrics";
import { loadRuntimeSettings } from "./runtime-settings";
import { loadStatsSummary, type StatsSummaryPayload } from "./stats-summary";
import {
  V1TelemetryCollector,
  buildCostIngestData,
  buildCostIngestRevisionAfter,
  roundV1Money,
  roundV1Ms,
  splitMappedCostRows,
  type V1AnalyticsDim,
  type V1AuditRevision,
  type V1CostIngestData,
  type V1CostIngestInput,
  type V1MappedCostRow,
  type V1TelemetryPort,
} from "./v1-contracts";
import { createDefaultEmdashBridgePort, type V1EmdashBridgePort, type V1EmdashBridgeResult } from "./v1-emdash-go";
import { executeIdempotentWrite, type IdempotentWriteOutcome, type WriteEnvelopeHeaders } from "./v1-write-guard";

export { type V1EmdashBridgeContext, type V1EmdashBridgePort, type V1EmdashBridgeResult } from "./v1-emdash-go";

export {
  V1TelemetryCollector,
  buildCostIngestData,
  splitMappedCostRows,
  type V1AuditRevision,
  type V1CostIngestData,
  type V1CostIngestSplit,
  type V1MappedCostRow,
  type V1TelemetryEvent,
  type V1TelemetryEventMeta,
  type V1TelemetryPort,
} from "./v1-contracts";

export interface V1AnalyticsReadResult {
  summary: StatsSummaryPayload;
  rows: GroupedConversionRow[];
  mappedSpend: number;
  unmappedSpend: number;
  foreignSpendRows: number;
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
  ingestIdempotent(params: {
    headers: WriteEnvelopeHeaders;
    route: string;
    input: V1CostIngestInput;
    onPlanComplete?: (durationMs: number) => void;
  }): Promise<IdempotentWriteOutcome<V1CostIngestData>>;
}

export interface V1AuditPort {
  listByAgentRunId(agentRunId: string, limit?: number): Promise<V1AuditRevision[]>;
}

export interface V1Adapters {
  telemetry: V1TelemetryPort;
  analytics: V1AnalyticsPort;
  costIngest: V1CostIngestPort;
  audit: V1AuditPort;
  emdashBridge: V1EmdashBridgePort;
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
  foreign_spend_rows: number | null;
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

const asNum = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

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
  accountCurrency: string,
): Promise<{ mappedSpend: number; foreignSpendRows: number }> {
  const safeAcct = sanitizeAccountCurrency(accountCurrency);
  const where = ["hour_utc >= ?"];
  const bindings: string[] = [safeAcct, params.since];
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
    `SELECT COALESCE(SUM(spend), 0) AS mapped_spend,
       COALESCE(SUM(CASE WHEN UPPER(TRIM(COALESCE(currency, ''))) != '' AND UPPER(TRIM(currency)) != ? THEN 1 ELSE 0 END), 0) AS foreign_spend_rows
     FROM zone_account_conv_hourly WHERE ${where.join(" AND ")}`,
    bindings,
  );
  return {
    mappedSpend: roundV1Money(asNum(row?.mapped_spend)),
    foreignSpendRows: Math.max(0, Math.trunc(asNum(row?.foreign_spend_rows))),
  };
}

function buildD1SummarySql(
  effectiveTypes: MetricConversionType[] | undefined,
  withUntil: boolean,
  accountCurrency: string,
  withCampaign: boolean,
): string {
  const { conversions: convCase, revenue: revCase } = conversionMetricConditions(effectiveTypes);
  const safeAcct = sanitizeAccountCurrency(accountCurrency);
  return `SELECT COUNT(*) AS total,
  SUM(CASE WHEN ${convCase} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
  SUM(CASE WHEN status = 'approved' AND conversion_type = 'rebill' THEN 1 ELSE 0 END) AS rebills,
  COALESCE(SUM(CASE WHEN ${revCase} THEN COALESCE(revenue_account, revenue) ELSE 0 END), 0) AS revenue,
  COALESCE(SUM(CASE WHEN ${revCase} THEN COALESCE(payout_account, payout) ELSE 0 END), 0) AS payout,
  COALESCE(SUM(CASE WHEN ${revCase} AND revenue_account IS NULL AND UPPER(TRIM(COALESCE(currency, ''))) != '' AND UPPER(TRIM(COALESCE(currency, ''))) != UPPER(TRIM(COALESCE(NULLIF(account_currency, ''), '${safeAcct}'))) THEN 1 ELSE 0 END), 0) AS unconverted_count
FROM conversions WHERE created_at >= ?${withUntil ? " AND created_at < ?" : ""}${withCampaign ? " AND campaign_id = ?" : ""}`;
}

async function queryD1OnlySummary(
  env: Env,
  params: { since: string; until?: string; campaignId?: string },
  zoneSpend: number,
  effectiveTypes: MetricConversionType[] | undefined,
  accountCurrency: string,
): Promise<StatsSummaryPayload> {
  const sql = buildD1SummarySql(effectiveTypes, Boolean(params.until), accountCurrency, Boolean(params.campaignId));
  const bindings = [
    params.since,
    ...(params.until ? [params.until] : []),
    ...(params.campaignId ? [params.campaignId] : []),
  ];
  const [conv, currencyRows] = await Promise.all([
    queryOne<D1ConversionSummaryRow>(env.DB, sql, bindings),
    queryConversionCurrencies(env.DB, params.since, params.until, params.campaignId, effectiveTypes),
  ]);
  const revenue = asNum(conv?.revenue);
  const unconvertedCount = Math.max(0, Math.trunc(asNum(conv?.unconverted_count)));
  const profit = roundV1Money(revenue - zoneSpend);
  return {
    ok: true,
    since: params.since,
    ...(params.until ? { until: params.until } : {}),
    ...(params.campaignId ? { campaignId: params.campaignId } : {}),
    clicks: 0,
    uniques: 0,
    conversions: asNum(conv?.conversions),
    rejected: asNum(conv?.rejected),
    rebills: asNum(conv?.rebills),
    cost: zoneSpend,
    revenue,
    payout: asNum(conv?.payout),
    profit,
    roi: zoneSpend > 0 ? Math.round((profit / zoneSpend) * 10000) / 10000 : 0,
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
  return { ...summary, cost: zoneSpend, profit, roi: Math.round((profit / zoneSpend) * 10000) / 10000 };
}

function buildZoneUpsertStatementsForDb(
  db: DbLike,
  input: V1CostIngestInput,
  mappedRows: readonly V1MappedCostRow[],
): D1PreparedStatement[] {
  const nowIso = new Date().toISOString();
  const sql = `INSERT INTO zone_account_conv_hourly
    (hour_utc, platform, account_id, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue, currency, updated_at)
   VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(hour_utc, platform, account_id, campaign_id, zone_id) DO UPDATE SET
     clicks = excluded.clicks, conversions = excluded.conversions, spend = excluded.spend,
     revenue = excluded.revenue, currency = excluded.currency, updated_at = excluded.updated_at`;
  return mappedRows.map(({ row, campaignId }) =>
    prepareStmt(db, sql, [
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
    ]),
  );
}

function createDefaultAnalyticsPort(env: Env): V1AnalyticsPort {
  return {
    async queryAnalytics(params) {
      const runtime = env.DOMAIN_CONFIG_CACHE ? await loadRuntimeSettings(env) : undefined;
      const accountCurrency = sanitizeAccountCurrency(runtime?.main?.currency ?? "USD");
      const effectiveTypes = runtime?.conversionTypes;
      const { mappedSpend: zoneSpend, foreignSpendRows } = await queryZoneAccountSpend(env.DB, params, accountCurrency);
      const hasAnalyticsSql = Boolean(
        env.ANALYTICS_SQL && typeof (env.ANALYTICS_SQL as { query?: unknown }).query === "function",
      );
      const summary = hasAnalyticsSql
        ? mergeZoneSpendIntoSummary(
            await loadStatsSummary(env, params, { conversionTypes: effectiveTypes, accountCurrency }),
            zoneSpend,
          )
        : await queryD1OnlySummary(env, params, zoneSpend, effectiveTypes, accountCurrency);
      const dims = params.dims && params.dims.length > 0 ? [...params.dims] : [];
      const rows =
        dims.length > 0
          ? ((await queryGroupedConversions(
              env.DB,
              dims,
              params.since,
              params.campaignId ? { campaignId: params.campaignId } : undefined,
              params.until,
              effectiveTypes,
            )) ?? [])
          : [];
      const mappedSpend = zoneSpend > 0 ? zoneSpend : Math.max(0, summary.cost);
      // Phase 1 baseline: unmappedSpend ledger persistence lands in Phase 2; analytics/query currently
      // exposes mappedSpend from zone_account_conv_hourly (or summary.cost) with unmappedSpend = 0.
      return { summary, rows, mappedSpend, unmappedSpend: 0, foreignSpendRows };
    },
  };
}

function createDefaultCostIngestPort(db: DbLike): V1CostIngestPort {
  const port: V1CostIngestPort = {
    async lookupCampaignBindings(platform, accountId, externalIds) {
      const uniqueIds = Array.from(new Set(externalIds));
      if (uniqueIds.length === 0) return new Map();
      const rows = await chunkedInQuery<BindingRow>(
        db,
        (placeholders) =>
          `SELECT external_id, internal_id FROM external_bindings
           WHERE external_id IN (${placeholders}) AND platform = ? AND account_id = ?
             AND entity_type = 'campaign' AND status = 'active'`,
        uniqueIds,
        [platform, accountId],
      );
      return new Map(rows.map((r) => [r.external_id, r.internal_id]));
    },

    buildZoneUpsertStatements(input, mappedRows) {
      return buildZoneUpsertStatementsForDb(db, input, mappedRows);
    },

    ingestIdempotent({ headers, route, input, onPlanComplete }) {
      return executeIdempotentWrite<V1CostIngestData>(db, {
        headers,
        method: "POST",
        path: route,
        payload: input,
        plan: async () => {
          const planStart = performance.now();
          const bindings = await port.lookupCampaignBindings(
            input.platform,
            input.accountId,
            input.rows.map((r) => r.externalCampaignId),
          );
          const split = splitMappedCostRows(input, bindings);
          const statements = headers.dryRun ? [] : port.buildZoneUpsertStatements(input, split.mapped);
          onPlanComplete?.(roundV1Ms(performance.now() - planStart));
          return {
            statusCode: 200,
            responseBody: buildCostIngestData(split, false),
            statements,
            revisions: [
              {
                entityType: "cost_ingest",
                entityId: `${input.platform}:${input.accountId}`,
                action: "ingest_costs",
                before: null,
                after: buildCostIngestRevisionAfter(split),
                actorTrace: headers.actorTrace,
                idempotencyKey: headers.idempotencyKey,
              },
            ],
          };
        },
        dryRunBody: (planned) => ({ ...planned.responseBody, dryRun: true }),
      });
    },
  };
  return port;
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
         WHERE actor_trace = ? OR (length(actor_trace) > ? AND substr(actor_trace, -?) = ?)
         ORDER BY created_at DESC, id DESC LIMIT ?`,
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
    emdashBridge: createDefaultEmdashBridgePort(env),
  };
}
