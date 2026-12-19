/**
 * adapters/meta.ts —— #1193 F2 Meta Marketing API（Graph Insights）只读成本适配器（campaign × day）。
 *
 * 契约来源（2026-12-17 核对官方文档，未用真实凭据调用）：
 * - 报表：`GET https://graph.facebook.com/{apiVersion}/act_{ad_account_id}/insights`
 *   `level=campaign&time_increment=1&fields=campaign_id,campaign_name,date_start,date_stop,clicks,impressions,
 *   spend,account_currency,actions&time_range={"since":"YYYY-MM-DD","until":"YYYY-MM-DD"}&limit=500`
 *   响应 `{data:[...], paging:{cursors:{after}, next}}`；`next` URL 含 access_token，绝不原样跟随，
 *   只用 `after` 游标 + 自建 URL 翻页（防 token 进日志/被外部 URL 诱导）。
 *   https://developers.facebook.com/docs/marketing-api/insights/
 * - 鉴权：`Authorization: Bearer <access_token>`（不把 token 放查询串）；缺省 `META_ACCESS_TOKEN`。
 *   `authMode=oauth` 时 401 或 Graph error.code 190/102 用
 *   `POST /oauth/access_token`（`application/x-www-form-urlencoded` body 携带 grant_type / client_id / client_secret / fb_exchange_token，避免凭证出现在 URL 查询串与日志中）
 *   单次换取长期 token 后重试（app id/secret 取 META_APP_ID / META_APP_SECRET）。
 * - 币种：行级 `account_currency` 优先于配置 currency。
 * - 转换数：优先行内 `conversions`；否则按 actions 中第一个匹配 purchase → lead → complete_registration →
 *   add_to_cart → initiate_checkout 的 action 取 value（best-effort，不参与成本账本）。
 * - `advertiserId` 接受 `act_<digits>` 或纯数字，统一归一为 `act_<digits>`；`apiVersion` 缺省 v23.0。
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

const DEFAULT_META_BASE = "https://graph.facebook.com";
const DEFAULT_META_API_VERSION = "v23.0";
const PAGE_LIMIT = 500;
const META_FIELDS = [
  "campaign_id",
  "campaign_name",
  "date_start",
  "date_stop",
  "clicks",
  "impressions",
  "spend",
  "account_currency",
  "actions",
].join(",");
const CONVERSION_ACTION_PRIORITY = ["purchase", "lead", "complete_registration", "add_to_cart", "initiate_checkout"];

const META_ROW_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id"],
  campaignName: ["campaign_name"],
  date: ["date_start"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  spend: ["spend"],
  conversions: ["conversions"],
  currency: ["account_currency", "currency"],
};

interface MetaSession {
  base: string;
  adAccountId: string;
  apiVersion: string;
  token: string;
  oauth: boolean;
}

interface MetaSessionWithLimits extends MetaSession {
  currency: string;
  maxRows: number;
}

function metaBase(cfg: TrafficSourceConnectorConfig): string {
  return (cfg.baseUrl || DEFAULT_META_BASE).replace(/\/$/, "");
}

/** 归一 Meta 广告账户 ID：接受 `act_123` 或 `123`，输出 `act_123`。 */
export function normalizeMetaAdAccountId(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error("meta advertiserId (ad account id) not configured");
  const digits = value.replace(/^act_/, "");
  if (!/^\d{1,32}$/.test(digits)) throw new Error("meta advertiserId must be an ad account id (act_<digits>)");
  return `act_${digits}`;
}

function isMetaAuthFailure(status: number, body: string): boolean {
  if (status === 401) return true;
  if (status !== 400 && status !== 403) return false;
  try {
    const parsed = JSON.parse(body) as unknown;
    const error = isJsonRecord(parsed) && isJsonRecord(parsed.error) ? parsed.error : null;
    return error?.code === 190 || error?.code === 102;
  } catch {
    return false;
  }
}

async function exchangeMetaToken(
  session: MetaSession,
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
): Promise<string> {
  const appId = ctx.resolveSecret(cfg.usernameRef || "META_APP_ID");
  const appSecret = ctx.resolveSecret(cfg.passwordRef || "META_APP_SECRET");
  if (!appId || !appSecret) throw new Error("meta oauth refresh requires app id and app secret");
  const body = buildQuery({
    grant_type: "fb_exchange_token",
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: session.token,
  });
  const res = await requestWithRetry(
    ctx,
    () => ({
      url: `${session.base}/oauth/access_token`,
      init: {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
      },
    }),
    { label: "meta auth" },
  );
  const parsed = parseJsonBody(res.body, "meta auth");
  const next = isJsonRecord(parsed) ? String(parsed.access_token ?? "").trim() : "";
  if (!next) throw new Error("meta auth returned empty token");
  return next;
}

