/**
 * adapters/activerevenue.ts —— #951 ActiveRevenue (AdventureFeeds) 只读成本适配器。
 */
import { extractArrayRows, normalizeCostRow, toStr, type RowFieldMapping } from "../normalize";
import type {
  CostSyncRange,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_AR_BASE = "https://api.activerevenue.com";

const AR_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id", "campaignid", "campaign", "id"],
  campaignName: ["campaign_name", "campaignname", "name"],
  date: ["date", "day", "click_date"],
  clicks: ["clicks", "total_clicks", "visits"],
  impressions: ["impressions", "views"],
  spend: ["cost", "spend", "spent", "amount"],
  zoneId: ["subid", "zone_id", "zone", "source_id", "pub_id"],
};

function parseToken(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      return toStr(obj.token ?? obj.access_token ?? obj.key);
    } catch {
      return "";
    }
  }
  return trimmed.replace(/^["']|["']$/g, "");
}

/** 轻量无依赖 XML 行解析器：提取 `<row>...</row>` 或 `<record>...</record>` 内的扁平标签键值。 */
export function parseXmlReportRows(xml: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  const rowPattern = /<(?:row|record|item)\b[^>]*>([\s\S]*?)<\/(?:row|record|item)>/gi;
  const tagPattern = /<([A-Za-z0-9_:-]+)>([^<]*)<\/\1>/g;
  for (const match of xml.matchAll(rowPattern)) {
    const obj: Record<string, string> = {};
    for (const tag of match[1].matchAll(tagPattern)) {
      obj[tag[1].toLowerCase()] = tag[2].trim();
    }
    if (Object.keys(obj).length > 0) rows.push(obj);
  }
  return rows;
}

function parseReportPayload(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("<")) return parseXmlReportRows(trimmed);
  return extractArrayRows(JSON.parse(trimmed) as unknown, ["data", "rows", "items", "records", "report", "results"]);
}

async function resolveArToken(
  cfg: TrafficSourceConnectorConfig,
  ctx: SourceFetchContext,
  base: string,
): Promise<string> {
  if (cfg.secretRef) {
    const direct = ctx.resolveSecret(cfg.secretRef);
    if (direct) return direct;
  }
  const user = ctx.resolveSecret(cfg.usernameRef || "activerevenue_USER");
  const pass = ctx.resolveSecret(cfg.passwordRef || "activerevenue_password");
  if (!user || !pass) throw new Error("activerevenue credentials not configured");
  const authUrl = `${base}/advertiser/auth?login=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
  const res = await ctx.fetch(authUrl, { method: "GET" });
  if (!res.ok) throw new Error(`activerevenue auth HTTP ${res.status}`);
  const token = parseToken(await res.text());
  if (!token) throw new Error("activerevenue auth returned empty token");
  return token;
}

export function createActiveRevenueConnector(): TrafficSourceConnector {
  return {
    kind: "activerevenue",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const base = (cfg.baseUrl || DEFAULT_AR_BASE).replace(/\/$/, "");
      const token = await resolveArToken(cfg, ctx, base);
      const url =
        `${base}/advertiser/reports/xml-click-reports` +
        `?token=${encodeURIComponent(token)}&date_from=${encodeURIComponent(range.from)}&date_to=${encodeURIComponent(range.to)}`;
      const res = await ctx.fetch(url, { method: "GET" });
      if (!res.ok) throw new Error(`activerevenue report HTTP ${res.status}`);
      const currency = (cfg.currency || "USD").toUpperCase();
      const out: SourceCostRecord[] = [];
      for (const row of parseReportPayload(await res.text())) {
        const rec = normalizeCostRow(row, AR_FIELDS, range.from, currency);
        if (!rec) continue;
        out.push(rec);
        if (out.length >= ctx.maxRows) break;
      }
      return out;
    },
  };
}
