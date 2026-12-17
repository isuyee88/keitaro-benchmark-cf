/**
 * adapters/outbrain.ts —— #1193 F2 Outbrain Amplify API 只读成本适配器（campaign × day）。
 *
 * 契约来源（2026-12-17 核对官方文档，未用真实凭据调用）：
 * - 鉴权：`OB-TOKEN-V1: <token>` 请求头；token 有效期 30 天。可通过
 *   `GET https://api.outbrain.com/amplify/v0.1/login` + Basic 用户名/密码换取新 token
 *   （登录接口限 2 次/小时，故仅在缺 token 或 401 时调用一次）。
 *   https://developer.outbrain.com/docs/amplify/api/authentication/
 * - 报表：`GET /reports/marketers/{marketerId}/campaigns/periodic?from=YYYY-MM-DD&to=YYYY-MM-DD&breakdown=daily&limit=500&offset=0`
 *   响应 `{campaignResults: [{campaignId, results: [{metadata:{fromDate,id}, metrics:{clicks, impressions,
 *   spend:{amount,currency}, conversions, totalConversions}}]}], totalCampaigns}`。
 *   所有报表响应通常带 `{results,totalResults,summary}`，本端点按官方 "Periodic by campaign" 特殊结构解析。
 *   https://developer.outbrain.com/docs/amplify/api/performance-reporting/
 * - 分页：按 campaign 的 offset/limit（max 500）；每 campaign 的每日明细受同一 limit 约束（≤500 天/段），
 *   超过 500 天的窗口未做嵌套分页（见 docs/source-cost-adapters.md 已知限制）。
 * - 历史上限：性能报表仅保留 3 年（官方限制）；单次请求无窗口长度声明。
 */