async function resolveMetaSession(cfg: TrafficSourceConnectorConfig, ctx: SourceFetchContext): Promise<MetaSession> {
  const adAccountId = normalizeMetaAdAccountId(cfg.advertiserId || "");
  const token = ctx.resolveSecret(cfg.secretRef || "META_ACCESS_TOKEN");
  if (!token) throw new Error("meta access token not configured");
  const oauth = cfg.authMode === "oauth";
  if (
    oauth &&
    (!ctx.resolveSecret(cfg.usernameRef || "META_APP_ID") || !ctx.resolveSecret(cfg.passwordRef || "META_APP_SECRET"))
  ) {
    throw new Error("meta oauth mode requires META_APP_ID and META_APP_SECRET");
  }
  return {
    base: metaBase(cfg),
    adAccountId,
    apiVersion: (cfg.apiVersion || DEFAULT_META_API_VERSION).trim(),
    token,
    oauth,
  };
}

/** 从行内 `conversions` 或 `actions` 取 best-effort 转换数（不参与成本账本）。 */
export function metaConversions(row: Record<string, unknown>): number {
  if (row.conversions !== undefined && row.conversions !== null && row.conversions !== "")
    return toNum(row.conversions);
  if (!Array.isArray(row.actions)) return 0;
  for (const wanted of CONVERSION_ACTION_PRIORITY) {
    const hit = row.actions.find((action) => isJsonRecord(action) && String(action.action_type ?? "").includes(wanted));
    if (isJsonRecord(hit)) return toNum(hit.value);
  }
  return 0;
}

function metaUrl(session: MetaSession, range: CostSyncRange, after: string): string {
  const query = buildQuery({
    level: "campaign",
    time_increment: 1,
    fields: META_FIELDS,
    time_range: JSON.stringify({ since: range.from, until: range.to }),
    limit: PAGE_LIMIT,
    after: after || undefined,
  });
  return `${session.base}/${encodeURIComponent(session.apiVersion)}/${session.adAccountId}/insights?${query}`;
}

async function fetchMetaPage(
  session: MetaSession,
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
  range: CostSyncRange,
  after: string,
): Promise<{ payload: unknown }> {
  const url = metaUrl(session, range, after);
  const refreshAuth = async () => {
    if (!session.oauth) return false;
    session.token = await exchangeMetaToken(session, cfg, ctx);
    return true;
  };
  const res = await requestWithRetry(
    ctx,
    () => ({
      url,
      init: { method: "GET", headers: { authorization: `Bearer ${session.token}`, accept: "application/json" } },
    }),
    { label: "meta insights", refreshAuth, isAuthFailure: isMetaAuthFailure },
  );
  return { payload: parseJsonBody(res.body, "meta insights") };
}

function metaNextCursor(payload: Record<string, unknown>): string {
  const paging = isJsonRecord(payload.paging) ? payload.paging : {};
  const cursors = isJsonRecord(paging.cursors) ? paging.cursors : {};
  return typeof cursors.after === "string" ? cursors.after : "";
}

function appendMetaRows(
  session: MetaSessionWithLimits,
  rows: unknown[],
  seen: Set<string>,
  out: SourceCostRecord[],
  range: CostSyncRange,
): number {
  let fresh = 0;
  for (const raw of rows) {
    if (!isJsonRecord(raw)) continue;
    const sig = `${String(raw.campaign_id ?? "")}|${String(raw.date_start ?? "")}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    const rec = normalizeCostRow(
      { ...raw, conversions: metaConversions(raw) },
      META_ROW_FIELDS,
      range.from,
      session.currency,
    );
    if (!rec) continue;
    fresh += 1;
    out.push(rec);
    if (out.length >= session.maxRows) break;
  }
  return fresh;
}

export function createMetaConnector(): TrafficSourceConnector {
  return {
    kind: "meta",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const base = await resolveMetaSession(cfg, ctx);
      const session: MetaSessionWithLimits = {
        ...base,
        currency: (cfg.currency || "USD").toUpperCase(),
        maxRows: ctx.maxRows,
      };
      const out: SourceCostRecord[] = [];
      const seen = new Set<string>();
      let after = "";
      for (let page = 1; page <= ADAPTER_MAX_PAGES && out.length < ctx.maxRows; page += 1) {
        const { payload } = await fetchMetaPage(session, cfg, ctx, safeRange, after);
        if (payload == null) break;
        if (!isJsonRecord(payload)) throw new Error("meta insights returned malformed payload");
        if (isJsonRecord(payload.error)) {
          throw new Error(`meta insights returned an error response (code ${String(payload.error.code ?? "unknown")})`);
        }
        const rows = Array.isArray(payload.data) ? payload.data : [];
        if (rows.length === 0) break;
        const fresh = appendMetaRows(session, rows, seen, out, safeRange);
        after = metaNextCursor(payload);
        if (fresh === 0 || !after) break;
      }
      return out;
    },
  };
}
