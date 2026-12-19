import type { ExternalOfferRecord, NetworkAdapterFetchOptions } from "./types";

interface PartnerBoostItem {
  id?: string | number;
  offer_id?: string | number;
  product_id?: string | number;
  name?: string;
  title?: string;
  tracking_url?: string;
  url?: string;
  payout?: number | string;
  commission?: number | string;
  currency?: string;
  status?: string;
  country?: string;
  price?: string | number;
  old_price?: string | number;
  coupon_code?: string;
  rating?: string | number;
  image_url?: string;
  image?: string;
}

interface PartnerBoostPage {
  items?: PartnerBoostItem[];
  data?: { items?: PartnerBoostItem[]; list?: PartnerBoostItem[]; has_more?: boolean; total_pages?: number };
  has_more?: boolean;
  total_pages?: number;
}

function firstStr(...vals: Array<string | number | null | undefined>): string {
  for (const v of vals) {
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function strOrNull(v: string | number | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s || null;
}

function normalizeStatus(raw: string | undefined): "active" | "paused" {
  const s = (raw ?? "active").toLowerCase().trim();
  return s === "paused" || s === "inactive" || s === "disabled" ? "paused" : "active";
}

function mapPartnerBoostItem(item: PartnerBoostItem): ExternalOfferRecord | null {
  const extId = firstStr(item.offer_id, item.product_id, item.id);
  const url = firstStr(item.tracking_url, item.url);
  if (!extId || !url) return null;
  const payout = Number(item.payout ?? item.commission ?? 0);
  return {
    externalOfferId: extId,
    name: firstStr(item.name, item.title) || `PB #${extId}`,
    url,
    payout: Number.isFinite(payout) ? payout : 0,
    currency: (firstStr(item.currency) || "USD").toUpperCase(),
    status: normalizeStatus(item.status),
    country: strOrNull(item.country),
    productTitle: strOrNull(item.title),
    price: strOrNull(item.price),
    oldPrice: strOrNull(item.old_price),
    couponCode: strOrNull(item.coupon_code),
    rating: strOrNull(item.rating),
    imageUrl: strOrNull(item.image_url) ?? strOrNull(item.image),
  };
}

function hasMorePartnerBoostPages(body: PartnerBoostPage, page: number, rawLen: number): boolean {
  const totalPages = body.total_pages ?? body.data?.total_pages;
  const hasMore = body.has_more ?? body.data?.has_more;
  if (hasMore === false) return false;
  if (typeof totalPages === "number" && page >= totalPages) return false;
  return hasMore === true || rawLen >= 100;
}

async function fetchPartnerBoostPage(
  fetchFn: typeof fetch,
  base: string,
  apiKey: string,
  page: number,
): Promise<{ body: PartnerBoostPage; rawList: PartnerBoostItem[] }> {
  const sep = base.includes("?") ? "&" : "?";
  const res = await fetchFn(`${base}${sep}page=${page}&page_size=100`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`PartnerBoost API HTTP ${res.status}`);
  const body = (await res.json()) as PartnerBoostPage;
  const rawList = body.items ?? body.data?.items ?? body.data?.list ?? [];
  return { body, rawList };
}

export async function fetchPartnerBoostOffers(opts: NetworkAdapterFetchOptions): Promise<ExternalOfferRecord[]> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const maxPages = Math.max(1, Math.min(20, opts.maxPages ?? 10));
  const out: ExternalOfferRecord[] = [];
  const base = opts.apiUrl.trim();
  if (!base || !opts.apiKey.trim()) throw new Error("PartnerBoost apiUrl and apiKey required");

  for (let page = 1; page <= maxPages; page++) {
    const { body, rawList } = await fetchPartnerBoostPage(fetchFn, base, opts.apiKey, page);
    for (const item of rawList) {
      const mapped = mapPartnerBoostItem(item);
      if (mapped) out.push(mapped);
    }
    if (!hasMorePartnerBoostPages(body, page, rawList.length)) break;
  }
  return out;
}
