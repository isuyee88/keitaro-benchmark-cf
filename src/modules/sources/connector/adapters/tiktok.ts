/**
 * adapters/tiktok.ts —— #1193 F2 TikTok Marketing API 只读成本适配器（campaign × day）。
 *
 * 契约来源（2026-12-17 核对官方文档 / 官方 SDK，未用真实凭据调用）：
 * - 报表：`GET https://business-api.tiktok.com/open_api/{apiVersion}/report/integrated/get/`
 *   `advertiser_id`、`report_type=BASIC`、`data_level=AUCTION_CAMPAIGN`、
 *   `dimensions=["campaign_id","stat_time_day"]`、`metrics=["spend","clicks","impressions","conversion"]`、
 *   `start_date=YYYY-MM-DD`、`end_date=YYYY-MM-DD`、`page`、`page_size=1000`。
 *   响应 `{code:0, message:"OK", data:{list:[{dimensions:{campaign_id,stat_time_day}, metrics:{spend,clicks,
 *   impressions,conversion}}], page_info:{page, page_size, total_number, total_page}}}`。
 *   https://github.com/tiktok/tiktok-business-api-sdk （ReportingApi.reportIntegratedGet）
 * - `stat_time_day` 维度单次查询最多 30 天 → 适配器按 30 天分段；按 `total_page` 翻页（上限 ADAPTER_MAX_PAGES）。
 * - 鉴权：`Access-Token: <token>` 请求头（非 Authorization Bearer）；缺省 `TIKTOK_ACCESS_TOKEN`。
 *   `authMode=oauth` 时 401 / 平台鉴权码（40100–40105）用 refresh_token 单次换 access token：
 *   `POST /open_api/{apiVersion}/oauth2/access_token/` JSON `{app_id, secret, refresh_token}`；
 *   app id/secret/refresh 取 `TIKTOK_APP_ID` / `TIKTOK_APP_SECRET` / `TIKTOK_REFRESH_TOKEN`。
 *   官方 SDK 仅展示 auth_code 换 token；refresh_token 换 token 的同端点参数为行业通行假设（需真实凭据验收）。
 * - 单位：metrics 的 spend 为账户币种（TikTok 未在行内返回币种，使用配置 currency）。
 */
import { normalizeCostRow, toNum, type RowFieldMapping } from "../normalize";
import { assertIsoDateRange, chunkDateRange } from "./date-range";
import { ADAPTER_MAX_PAGES, buildQuery, isJsonRecord, parseJsonBody, requestWithRetry } from "./http";
import type {
  CostSyncRange,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_TIKTOK_BASE = "https://business-api.tiktok.com";
const DEFAULT_TIKTOK_API_VERSION = "v1.3";
const PAGE_SIZE = 1000;
const MAX_RANGE_DAYS = 30;
const TIKTOK_DIMENSIONS = ["campaign_id", "stat_time_day"];
const TIKTOK_METRICS = ["spend", "clicks", "impressions", "conversion"];
/** TikTok 鉴权类业务码（HTTP 200 + code 非 0）；40100–40105 视为可尝试 refresh 的鉴权失败。 */
const TIKTOK_AUTH_CODES = new Set([40100, 40101, 40102, 40103, 40104, 40105]);

const TIKTOK_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id"],
  campaignName: ["campaign_name"],
  date: ["stat_time_day", "date"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  spend: ["spend"],
  conversions: ["conversions", "conversion"],
  currency: ["currency"],
};

interface TikTokSession {
  base: string;
  apiVersion: string;
  advertiserId: string;
  token: string;
  refresh: () => Promise<string>;
  canRefresh: boolean;
  currency: string;
  maxRows: number;
}

function tiktokBase(cfg: TrafficSourceConnectorConfig): string {
  return (cfg.baseUrl || DEFAULT_TIKTOK_BASE).replace(/\/$/, "");
}

function tiktokAuthCode(status: number, body: string): number {
  if (status === 401) return 401;
  try {
    const parsed = JSON.parse(body) as unknown;
    return isJsonRecord(parsed) ? toNum(parsed.code) : 0;
  } catch {
    return 0;
  }
}

function isTikTokAuthFailure(status: number, body: string): boolean {
  const code = tiktokAuthCode(status, body);
  return code === 401 || TIKTOK_AUTH_CODES.has(code);
}

async function refreshTikTokToken(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
  base: string,
  apiVersion: string,
): Promise<string> {
  const creds = tiktokOAuthCreds(cfg, ctx);
  if (!creds) throw new Error("tiktok oauth refresh requires app id, app secret and refresh token");
  const res = await requestWithRetry(
    ctx,
    () => ({
      url: `${base}/open_api/${encodeURIComponent(apiVersion)}/oauth2/access_token/`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ app_id: creds.appId, secret: creds.secret, refresh_token: creds.refreshToken }),
      },
    }),
    { label: "tiktok auth" },
  );
  const parsed = parseJsonBody(res.body, "tiktok auth");
  const data = isJsonRecord(parsed) && isJsonRecord(parsed.data) ? parsed.data : {};
  const token = String(data.access_token ?? "").trim();
  if (!token) throw new Error("tiktok auth returned empty token");
  return token;
}

