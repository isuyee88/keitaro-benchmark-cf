/**
 * adapters/mgid.ts —— #1193 F2 MGID v1 只读成本适配器（granular statistics reports）。
 *
 * 契约来源（2026-12-17 核对官方文档，未用真实凭据调用）：
 * - 鉴权：MGID 控制台生成的 32 位静态 token，`Authorization: Bearer <token>`；无 OAuth 刷新流程。
 *   https://help.mgid.com/api-advertisers （Identification / REST API answer）
 * - 报表：`GET /v1/goodhits/clients/{client_id}/statistics-reports`
 *   `filters[dateRange][dateFrom]=YYYY-MM-DDT00:00:00.000Z`、`filters[dateRange][dateTo]=YYYY-MM-DDT23:59:59.999Z`、
 *   `metrics[]=clicks|impressions|spent`、`dimensions[]=day|campaignId|source`、`limit`（max 1000）、`offset`。
 *   响应 `{data: [{day, campaignId, source, clicks, impressions, spent: {amount, currency}}], count, limit, offset}`；
 *   单次查询区间上限 90 天 → 适配器按 90 天分段。
 * - 假设：`day` 维度返回 YYYY-MM-DD；若平台实际返回月内日号（如 15），该行日期回落到窗口起始日（不猜年月）。
 *   `source` 维度映射为 zoneId（对应 #952 的 zone 级成本归因；`campaignName` 因最多 3 维未同时请求）。
 * - 401 不刷新（静态 token），直接抛鉴权错误。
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

const DEFAULT_MGID_BASE = "https://api.mgid.com";
const PAGE_LIMIT = 1000;
const MAX_RANGE_DAYS = 90;
const MGID_DIMENSIONS = ["day", "campaignId", "source"] as const;
const MGID_METRICS = ["clicks", "impressions", "spent"] as const;

const MGID_FIELDS: RowFieldMapping = {
  campaignId: ["campaignId", "campaign_id"],
  campaignName: ["campaignName", "campaign_name"],
  date: ["date", "day"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  spend: ["spend", "spent"],
  zoneId: ["source", "widgetId", "zone"],
  conversions: ["conversions", "conversionsBuy"],
  currency: ["currency"],
};

interface MgidSession {
  base: string;
  clientId: string;
  token: string;
  currency: string;
  maxRows: number;
  out: SourceCostRecord[];
  seen: Set<string>;
}

function mgidBase(cfg: TrafficSourceConnectorConfig): string {
  return (cfg.baseUrl || DEFAULT_MGID_BASE).replace(/\/$/, "");
}

/** 把 `spent:{amount,currency}` 扁平化为 normalizeCostRow 可消费的行；转换数取 conversionsBuy。 */
function flattenMgidRow(row: Record<string, unknown>): Record<string, unknown> {
  const rawSpent = row.spent ?? row.spend;
  const money = isJsonRecord(rawSpent) ? rawSpent : null;
  return {
    ...row,
    spend: money ? money.amount : rawSpent,
    spent: money ? money.amount : rawSpent,
    currency: money ? money.currency : row.currency,
    conversions: row.conversions ?? row.conversionsBuy,
  };
}

function mgidUrl(session: MgidSession, window: CostSyncRange, offset: number): string {
  const query = buildQuery({
    "filters[dateRange][dateFrom]": `${window.from}T00:00:00.000Z`,
    "filters[dateRange][dateTo]": `${window.to}T23:59:59.999Z`,
    "metrics[]": MGID_METRICS,
    "dimensions[]": MGID_DIMENSIONS,
    limit: PAGE_LIMIT,
    offset,
  });
  return `${session.base}/v1/goodhits/clients/${encodeURIComponent(session.clientId)}/statistics-reports?${query}`;
}

function appendMgidRows(session: MgidSession, rows: unknown[], window: CostSyncRange): number {
  let fresh = 0;
  for (const raw of rows) {
    if (!isJsonRecord(raw)) continue;
    const row = flattenMgidRow(raw);
    const sig = `${String(row.campaignId ?? "")}|${String(row.source ?? "")}|${String(row.day ?? "")}`;
    if (session.seen.has(sig)) continue;
    session.seen.add(sig);
    const rec = normalizeCostRow(row, MGID_FIELDS, window.from, session.currency);
    if (!rec) continue;
    fresh += 1;
    session.out.push(rec);
    if (session.out.length >= session.maxRows) break;
  }
  return fresh;
}

async function fetchMgidWindow(session: MgidSession, ctx: SourceFetchContext, window: CostSyncRange): Promise<void> {
  let offset = 0;
  for (let page = 1; page <= ADAPTER_MAX_PAGES && session.out.length < session.maxRows; page += 1) {
    const url = mgidUrl(session, window, offset);
    const res = await requestWithRetry(
      ctx,
      () => ({
        url,
        init: { method: "GET", headers: { authorization: `Bearer ${session.token}`, accept: "application/json" } },
      }),
      { label: "mgid report" },
    );
    const payload = parseJsonBody(res.body, "mgid report");
    if (payload == null) return;
    if (!isJsonRecord(payload)) throw new Error("mgid report returned malformed payload");
    // 真实响应里 success 也可能带 `errors: null` 或 `errors: []`；只有非空错误才算失败。
    const errors = payload.errors;
    if (Array.isArray(errors) ? errors.length > 0 : errors != null && errors !== false) {
      throw new Error("mgid report returned an error response");
    }
    const rows = Array.isArray(payload.data) ? payload.data : [];
    if (rows.length === 0) return;
    const fresh = appendMgidRows(session, rows, window);
    const count = toNum(payload.count);
    offset += PAGE_LIMIT;
    if (fresh === 0 || rows.length < PAGE_LIMIT) return;
    if (count > 0 && offset >= count) return;
  }
}

export function createMgidConnector(): TrafficSourceConnector {
  return {
    kind: "mgid",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const clientId = (cfg.accountId || "").trim();
      if (!clientId) throw new Error("mgid accountId (client id) not configured");
      const token = ctx.resolveSecret(cfg.secretRef || "MGID_API_TOKEN");
      if (!token) throw new Error("mgid API token not configured");
      const session: MgidSession = {
        base: mgidBase(cfg),
        clientId,
        token,
        currency: (cfg.currency || "USD").toUpperCase(),
        maxRows: ctx.maxRows,
        out: [],
        seen: new Set(),
      };
      for (const window of chunkDateRange(safeRange, MAX_RANGE_DAYS)) {
        await fetchMgidWindow(session, ctx, window);
        if (session.out.length >= ctx.maxRows) break;
      }
      return session.out;
    },
  };
}
