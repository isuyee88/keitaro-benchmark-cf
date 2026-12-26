/**
 * @module shared/entity-naming
 * Single source of truth for smart auto-naming across Offer (network sync & manual),
 * Flow, and Campaign entities. Shared between Cloudflare Worker backend and React SPA.
 */

const MAX_ENTITY_NAME_LENGTH = 200;

const KNOWN_NETWORK_ABBREVS: Readonly<Record<string, string>> = {
  partnerboost: "PB",
  clickbank: "CB",
  digistore24: "DS24",
  buygoods: "BG",
  maxweb: "MW",
  everflow: "EF",
  hasoffers: "TUNE",
  commissionjunction: "CJ",
  shareasale: "SAS",
  amazonassociates: "AMZ",
};

/** Extracts a clean lowercase hostname without leading `www.` from an HTTP(S) URL or bare host. */
export function extractCleanDomain(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const host = new URL(withProto).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Normalizes ISO-2 country codes from JSON array string, CSV string, or string array. */
export function normalizeCountryCodes(raw?: readonly string[] | string | null): string[] {
  if (!raw) return [];
  let list: string[] = [];
  if (Array.isArray(raw)) {
    list = raw.map((item) => String(item ?? ""));
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed.map((item) => String(item ?? ""));
      } catch {
        list = trimmed.split(/[,;\s]+/);
      }
    } else {
      list = trimmed.split(/[,;\s]+/);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const code = item.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

/** Formats normalized country codes into a compact prefix token (e.g. `US`, `US/GB`, `US+3`). */
export function formatGeoPrefix(raw?: readonly string[] | string | null): string {
  const codes = normalizeCountryCodes(raw);
  if (codes.length === 0) return "";
  if (codes.length === 1) return codes[0]!;
  if (codes.length === 2) return `${codes[0]}/${codes[1]}`;
  return `${codes[0]}+${codes.length - 1}`;
}

function compactNetworkTag(networkName?: string | null): string {
  const trimmed = (networkName ?? "").trim();
  if (!trimmed) return "";
  const normalizedKey = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "");
  const known = KNOWN_NETWORK_ABBREVS[normalizedKey];
  if (known) return known;
  return trimmed.length <= 14 ? trimmed : trimmed.slice(0, 14).trim();
}

function clampEntityName(raw: string, fallback: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;
  return collapsed.length <= MAX_ENTITY_NAME_LENGTH
    ? collapsed
    : `${collapsed.slice(0, MAX_ENTITY_NAME_LENGTH - 1).trimEnd()}…`;
}

export interface OfferAutoNameInput {
  networkName?: string | null;
  merchantName?: string | null;
  offerTitle?: string | null;
  domain?: string | null;
  url?: string | null;
  externalId?: string | null;
  countries?: readonly string[] | string | null;
}

function resolveOfferCore(merchant: string, title: string, host: string): string {
  if (merchant && title) {
    return title.toLowerCase().includes(merchant.toLowerCase()) ? title : `${merchant} · ${title}`;
  }
  return title || merchant || host || "Offer";
}

function shouldIncludeGeoTag(geo: string, merchant: string, title: string): boolean {
  if (!geo) return false;
  return !title.toUpperCase().includes(geo) && !merchant.toUpperCase().includes(geo);
}

/**
 * Generates a structured, deduplicated Offer name from network sync metadata or manual form fields.
 * Example: `[PB] RingConn-US · Gen 3 (ringconn.com) #107127`
 */
export function buildOfferAutoName(input: OfferAutoNameInput): string {
  const netTag = compactNetworkTag(input.networkName);
  const geo = formatGeoPrefix(input.countries);
  const merchant = (input.merchantName ?? "").trim();
  const title = (input.offerTitle ?? "").trim();
  const host = extractCleanDomain(input.domain) || extractCleanDomain(input.url);
  const extId = (input.externalId ?? "").trim();

  const segments: string[] = [];
  if (netTag) segments.push(`[${netTag}]`);
  if (shouldIncludeGeoTag(geo, merchant, title)) segments.push(`[${geo}]`);

  const core = resolveOfferCore(merchant, title, host);
  segments.push(core);

  if (host && !core.toLowerCase().includes(host.toLowerCase())) segments.push(`(${host})`);
  if (extId && !core.includes(extId)) segments.push(`#${extId}`);
  return clampEntityName(segments.join(" "), "Offer");
}

export interface FlowAutoNameInput {
  offerName?: string | null;
  landingName?: string | null;
  flowCountries?: readonly string[] | string | null;
  offerCountries?: readonly string[] | string | null;
  isDefault?: boolean;
}

/**
 * Generates a semantic Flow name combining target GEO (Flow filter > Offer country) + Offer + optional Landing.
 * Example: `[US] RingConn-US Gen 3 · LP`
 */
export function buildFlowAutoName(input: FlowAutoNameInput): string {
  const geo = formatGeoPrefix(input.flowCountries) || formatGeoPrefix(input.offerCountries);
  const offer = (input.offerName ?? "").trim();
  const landing = (input.landingName ?? "").trim();
  const parts: string[] = [];
  if (geo && !offer.toUpperCase().startsWith(`[${geo}]`) && !offer.toUpperCase().startsWith(`${geo} `)) {
    parts.push(`[${geo}]`);
  }
  if (offer) {
    parts.push(offer);
  } else if (landing) {
    parts.push(landing);
  } else {
    parts.push(input.isDefault ? "Default Flow" : "Flow");
  }
  if (offer && landing) {
    const shortLp = landing.length <= 28 ? landing : `${landing.slice(0, 27).trimEnd()}…`;
    parts.push(`· ${shortLp}`);
  }
  return clampEntityName(parts.join(" "), "Flow");
}

export interface CampaignAutoNameInput {
  offerName?: string | null;
  sourceName?: string | null;
  countries?: readonly string[] | string | null;
}

/**
 * Generates a semantic Campaign name from target GEO + optional Traffic Source + primary Offer.
 * Example: `[US] Taboola · RingConn-US Gen 3`
 */
export function buildCampaignAutoName(input: CampaignAutoNameInput): string {
  const geo = formatGeoPrefix(input.countries);
  const source = (input.sourceName ?? "").trim();
  const offer = (input.offerName ?? "").trim();
  const parts: string[] = [];
  if (geo && !offer.toUpperCase().startsWith(`[${geo}]`) && !offer.toUpperCase().startsWith(`${geo} `)) {
    parts.push(`[${geo}]`);
  }
  if (source) parts.push(source);
  if (offer) {
    parts.push(source ? `· ${offer}` : offer);
  }
  return clampEntityName(parts.join(" "), "Campaign");
}
