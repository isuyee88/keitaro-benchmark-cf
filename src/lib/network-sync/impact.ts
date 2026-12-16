import type { ExternalOfferRecord, NetworkAdapterFetchOptions } from "./types";

interface ImpactCampaignItem {
  Id?: string | number;
  CampaignId?: string | number;
  Name?: string;
  CampaignName?: string;
  TrackingLink?: string;
  CampaignUrl?: string;
  DefaultPayout?: number | string;
  Currency?: string;
  ContractStatus?: string;
  Status?: string;
  Country?: string;
}

interface ImpactPageResponse {
  Campaigns?: ImpactCampaignItem[];
  Items?: ImpactCampaignItem[];
  "@nextpageuri"?: string | null;
  NextPageUri?: string | null;
}

function firstStr(...vals: Array<string | number | null | undefined>): string {
  for (const v of vals) {
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function normalizeImpactStatus(raw: string | undefined): "active" | "paused" {
  const s = (raw ?? "Active").toLowerCase().trim();
  return s === "active" || s === "joined" ? "active" : "paused";
}

function mapImpactItem(item: ImpactCampaignItem): ExternalOfferRecord | null {
  const extId = firstStr(item.CampaignId, item.Id);
  const url = firstStr(item.TrackingLink, item.CampaignUrl);
  if (!extId || !url) return null;
  const payout = Number(item.DefaultPayout ?? 0);
  const title = firstStr(item.CampaignName, item.Name);
  return {
    externalOfferId: extId,
    name: title || `Impact #${extId}`,
    url,
    payout: Number.isFinite(payout) ? payout : 0,
    currency: (firstStr(item.Currency) || "USD").toUpperCase(),
    status: normalizeImpactStatus(item.ContractStatus ?? item.Status),
    country: item.Country ?? null,
    productTitle: title || null,
  };
}

function resolveNextImpactPageUrl(nextUri: string | null | undefined, base: string, baseOrigin: string): string | null {
  if (!nextUri) return null;
  const resolved = new URL(nextUri, base);
  if (resolved.origin !== baseOrigin) {
    throw new Error("Impact pagination URL origin mismatch");
  }
  return resolved.toString();
}

function buildImpactAuthHeader(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.includes(":")) return `Basic ${btoa(trimmed)}`;
  return `Bearer ${trimmed}`;
}

export async function fetchImpactOffers(opts: NetworkAdapterFetchOptions): Promise<ExternalOfferRecord[]> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const maxPages = Math.max(1, Math.min(20, opts.maxPages ?? 10));
  const out: ExternalOfferRecord[] = [];
  const base = opts.apiUrl.trim();
  if (!base || !opts.apiKey.trim()) throw new Error("Impact apiUrl and apiKey required");
  const baseOrigin = new URL(base).origin;

  let nextUrl: string | null = base;
  for (let page = 1; page <= maxPages && nextUrl; page++) {
    const res = await fetchFn(nextUrl, {
      method: "GET",
      headers: { Authorization: buildImpactAuthHeader(opts.apiKey), Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Impact API HTTP ${res.status}`);
    const body = (await res.json()) as ImpactPageResponse;
    for (const item of body.Campaigns ?? body.Items ?? []) {
      const mapped = mapImpactItem(item);
      if (mapped) out.push(mapped);
    }
    nextUrl = resolveNextImpactPageUrl(body["@nextpageuri"] ?? body.NextPageUri, base, baseOrigin);
  }
  return out;
}
