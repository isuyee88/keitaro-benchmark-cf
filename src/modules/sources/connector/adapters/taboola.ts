/**
 * adapters/taboola.ts —— #1193 F2 Taboola Backstage 只读成本适配器（campaign × day）。
 *
 * 契约来源（2026-12-17 核对官方文档，未用真实凭据调用）：
 * - OAuth2 client_credentials：`POST https://backstage.taboola.com/backstage/oauth/token`
 *   form body `client_id` / `client_secret` / `grant_type=client_credentials`；响应 `{access_token, token_type, expires_in}`，无 refresh_token。
 *   https://developers.taboola.com/backstage-api/reference/client-credentials-flow
 * - Campaign Summary Report：`GET /backstage/api/1.0/{account_id}/reports/campaign-summary/dimensions/campaign_day_breakdown
 *   ?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`，Bearer 鉴权；响应 `{results: [{date, campaign, campaign_name, clicks,
 *   impressions, spent, ...}], recordCount}`。`campaign_day_breakdown` 同时给出 campaign 与 date 维度（`day` 维度只有日汇总）。
 *   https://developers.taboola.com/backstage-api/reference/campaign-summary-report
 * - 分页：该报表未在官方文档声明 page/page_size；仅当 `recordCount` 大于本页已读行数时尝试 `page`/`page_size`
 *   （若平台忽略该参数，第二页返回重复行 → 适配器检测无新行后停止，不无限翻页）。
 *
 * 凭据：`usernameRef`=client_id（缺省 TABOOLA_CLIENT_ID）、`passwordRef`=client_secret（缺省 TABOOLA_CLIENT_SECRET）；
 * `authMode=token` 时用 `secretRef` 的 access token（缺省 TABOOLA_ACCESS_TOKEN）。401 时用 client 凭据单次换新 token。
 */
