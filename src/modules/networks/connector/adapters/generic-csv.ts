/**
 * connector/adapters/generic-csv.ts —— 通用 CSV 连接器。
 */
import type {
  ConnectorConfig,
  ConnectorConversion,
  ConnectorOffer,
  FetchContext,
  NetworkConnector,
  TimeRange,
} from "../types";
import { parseCsv, toObjects } from "../csv";
import { mapConversion, mapOffer, withRange } from "./row-mapper";

async function fetchCsv(url: string, ctx: FetchContext): Promise<Record<string, string>[]> {
  const res = await ctx.fetch(url);
  if (!res.ok) throw new Error(`connector fetch failed: HTTP ${res.status}`);
  const rows = parseCsv(await res.text());
  return toObjects(rows).slice(0, ctx.maxRows);
}

export function createGenericCsvConnector(): NetworkConnector {
  return {
    kind: "generic_csv",
    capabilities: new Set(["offers", "conversions"] as const),
    async listOffers(cfg: ConnectorConfig, ctx: FetchContext): Promise<ConnectorOffer[]> {
      if (!cfg.offersUrl) return [];
      const rows = await fetchCsv(cfg.offersUrl, ctx);
      return rows.map(mapOffer).filter((o): o is ConnectorOffer => o !== null);
    },
    async listConversions(cfg: ConnectorConfig, ctx: FetchContext, range: TimeRange): Promise<ConnectorConversion[]> {
      if (!cfg.conversionsUrl) return [];
      const rows = await fetchCsv(withRange(cfg.conversionsUrl, range), ctx);
      return rows.map(mapConversion).filter((c): c is ConnectorConversion => c !== null);
    },
  };
}
