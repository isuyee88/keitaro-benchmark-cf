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
}

export interface NetworkAdapterFetchOptions {
  apiUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  maxPages?: number;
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