interface TikTokOAuthCreds {
  appId: string;
  secret: string;
  refreshToken: string;
}

function tiktokOAuthCreds(cfg: TrafficSourceConnectorConfig, ctx: SourceFetchContext): TikTokOAuthCreds | null {
  const appId = ctx.resolveSecret(cfg.usernameRef || "TIKTOK_APP_ID")?.trim() ?? "";
  const secret = ctx.resolveSecret(cfg.passwordRef || "TIKTOK_APP_SECRET")?.trim() ?? "";
  const refreshToken = ctx.resolveSecret(cfg.refreshTokenRef || "TIKTOK_REFRESH_TOKEN")?.trim() ?? "";
  if (!appId || !secret || !refreshToken) return null;
  return { appId, secret, refreshToken };
}

async function resolveTikTokSession(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
): Promise<TikTokSession> {
  const advertiserId = (cfg.advertiserId || "").trim();
  if (!advertiserId) throw new Error("tiktok advertiserId not configured");
  const base = tiktokBase(cfg);
  const apiVersion = (cfg.apiVersion || DEFAULT_TIKTOK_API_VERSION).trim();
  const oauth = cfg.authMode === "oauth";
  const refresh = () => refreshTikTokToken(cfg, ctx, base, apiVersion);
  if (oauth && !tiktokOAuthCreds(cfg, ctx)) {
    throw new Error("tiktok oauth mode requires TIKTOK_APP_ID, TIKTOK_APP_SECRET and TIKTOK_REFRESH_TOKEN");
  }
  let token = ctx.resolveSecret(cfg.secretRef || "TIKTOK_ACCESS_TOKEN") || "";
  if (!token && oauth) token = await refresh();
  if (!token) throw new Error("tiktok access token not configured");
  return {
    base,
    apiVersion,
    advertiserId,
    token,
    refresh,
    canRefresh: oauth,
    currency: (cfg.currency || "USD").toUpperCase(),
    maxRows: ctx.maxRows,
  };
}

/** 把 `{dimensions:{...}, metrics:{...}}` 拍平为 normalizeCostRow 行（conversion 单数 → conversions）。 */
export function flattenTikTokRow(row: Record<string, unknown>): Record<string, unknown> {
  const dimensions = isJsonRecord(row.dimensions) ? row.dimensions : {};
  const metrics = isJsonRecord(row.metrics) ? row.metrics : {};
  return {
    campaign_id: dimensions.campaign_id ?? row.campaign_id,
    campaign_name: dimensions.campaign_name ?? row.campaign_name,
    stat_time_day: dimensions.stat_time_day ?? row.stat_time_day,
    clicks: metrics.clicks ?? row.clicks,
    impressions: metrics.impressions ?? row.impressions,
    spend: metrics.spend ?? row.spend,
    conversion: metrics.conversion ?? metrics.conversions ?? row.conversion,
    currency: metrics.currency ?? row.currency,
  };
}

