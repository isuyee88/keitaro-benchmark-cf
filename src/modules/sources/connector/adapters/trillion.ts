/**
 * adapters/trillion.ts —— #950 Trillion Direct 只读成本与余额适配器。
 * 实测返回格式为 XML 属性节点（`<?xml version="1.0"?><results><result balance="239.52"/></results>`），
 * 同时兼容 JSON 响应。
 */
import { extractArrayRows, normalizeCostRow, toNum, toStr, type RowFieldMapping } from "../normalize";
import type {
  CostSyncRange,
  SourceBalance,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_TRILLION_BASE = "https://trillion.com/api.html";

const TRILLION_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id", "campaignId", "id", "folder_id", "campaign"],
  campaignName: ["campaign_name", "campaignName", "campaign", "name"],
  date: ["date", "day", "stat_date"],
  clicks: ["clicks", "visits", "redirects"],
  impressions: ["impressions", "views"],
  spend: ["cost", "spend", "amount", "spent"],
  zoneId: ["zone_id", "zone", "subid", "keyword"],
};

/** 解析 Trillion `<result attr="val" .../>` XML 属性节点为小写键对象数组。 */
export function parseXmlAttributeResults(xml: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  const nodePattern = /<result\b([^>]*?)\/?>/gi;
  const attrPattern = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
  for (const match of xml.matchAll(nodePattern)) {
    const obj: Record<string, string> = {};
    for (const attr of match[1].matchAll(attrPattern)) {
      obj[attr[1].toLowerCase()] = attr[2].trim();
    }
    if (Object.keys(obj).length > 0) rows.push(obj);
  }
  return rows;
}

function parseTrillionRows(rawText: string): Record<string, unknown>[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("<")) return parseXmlAttributeResults(trimmed);
  return extractArrayRows(JSON.parse(trimmed) as unknown, ["data", "rows", "items", "report", "stats", "results"]);
}

function parseTrillionBalance(rawText: string): { balance: number; currency?: string } | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("<")) {
    const rows = parseXmlAttributeResults(trimmed);
    const first = rows[0];
    if (!first || first.balance === undefined) return null;
    return { balance: toNum(first.balance), currency: first.currency };
  }
  const parsed = JSON.parse(trimmed) as Record<string, unknown>;
  const raw = parsed.balance ?? (parsed.data as Record<string, unknown> | undefined)?.balance ?? parsed.amount;
  if (raw === undefined || raw === null) return null;
  return { balance: toNum(raw), currency: toStr(parsed.currency) || undefined };
}

export function createTrillionConnector(): TrafficSourceConnector {
  return {
    kind: "trillion",
    capabilities: new Set(["cost", "balance"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const token = ctx.resolveSecret(cfg.secretRef || "TRILLION_API_KEY");
      if (!token) throw new Error("trillion secret not configured");
      const base = (cfg.baseUrl || DEFAULT_TRILLION_BASE).replace(/\/$/, "");
      const url = `${base}?mode=report&date_from=${encodeURIComponent(range.from)}&date_to=${encodeURIComponent(range.to)}`;
      const res = await ctx.fetch(url, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json, application/xml" },
      });
      if (!res.ok) throw new Error(`trillion report HTTP ${res.status}`);
      const currency = (cfg.currency || "USD").toUpperCase();
      const out: SourceCostRecord[] = [];
      for (const row of parseTrillionRows(await res.text())) {
        const rec = normalizeCostRow(row, TRILLION_FIELDS, range.from, currency);
        if (!rec) continue;
        out.push(rec);
        if (out.length >= ctx.maxRows) break;
      }
      return out;
    },

    async fetchBalance(cfg: TrafficSourceConnectorConfig, ctx: SourceFetchContext): Promise<SourceBalance | null> {
      const token = ctx.resolveSecret(cfg.secretRef || "TRILLION_API_KEY");
      if (!token) throw new Error("trillion secret not configured");
      const base = (cfg.baseUrl || DEFAULT_TRILLION_BASE).replace(/\/$/, "");
      const res = await ctx.fetch(`${base}?mode=get_balance`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json, application/xml" },
      });
      if (!res.ok) throw new Error(`trillion balance HTTP ${res.status}`);
      const parsed = parseTrillionBalance(await res.text());
      if (!parsed) return null;
      return {
        balance: parsed.balance,
        currency: (parsed.currency || cfg.currency || "USD").toUpperCase(),
        asOf: new Date().toISOString(),
      };
    },
  };
}
