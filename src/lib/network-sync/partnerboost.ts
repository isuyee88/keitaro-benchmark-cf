import type { ExternalOfferRecord, NetworkAdapterFetchOptions } from "./types";

interface PartnerBoostItem {
  id?: string | number;
  offer_id?: string | number;
  product_id?: string | number;
  brand_id?: string | number;
  mid?: string | number;
  mcid?: string;
  name?: string;
  title?: string;
  brand_name?: string;
  merchant_name?: string;
  category?: string;
  categories?: string;
  tracking_url?: string;
  tracking_url_short?: string;
  tracking_link?: string;
  url?: string;
  payout?: number | string;
  commission?: number | string;
  commission_rate?: number | string;
  comm_rate?: string;
  avg_payout?: string | number;
  epc?: number | string;
  epc_30d?: number | string;
  cr?: number | string;
  conversion_rate?: number | string;
  approval_rate?: number | string;
  relationship?: string;
  approval_status?: string;
  cookie_days?: number | string;
  RD?: number | string;
  hold_days?: number | string;
  avg_payment_cycle?: number | string;
  currency?: string;
  currency_name?: string;
  status?: string;
  merchant_status?: string;
  country?: string;
  countries?: string | string[];
  post_area_list?: string | string[];
  support_region?: string;
  price?: string | number;
  old_price?: string | number;
  coupon_code?: string;
  rating?: string | number;
  image_url?: string;
  image?: string;
  logo?: string;
}

interface PartnerBoostPage {
  status?: { code?: number | string; msg?: string };
  items?: PartnerBoostItem[];
  data?: {
    items?: PartnerBoostItem[];
    list?: PartnerBoostItem[];
    has_more?: boolean;
    total_pages?: number;
    total_page?: number;
  };
  has_more?: boolean;
  total_pages?: number;
  total_page?: number;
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
  return s === "paused" || s === "inactive" || s === "disabled" || s === "offline" ? "paused" : "active";
}

function parseMetricNumber(v: string | number | null | undefined): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const match = v.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function normalizeRelationship(raw: string | undefined): ExternalOfferRecord["relationship"] {
  const s = (raw ?? "").toLowerCase().trim();
  if (!s) return "unknown";
  if (s.includes("approv") || s.includes("join") || s === "active") return "approved";
  if (s.includes("pend")) return "pending";
  return "not_joined";
}

function parseCommissionRate(item: PartnerBoostItem): number | null {
  if (item.commission_rate !== undefined) return parseMetricNumber(item.commission_rate);
  const raw = firstStr(item.comm_rate, item.avg_payout);
  if (!raw) return null;
  if (raw.includes("%") || /revshare/i.test(raw)) return parseMetricNumber(raw);
  return null;
}

function parsePayoutValue(item: PartnerBoostItem): number {
  const direct = parseMetricNumber(item.payout ?? item.commission);
  if (direct !== null) return direct;
  const raw = firstStr(item.avg_payout, item.comm_rate);
  if (raw && !raw.includes("%")) return parseMetricNumber(raw) ?? 0;
  return 0;
}

function joinCountryField(v: string | string[] | null | undefined): string {
  if (!v) return "";
  return Array.isArray(v)
    ? v
        .map((x) => String(x).trim())
        .filter(Boolean)
        .join(",")
    : String(v).trim();
}

function resolveCountry(item: PartnerBoostItem): string | null {
  const targetArea = firstStr(
    joinCountryField(item.post_area_list),
    item.support_region,
    joinCountryField(item.countries),
    item.country,
  );
  return strOrNull(targetArea);
}

function mapPartnerBoostItem(item: PartnerBoostItem): ExternalOfferRecord | null {
  const extId = firstStr(item.offer_id, item.product_id, item.brand_id, item.mid, item.mcid, item.id);
  const url = firstStr(item.tracking_url, item.tracking_link, item.tracking_url_short, item.url);
  if (!extId || !url) return null;
  return {
    externalOfferId: extId,
    name: firstStr(item.name, item.title, item.merchant_name, item.brand_name) || `PB #${extId}`,
    url,
    payout: parsePayoutValue(item),
    currency: (firstStr(item.currency, item.currency_name) || "USD").toUpperCase(),
    status: normalizeStatus(item.status ?? item.merchant_status),
    country: resolveCountry(item),
    productTitle: strOrNull(item.title),
    price: strOrNull(item.price),
    oldPrice: strOrNull(item.old_price),
    couponCode: strOrNull(item.coupon_code),
    rating: strOrNull(item.rating),
    imageUrl: strOrNull(firstStr(item.image_url, item.image, item.logo)),
    epc: parseMetricNumber(item.epc ?? item.epc_30d),
    conversionRate: parseMetricNumber(item.conversion_rate ?? item.cr),
    approvalRate: parseMetricNumber(item.approval_rate),
    commissionRate: parseCommissionRate(item),
    relationship: normalizeRelationship(item.relationship ?? item.approval_status),
    cookieDays: parseMetricNumber(item.cookie_days ?? item.RD),
    holdDays: parseMetricNumber(item.hold_days ?? item.avg_payment_cycle),
    category: strOrNull(item.category ?? item.categories),
    merchantName: strOrNull(item.merchant_name ?? item.brand_name),
  };
}

