/**
 * connector/adapters/row-mapper.ts —— CSV / JSON 适配器共享的联盟字段归一化映射。
 */
import { normalizeCountryCodes } from "../../../../../shared/entity-naming";
import type { ConnectorConversion, ConnectorOffer, TimeRange } from "../types";
import { num, pick } from "../csv";

const OFFER_STATUSES = new Set(["active", "paused", "archived"]);

export function mapOffer(row: Record<string, string>): ConnectorOffer | null {
  const name = pick(row, "name", "offer_name", "offer", "title");
  const url = pick(row, "url", "offer_url", "landing_url", "link");
  if (!name || !url) return null;
  const rawStatus = pick(row, "status", "state").toLowerCase();
  const status = (OFFER_STATUSES.has(rawStatus) ? rawStatus : "active") as ConnectorOffer["status"];
  const payout = num(pick(row, "payout", "price", "rate"));
  const currency = pick(row, "currency", "curr").toUpperCase() || undefined;
  const networkOfferId = pick(row, "offer_id", "id", "external_id") || undefined;
  const merchantName = pick(row, "merchant_name", "merchant", "brand_name", "brand", "advertiser") || undefined;
  const domain = pick(row, "domain", "merchant_domain", "site_domain") || undefined;
  const countries = normalizeCountryCodes(pick(row, "countries", "country", "geo", "region"));
  return {
    name,
    url,
    status,
    ...(payout !== undefined ? { payout } : {}),
    ...(currency ? { currency } : {}),
    ...(networkOfferId ? { networkOfferId } : {}),
    ...(merchantName ? { merchantName } : {}),
    ...(domain ? { domain } : {}),
    ...(countries.length > 0 ? { countries } : {}),
  };
}

export function mapConversion(row: Record<string, string>): ConnectorConversion | null {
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

/** {from}/{to} 占位替换（未提供占位则原样使用）。 */
export function withRange(url: string, range: TimeRange): string {
  return url.replaceAll("{from}", encodeURIComponent(range.from)).replaceAll("{to}", encodeURIComponent(range.to));
}
