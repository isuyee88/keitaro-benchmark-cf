/**
 * connector/adapters/generic-csv.ts —— 通用 CSV 连接器（P1：零外部依赖、立刻可用）。
 *
 * 场景：多数联盟后台都能导出/提供 CSV（offer 列表、转化明细）。这是「先让同步链路跑通」的
 * 最小可用适配器；真实联盟 API 适配器（Affise/TUNE/Everflow/CAKE）为 P2，复用同一接口。
 *
 * 列名容忍：用别名表兼容不同联盟的列命名差异，命中即用，全不命中视为该行无效（不猜测）。
 */
import type {
  ConnectorConfig,
  ConnectorConversion,
  ConnectorOffer,
  FetchContext,
  NetworkConnector,
  TimeRange,
} from "../types";
import { num, pick, parseCsv, toObjects } from "../csv";

const OFFER_STATUSES = new Set(["active", "paused", "archived"]);

function mapOffer(row: Record<string, string>): ConnectorOffer | null {
  const name = pick(row, "name", "offer_name", "offer", "title");
  const url = pick(row, "url", "offer_url", "landing_url", "link");
  if (!name || !url) return null;
  const rawStatus = pick(row, "status", "state").toLowerCase();
  const status = (OFFER_STATUSES.has(rawStatus) ? rawStatus : "active") as ConnectorOffer["status"];
  const payout = num(pick(row, "payout", "price", "rate"));
  const currency = pick(row, "currency", "curr").toUpperCase() || undefined;
  const networkOfferId = pick(row, "offer_id", "id", "external_id") || undefined;
  return {
    name,
    url,
    status,
    ...(payout !== undefined ? { payout } : {}),
    ...(currency ? { currency } : {}),
    ...(networkOfferId ? { networkOfferId } : {}),
  };
}

function mapConversion(row: Record<string, string>): ConnectorConversion | null {
  // conversionId 是幂等键：缺失即无法保证不重复入账 → 该行拒绝（不生成随机 id 掩盖问题）。
  const conversionId = pick(row, "conversion_id", "conversionid", "txn_id", "transaction_id", "id");
  const clickId = pick(row, "click_id", "clickid", "click", "subid", "sub_id");
  if (!conversionId || !clickId) return null;
  const status = pick(row, "status", "state", "type").toLowerCase() || "approved";
  const revenue = num(pick(row, "revenue", "sale_amount", "amount"));
  const payout = num(pick(row, "payout", "cost", "price"));
  const currency = pick(row, "currency", "curr").toUpperCase() || undefined;
  const createdAt = pick(row, "created_at", "date", "timestamp", "time") || undefined;
  return {
    conversionId,
    clickId,
    status,
    ...(revenue !== undefined ? { revenue } : {}),
    ...(payout !== undefined ? { payout } : {}),
    ...(currency ? { currency } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

async function fetchCsv(url: string, ctx: FetchContext): Promise<Record<string, string>[]> {
  const res = await ctx.fetch(url);
  if (!res.ok) throw new Error(`connector fetch failed: HTTP ${res.status}`);
  const rows = parseCsv(await res.text());
  return toObjects(rows).slice(0, ctx.maxRows);
}

/** {from}/{to} 占位替换（未提供占位则原样使用）。 */
function withRange(url: string, range: TimeRange): string {
  return url.replaceAll("{from}", encodeURIComponent(range.from)).replaceAll("{to}", encodeURIComponent(range.to));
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