import { extractArrayRows, normalizeCostRow, toNum, type RowFieldMapping } from "../normalize";
import { assertIsoDateRange } from "./date-range";
import { ADAPTER_MAX_PAGES, buildQuery, isJsonRecord, parseJsonBody, requestWithRetry } from "./http";
import type {
  CostSyncRange,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_TABOOLA_BASE = "https://backstage.taboola.com";
const TOKEN_PATH = "/backstage/oauth/token";
const REPORT_DIMENSION = "campaign_day_breakdown";
const PAGE_SIZE = 500;

const TABOOLA_FIELDS: RowFieldMapping = {
  campaignId: ["campaign", "campaign_id", "campaignId"],
  campaignName: ["campaign_name", "campaignName"],
  date: ["date", "day"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  spend: ["spent", "cost", "spend"],
  zoneId: ["site", "site_id", "site_name"],
  conversions: ["conversions", "conversion", "total_conversions"],
  currency: ["currency"],
};

interface TaboolaSession {
  base: string;
  accountId: string;
  currency: string;
  token: string;
  canRefresh: boolean;
  refresh: () => Promise<string>;
  maxRows: number;
}

function taboolaBase(cfg: TrafficSourceConnectorConfig): string {
  return (cfg.baseUrl || DEFAULT_TABOOLA_BASE).replace(/\/$/, "");
}

async function fetchClientCredentialsToken(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
  base: string,
): Promise<string> {
  const clientId = ctx.resolveSecret(cfg.usernameRef || "TABOOLA_CLIENT_ID");
  const clientSecret = ctx.resolveSecret(cfg.passwordRef || "TABOOLA_CLIENT_SECRET");
  if (!clientId || !clientSecret) throw new Error("taboola client credentials not configured");
  const res = await requestWithRetry(
    ctx,
    () => ({
      url: `${base}${TOKEN_PATH}`,
      init: {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: buildQuery({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
      },
    }),
    { label: "taboola auth" },
  );
  const parsed = parseJsonBody(res.body, "taboola auth");
  const token = isJsonRecord(parsed) ? String(parsed.access_token ?? "").trim() : "";
  if (!token) throw new Error("taboola auth returned empty token");
  return token;
}

async function resolveTaboolaSession(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
): Promise<TaboolaSession> {
  const accountId = (cfg.accountId || "").trim();
  if (!accountId) throw new Error("taboola accountId not configured");
  const base = taboolaBase(cfg);
  const clientId = ctx.resolveSecret(cfg.usernameRef || "TABOOLA_CLIENT_ID");
  const clientSecret = ctx.resolveSecret(cfg.passwordRef || "TABOOLA_CLIENT_SECRET");
  const canRefresh = Boolean(clientId && clientSecret);
  const refresh = () => fetchClientCredentialsToken(cfg, ctx, base);
  const token = cfg.authMode === "token" ? ctx.resolveSecret(cfg.secretRef || "TABOOLA_ACCESS_TOKEN") : await refresh();
  if (!token) throw new Error("taboola access token not configured");
  return {
    base,
    accountId,
    currency: (cfg.currency || "USD").toUpperCase(),
    token,
    canRefresh,
    refresh,
    maxRows: ctx.maxRows,
  };
}

function taboolaUrl(session: TaboolaSession, range: CostSyncRange, page: number): string {
  const query = buildQuery({
    start_date: range.from,
    end_date: range.to,
    // Send the same paging contract on page 1 too: a page-2-only `page_size` could otherwise
    // shift the offset (rows silently skipped) if the platform honours it with a different default.
    page,
    page_size: PAGE_SIZE,
  });
  return `${session.base}/backstage/api/1.0/${encodeURIComponent(session.accountId)}/reports/campaign-summary/dimensions/${REPORT_DIMENSION}?${query}`;
}

async function fetchTaboolaPage(
  session: TaboolaSession,
  ctx: SourceFetchContext,
  range: CostSyncRange,
  page: number,
): Promise<{ payload: unknown }> {
  const url = taboolaUrl(session, range, page);
  const refreshAuth = async () => {
    if (!session.canRefresh) return false;
    session.token = await session.refresh();
    return true;
  };
  const res = await requestWithRetry(
    ctx,
    () => ({
      url,
      init: { method: "GET", headers: { authorization: `Bearer ${session.token}`, accept: "application/json" } },
    }),
    { label: "taboola report", refreshAuth },
  );
  return { payload: parseJsonBody(res.body, "taboola report") };
}

function mergeTaboolaPage(
  session: TaboolaSession,
  payload: unknown,
  seen: Set<string>,
  out: SourceCostRecord[],
  range: CostSyncRange,
): { fresh: number; recordCount: number } | null {
  if (payload == null) return null;
  const rows = extractArrayRows(payload, ["results", "data", "rows"]);
  if (rows.length === 0) return null;
  let fresh = 0;
  for (const row of rows) {
    const sig = `${String(row.campaign ?? row.campaign_id ?? "")}|${String(row.date ?? "")}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    fresh += 1;
    const rec = normalizeCostRow(row, TABOOLA_FIELDS, range.from, session.currency);
    if (!rec) continue;
    out.push(rec);
    if (out.length >= session.maxRows) break;
  }
  const recordCount = isJsonRecord(payload) ? toNum(payload.recordCount ?? payload.record_count) : 0;
  return { fresh, recordCount };
}

export function createTaboolaConnector(): TrafficSourceConnector {
  return {
    kind: "taboola",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const session = await resolveTaboolaSession(cfg, ctx);
      const out: SourceCostRecord[] = [];
      const seen = new Set<string>();
      let rawSeen = 0;
      for (let page = 1; page <= ADAPTER_MAX_PAGES && out.length < ctx.maxRows; page += 1) {
        const { payload } = await fetchTaboolaPage(session, ctx, safeRange, page);
        const merged = mergeTaboolaPage(session, payload, seen, out, safeRange);
        if (!merged) break;
        rawSeen += merged.fresh;
        if (merged.fresh === 0 || !merged.recordCount || rawSeen >= merged.recordCount) break;
      }
      return out;
    },
  };
}