import { normalizeCostRow, toNum, type RowFieldMapping } from "../normalize";
import { assertIsoDateRange } from "./date-range";
import { ADAPTER_MAX_PAGES, buildQuery, isJsonRecord, parseJsonBody, requestWithRetry } from "./http";
import type {
  CostSyncRange,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_OUTBRAIN_BASE = "https://api.outbrain.com/amplify/v0.1";
const PAGE_LIMIT = 500;

const OUTBRAIN_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id"],
  campaignName: ["campaign_name"],
  date: ["date"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  spend: ["spend"],
  conversions: ["conversions"],
  currency: ["currency"],
};

interface OutbrainSession {
  base: string;
  marketerId: string;
  token: string;
  canLogin: boolean;
  login: () => Promise<string>;
  currency: string;
  maxRows: number;
}

function outbrainBase(cfg: TrafficSourceConnectorConfig): string {
  return (cfg.baseUrl || DEFAULT_OUTBRAIN_BASE).replace(/\/$/, "");
}

function basicAuthHeader(user: string, password: string): string {
  const bytes = new TextEncoder().encode(`${user}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

/** Outbrain /login 返回 token 纯文本、JSON 字符串或 `{token}`，一并兼容。 */
export function parseOutbrainToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === "string") return parsed.trim();
    if (isJsonRecord(parsed)) return String(parsed.token ?? parsed.access_token ?? "").trim();
  } catch {
    // 非 JSON 时按纯文本 token 处理
  }
  return trimmed.replace(/^["']|["']$/g, "");
}

async function loginOutbrain(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
  base: string,
): Promise<string> {
  const user = ctx.resolveSecret(cfg.usernameRef || "OUTBRAIN_USER");
  const password = ctx.resolveSecret(cfg.passwordRef || "OUTBRAIN_PASSWORD");
  if (!user || !password) throw new Error("outbrain credentials not configured");
  const res = await requestWithRetry(
    ctx,
    () => ({
      url: `${base}/login`,
      init: { method: "GET", headers: { authorization: basicAuthHeader(user, password), accept: "application/json" } },
    }),
    { label: "outbrain auth" },
  );
  const token = parseOutbrainToken(res.body);
  if (!token) throw new Error("outbrain auth returned empty token");
  return token;
}

async function resolveOutbrainSession(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
): Promise<OutbrainSession> {
  const marketerId = (cfg.marketerId || "").trim();
  if (!marketerId) throw new Error("outbrain marketerId not configured");
  const base = outbrainBase(cfg);
  const user = ctx.resolveSecret(cfg.usernameRef || "OUTBRAIN_USER");
  const password = ctx.resolveSecret(cfg.passwordRef || "OUTBRAIN_PASSWORD");
  const canLogin = Boolean(user && password);
  const login = () => loginOutbrain(cfg, ctx, base);
  const existing = ctx.resolveSecret(cfg.secretRef || "OUTBRAIN_TOKEN");
  let token = cfg.authMode === "password" ? "" : existing || "";
  if (!token && canLogin) token = await login();
  if (!token) throw new Error("outbrain token not configured");
  return {
    base,
    marketerId,
    token,
    canLogin,
    login,
    currency: (cfg.currency || "USD").toUpperCase(),
    maxRows: ctx.maxRows,
  };
}

function toOutbrainRow(
  campaignId: unknown,
  result: Record<string, unknown>,
  fallbackDate: string,
): Record<string, unknown> {
  const metadata = isJsonRecord(result.metadata) ? result.metadata : {};
  const metrics = isJsonRecord(result.metrics) ? result.metrics : {};
  const money = isJsonRecord(metrics.spend) ? metrics.spend : {};
  return {
    campaign_id: campaignId,
    date: metadata.fromDate ?? metadata.id ?? fallbackDate,
    clicks: metrics.clicks,
    impressions: metrics.impressions,
    spend: money.amount ?? metrics.spend,
    currency: money.currency,
    conversions: metrics.conversions ?? metrics.totalConversions,
  };
}

/** 把 Periodic-by-campaign 的嵌套响应拍平为 normalizeCostRow 行。 */
export function flattenOutbrainPeriodic(payload: unknown, fallbackDate: string): Record<string, unknown>[] {
  if (!isJsonRecord(payload) || !Array.isArray(payload.campaignResults)) return [];
  const rows: Record<string, unknown>[] = [];
  for (const campaign of payload.campaignResults) {
    if (!isJsonRecord(campaign)) continue;
    const campaignId = campaign.campaignId ?? campaign.campaign_id ?? "";
    const results = Array.isArray(campaign.results) ? campaign.results : [];
    for (const result of results) {
      if (isJsonRecord(result)) rows.push(toOutbrainRow(campaignId, result, fallbackDate));
    }
  }
  return rows;
}

function outbrainUrl(session: OutbrainSession, range: CostSyncRange, offset: number): string {
  const query = buildQuery({
    from: range.from,
    to: range.to,
    breakdown: "daily",
    limit: PAGE_LIMIT,
    offset,
  });
  return `${session.base}/reports/marketers/${encodeURIComponent(session.marketerId)}/campaigns/periodic?${query}`;
}

async function fetchOutbrainPage(
  session: OutbrainSession,
  ctx: SourceFetchContext,
  range: CostSyncRange,
  offset: number,
): Promise<unknown> {
  const url = outbrainUrl(session, range, offset);
  const refreshAuth = async () => {
    if (!session.canLogin) return false;
    session.token = await session.login();
    return true;
  };
  const res = await requestWithRetry(
    ctx,
    () => ({
      url,
      init: { method: "GET", headers: { "OB-TOKEN-V1": session.token, accept: "application/json" } },
    }),
    { label: "outbrain report", refreshAuth },
  );
  return parseJsonBody(res.body, "outbrain report");
}

interface OutbrainPageResult {
  campaigns: number;
  fresh: number;
  totalCampaigns: number;
}

function mergeOutbrainPage(
  session: OutbrainSession,
  payload: unknown,
  seen: Set<string>,
  out: SourceCostRecord[],
  range: CostSyncRange,
): OutbrainPageResult | null {
  if (payload == null) return null;
  const campaigns = isJsonRecord(payload) && Array.isArray(payload.campaignResults) ? payload.campaignResults : null;
  if (!campaigns) throw new Error("outbrain report returned malformed payload");
  if (campaigns.length === 0) return null;
  let fresh = 0;
  for (const row of flattenOutbrainPeriodic(payload, range.from)) {
    const sig = `${String(row.campaign_id)}|${String(row.date)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    const rec = normalizeCostRow(row, OUTBRAIN_FIELDS, range.from, session.currency);
    if (!rec) continue;
    fresh += 1;
    out.push(rec);
    if (out.length >= session.maxRows) break;
  }
  return {
    campaigns: campaigns.length,
    fresh,
    totalCampaigns: toNum((payload as Record<string, unknown>).totalCampaigns),
  };
}

export function createOutbrainConnector(): TrafficSourceConnector {
  return {
    kind: "outbrain",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const session = await resolveOutbrainSession(cfg, ctx);
      const out: SourceCostRecord[] = [];
      const seen = new Set<string>();
      let offset = 0;
      for (let page = 1; page <= ADAPTER_MAX_PAGES && out.length < ctx.maxRows; page += 1) {
        const payload = await fetchOutbrainPage(session, ctx, safeRange, offset);
        const merged = mergeOutbrainPage(session, payload, seen, out, safeRange);
        if (!merged) break;
        offset += PAGE_LIMIT;
        if (merged.fresh === 0 || merged.campaigns < PAGE_LIMIT) break;
        if (merged.totalCampaigns > 0 && offset >= merged.totalCampaigns) break;
      }
      return out;
    },
  };
}
