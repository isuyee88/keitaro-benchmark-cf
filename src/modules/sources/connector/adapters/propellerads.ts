/**
 * adapters/propellerads.ts —— #928 PropellerAds SSP v5 只读成本与余额适配器。
 */
import { extractArrayRows, normalizeCostRow, toNum, type RowFieldMapping } from "../normalize";
import type {
  CostSyncRange,
  SourceBalance,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_PA_BASE = "https://ssp-api.propellerads.com/v5";

const PA_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id", "campaignId"],
  date: ["date", "day"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  spend: ["spent", "money", "cost", "spend"],
  zoneId: ["zone_id", "zoneid"],
};

export function createPropellerAdsConnector(): TrafficSourceConnector {
  return {
    kind: "propellerads",
    capabilities: new Set(["cost", "balance"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const token = ctx.resolveSecret(cfg.secretRef || "SSP_API_TOKEN");
      if (!token) throw new Error("propellerads secret not configured");
      const base = (cfg.baseUrl || DEFAULT_PA_BASE).replace(/\/$/, "");
      const res = await ctx.fetch(`${base}/adv/statistics`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          day_from: range.from,
          day_to: range.to,
          group_by: ["campaign_id", "zone_id"],
        }),
      });
      if (!res.ok) throw new Error(`propellerads stats HTTP ${res.status}`);
      const currency = (cfg.currency || "USD").toUpperCase();
      const out: SourceCostRecord[] = [];
      for (const row of extractArrayRows(JSON.parse(await res.text()) as unknown, ["data", "rows", "items"])) {
        const rec = normalizeCostRow(row, PA_FIELDS, range.from, currency);
        if (!rec) continue;
        out.push(rec);
        if (out.length >= ctx.maxRows) break;
      }
      return out;
    },

    async fetchBalance(cfg: TrafficSourceConnectorConfig, ctx: SourceFetchContext): Promise<SourceBalance | null> {
      const token = ctx.resolveSecret(cfg.secretRef || "SSP_API_TOKEN");
      if (!token) throw new Error("propellerads secret not configured");
      const base = (cfg.baseUrl || DEFAULT_PA_BASE).replace(/\/$/, "");
      const res = await ctx.fetch(`${base}/adv/balance`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
      if (!res.ok) throw new Error(`propellerads balance HTTP ${res.status}`);
      const text = (await res.text()).trim();
      const val = text.startsWith("{")
        ? (JSON.parse(text) as Record<string, unknown>).balance
        : text.replace(/^["']|["']$/g, "");
      if (val === undefined || val === null || val === "") return null;
      return {
        balance: toNum(val),
        currency: (cfg.currency || "USD").toUpperCase(),
        asOf: new Date().toISOString(),
      };
    },
  };
}
