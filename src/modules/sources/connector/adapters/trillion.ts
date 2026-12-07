/**
 * adapters/trillion.ts —— #950 Trillion Direct 只读成本与余额适配器。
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
  campaignId: ["campaign_id", "campaignId", "id", "folder_id"],
  campaignName: ["campaign_name", "campaignName", "name"],
  date: ["date", "day", "stat_date"],
  clicks: ["clicks", "visits", "redirects"],
  impressions: ["impressions", "views"],
  spend: ["cost", "spend", "amount", "spent"],
  zoneId: ["zone_id", "zone", "subid", "keyword"],
};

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
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
      if (!res.ok) throw new Error(`trillion report HTTP ${res.status}`);
      const payload = JSON.parse(await res.text()) as unknown;
      const currency = (cfg.currency || "USD").toUpperCase();
      const out: SourceCostRecord[] = [];
      for (const row of extractArrayRows(payload, ["data", "rows", "items", "report", "stats", "results"])) {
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
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
      if (!res.ok) throw new Error(`trillion balance HTTP ${res.status}`);
      const parsed = JSON.parse(await res.text()) as Record<string, unknown>;
      const raw = parsed.balance ?? (parsed.data as Record<string, unknown> | undefined)?.balance ?? parsed.amount;
      if (raw === undefined || raw === null) return null;
      return {
        balance: toNum(raw),
        currency: toStr(parsed.currency || cfg.currency || "USD").toUpperCase(),
        asOf: new Date().toISOString(),
      };
    },
  };
}