function tiktokUrl(session: TikTokSession, range: CostSyncRange, page: number): string {
  const query = buildQuery({
    advertiser_id: session.advertiserId,
    report_type: "BASIC",
    data_level: "AUCTION_CAMPAIGN",
    dimensions: JSON.stringify(TIKTOK_DIMENSIONS),
    metrics: JSON.stringify(TIKTOK_METRICS),
    start_date: range.from,
    end_date: range.to,
    page,
    page_size: PAGE_SIZE,
  });
  return `${session.base}/open_api/${encodeURIComponent(session.apiVersion)}/report/integrated/get/?${query}`;
}

async function fetchTikTokPage(
  session: TikTokSession,
  ctx: SourceFetchContext,
  range: CostSyncRange,
  page: number,
): Promise<unknown> {
  const url = tiktokUrl(session, range, page);
  const refreshAuth = async () => {
    if (!session.canRefresh) return false;
    session.token = await session.refresh();
    return true;
  };
  const res = await requestWithRetry(
    ctx,
    () => ({
      url,
      init: { method: "GET", headers: { "Access-Token": session.token, accept: "application/json" } },
    }),
    { label: "tiktok report", refreshAuth, isAuthFailure: isTikTokAuthFailure },
  );
  return parseJsonBody(res.body, "tiktok report");
}

function appendTikTokRows(
  session: TikTokSession,
  rows: unknown[],
  seen: Set<string>,
  out: SourceCostRecord[],
  range: CostSyncRange,
): number {
  let fresh = 0;
  for (const raw of rows) {
    if (!isJsonRecord(raw)) continue;
    const row = flattenTikTokRow(raw);
    const sig = `${String(row.campaign_id ?? "")}|${String(row.stat_time_day ?? "")}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    const rec = normalizeCostRow(row, TIKTOK_FIELDS, range.from, session.currency);
    if (!rec) continue;
    fresh += 1;
    out.push(rec);
    if (out.length >= session.maxRows) break;
  }
  return fresh;
}

async function fetchTikTokWindow(
  session: TikTokSession,
  ctx: SourceFetchContext,
  window: CostSyncRange,
  seen: Set<string>,
  out: SourceCostRecord[],
): Promise<void> {
  for (let page = 1; page <= ADAPTER_MAX_PAGES && out.length < session.maxRows; page += 1) {
    const payload = await fetchTikTokPage(session, ctx, window, page);
    if (payload == null) return;
    if (!isJsonRecord(payload)) throw new Error("tiktok report returned malformed payload");
    const code = toNum(payload.code);
    if (code !== 0) throw new Error(`tiktok report returned an error response (code ${code})`);
    const data = isJsonRecord(payload.data) ? payload.data : {};
    const rows = Array.isArray(data.list) ? data.list : [];
    if (rows.length === 0) return;
    const fresh = appendTikTokRows(session, rows, seen, out, window);
    const pageInfo = isJsonRecord(data.page_info) ? data.page_info : {};
    const totalPage = toNum(pageInfo.total_page);
    // 官方返回 total_page 时以它为准；缺失时退回 page_size 判断。
    const reachedEnd = totalPage > 0 ? page >= totalPage : rows.length < PAGE_SIZE;
    if (fresh === 0 || reachedEnd) return;
  }
}

export function createTikTokConnector(): TrafficSourceConnector {
  return {
    kind: "tiktok",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const session = await resolveTikTokSession(cfg, ctx);
      const out: SourceCostRecord[] = [];
      const seen = new Set<string>();
      for (const window of chunkDateRange(safeRange, MAX_RANGE_DAYS)) {
        await fetchTikTokWindow(session, ctx, window, seen, out);
        if (out.length >= ctx.maxRows) break;
      }
      return out;
    },
  };
}