function hasMorePartnerBoostPages(body: PartnerBoostPage, page: number, rawLen: number): boolean {
  const totalPages = body.total_pages ?? body.total_page ?? body.data?.total_pages ?? body.data?.total_page;
  const hasMore = body.has_more ?? body.data?.has_more;
  if (hasMore === false) return false;
  if (typeof totalPages === "number" && page >= totalPages) return false;
  return hasMore === true || rawLen >= 50;
}

function isOfficialApiPhpEndpoint(base: string): boolean {
  return /\/api\.php\b/i.test(base);
}

async function fetchPartnerBoostPage(
  fetchFn: typeof fetch,
  base: string,
  apiKey: string,
  page: number,
): Promise<{ body: PartnerBoostPage; rawList: PartnerBoostItem[] }> {
  const res = isOfficialApiPhpEndpoint(base)
    ? await fetchFn(base, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token: apiKey, relationship: "Joined", page, limit: 50 }),
        signal: AbortSignal.timeout(15_000),
      })
    : await fetchFn(`${base}${base.includes("?") ? "&" : "?"}page=${page}&page_size=100`, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
  if (!res.ok) throw new Error(`PartnerBoost API HTTP ${res.status}`);
  const body = (await res.json()) as PartnerBoostPage;
  if (body.status && body.status.code !== undefined && Number(body.status.code) !== 0) {
    throw new Error(`PartnerBoost API error ${body.status.code}: ${body.status.msg ?? "unknown"}`);
  }
  const rawList = body.items ?? body.data?.items ?? body.data?.list ?? [];
  return { body, rawList };
}

async function fetchPartnerBoostByBrandIds(
  fetchFn: typeof fetch,
  base: string,
  apiKey: string,
  brandIds: readonly string[],
): Promise<ExternalOfferRecord[]> {
  const uniqueIds = [...new Set(brandIds.map((x) => x.trim()).filter(Boolean))].slice(0, 20);
  const batches = await Promise.all(
    uniqueIds.map(async (brandId) => {
      const res = await fetchFn(base, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token: apiKey, brand_id: brandId, page: 1, limit: 10 }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`PartnerBoost API HTTP ${res.status}`);
      const body = (await res.json()) as PartnerBoostPage;
      if (body.status && body.status.code !== undefined && Number(body.status.code) !== 0) {
        throw new Error(`PartnerBoost API error ${body.status.code}: ${body.status.msg ?? "unknown"}`);
      }
      return body.items ?? body.data?.items ?? body.data?.list ?? [];
    }),
  );
  const out: ExternalOfferRecord[] = [];
  for (const list of batches) {
    for (const item of list) {
      const mapped = mapPartnerBoostItem(item);
      if (mapped) out.push(mapped);
    }
  }
  return out;
}

async function fetchPartnerBoostPagesParallel(
  fetchFn: typeof fetch,
  base: string,
  apiKey: string,
  startPage: number,
  pageCount: number,
): Promise<ExternalOfferRecord[]> {
  const pages = Array.from({ length: pageCount }, (_, i) => startPage + i);
  const results = await Promise.all(
    pages.map((p) =>
      fetchPartnerBoostPage(fetchFn, base, apiKey, p).catch((err) => {
        if (p === startPage) throw err;
        return { body: {}, rawList: [] as PartnerBoostItem[] };
      }),
    ),
  );
  const seen = new Set<string>();
  const out: ExternalOfferRecord[] = [];
  for (const { rawList } of results) {
    for (const item of rawList) {
      const mapped = mapPartnerBoostItem(item);
      if (!mapped || seen.has(mapped.externalOfferId)) continue;
      seen.add(mapped.externalOfferId);
      out.push(mapped);
    }
  }
  return out;
}

async function fetchPartnerBoostPagesSequential(
  fetchFn: typeof fetch,
  base: string,
  apiKey: string,
  startPage: number,
  maxPages: number,
): Promise<ExternalOfferRecord[]> {
  const out: ExternalOfferRecord[] = [];
  for (let offset = 0; offset < maxPages; offset++) {
    const page = startPage + offset;
    const { body, rawList } = await fetchPartnerBoostPage(fetchFn, base, apiKey, page);
    for (const item of rawList) {
      const mapped = mapPartnerBoostItem(item);
      if (mapped) out.push(mapped);
    }
    if (!hasMorePartnerBoostPages(body, page, rawList.length)) break;
  }
  return out;
}

export async function fetchPartnerBoostOffers(opts: NetworkAdapterFetchOptions): Promise<ExternalOfferRecord[]> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = opts.apiUrl.trim();
  if (!base || !opts.apiKey.trim()) throw new Error("PartnerBoost apiUrl and apiKey required");

  if (opts.brandIds && opts.brandIds.length > 0 && isOfficialApiPhpEndpoint(base)) {
    return fetchPartnerBoostByBrandIds(fetchFn, base, opts.apiKey, opts.brandIds);
  }

  const maxPages = Math.max(1, Math.min(20, opts.maxPages ?? 10));
  const startPage = Math.max(1, Math.min(200, opts.startPage ?? 1));
  if (isOfficialApiPhpEndpoint(base) && maxPages > 1 && maxPages <= 4) {
    return fetchPartnerBoostPagesParallel(fetchFn, base, opts.apiKey, startPage, maxPages);
  }
  return fetchPartnerBoostPagesSequential(fetchFn, base, opts.apiKey, startPage, maxPages);
}
