export type NetworkSyncAdapter = "none" | "partnerboost" | "impact";

export interface ExternalOfferRecord {
  externalOfferId: string;
  name: string;
  url: string;
  payout: number;
  currency: string;
  status: "active" | "paused";
  country?: string | null;
  productTitle?: string | null;
  price?: string | null;
  oldPrice?: string | null;
  couponCode?: string | null;
  rating?: string | null;
  imageUrl?: string | null;
  /** Normalized per-click EPC in USD (or network currency). */
  epc?: number | null;
  /** Conversion rate percentage (e.g. 7.6 means 7.6%). */
  conversionRate?: number | null;
  /** Approval rate percentage (e.g. 99.9 means 99.9%). */
  approvalRate?: number | null;
  /** Commission rate percentage (e.g. 15 means 15%). */
  commissionRate?: number | null;
  relationship?: "approved" | "pending" | "not_joined" | "unknown" | null;
  cookieDays?: number | null;
  holdDays?: number | null;
  category?: string | null;
  merchantName?: string | null;
}

export interface PreviewExternalOffer extends ExternalOfferRecord {
  alreadySynced: boolean;
  localOfferId: string | null;
}

export interface NetworkSyncPreviewResult {
  ok: boolean;
  networkId: string;
  adapter: NetworkSyncAdapter;
  totalFetched: number;
  matchedCount: number;
  hasEpcOrCrMetrics?: boolean;
  hasFixedPayout?: boolean;
  items: PreviewExternalOffer[];
  error?: string;
}

export interface NetworkAdapterFetchOptions {
  apiUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  maxPages?: number;
  startPage?: number;
  brandIds?: readonly string[];
}

export interface NetworkSyncResult {
  ok: boolean;
  networkId: string;
  adapter: NetworkSyncAdapter;
  fetched: number;
  inserted: number;
  updated: number;
  skippedLocked: number;
  circuitOpened: boolean;
  status: "ok" | "circuit_open" | "error" | "skipped";
  message: string;
  affectedOfferIds: string[];
}
