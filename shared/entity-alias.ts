/**
 * @module shared/entity-alias
 * Single source of truth for Campaign & Landing URL alias normalization and
 * alias-first public URL construction (shared between Worker routes and Web copy UI).
 */

export const ENTITY_ALIAS_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const SAFE_HOST_PATTERN = /^[a-z0-9.-]+$/;

/**
 * Normalizes a raw Campaign or Landing alias: trims surrounding whitespace and
 * returns the clean alias if valid, or `""` otherwise.
 */
export function normalizeEntityAlias(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || !ENTITY_ALIAS_PATTERN.test(trimmed)) return "";
  return trimmed;
}

function resolveOrigin(origin: string, boundHost?: string | null): { origin: string; hasBoundHost: boolean } {
  const cleanHost = (boundHost ?? "").trim().toLowerCase();
  if (cleanHost && SAFE_HOST_PATTERN.test(cleanHost)) {
    return { origin: `https://${cleanHost}`, hasBoundHost: true };
  }
  return { origin: origin.replace(/\/+$/, ""), hasBoundHost: false };
}

/**
 * Builds the canonical Campaign click entry URL, prioritizing `alias` over numeric `campaignId`.
 * Example: `https://track.example.com/c/roborock-us` (or `/c/83` when no alias is set).
 */
export function buildCampaignEntryUrl(params: {
  origin: string;
  campaignId: string;
  alias?: unknown;
  boundHost?: string | null;
}): string {
  const { origin } = resolveOrigin(params.origin, params.boundHost);
  const cleanAlias = normalizeEntityAlias(params.alias);
  const segment = cleanAlias ? encodeURIComponent(cleanAlias) : encodeURIComponent(params.campaignId.trim());
  return `${origin}/c/${segment}`;
}

/**
 * Rewrites a base Campaign tracking URL to reflect live form edits (`alias` and/or `boundHost`),
 * prioritizing the alias whenever set while preserving query parameters and signed `ct3.` tokens.
 */
export function applyCampaignAliasToUrl(rawUrl: string, alias?: unknown, boundHost?: string | null): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const cleanHost = (boundHost ?? "").trim().toLowerCase();
    if (cleanHost && SAFE_HOST_PATTERN.test(cleanHost)) {
      parsed.host = cleanHost;
    }
    const cleanAlias = normalizeEntityAlias(alias);
    if (cleanAlias && parsed.pathname.startsWith("/c/")) {
      const currentSeg = parsed.pathname.slice(3);
      // Preserve explicit signed ct3 tokens; only rewrite plain campaign ID/alias segments.
      if (currentSeg && !currentSeg.includes("/") && !currentSeg.startsWith("ct3.")) {
        parsed.pathname = `/c/${encodeURIComponent(cleanAlias)}`;
      }
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

/**
 * Builds the canonical Landing access URL, prioritizing `alias` over `/lp/site/<id>`:
 * - Bound custom domain + alias → `https://<host>/<alias>`
 * - Primary/unbound host + alias → `<origin>/lp/<alias>`
 * - No alias + landingId → `<origin>/lp/site/<landingId>`
 */
export function buildLandingAccessUrl(params: {
  origin: string;
  landingId?: string | null;
  alias?: unknown;
  boundHost?: string | null;
}): string {
  const { origin, hasBoundHost } = resolveOrigin(params.origin, params.boundHost);
  const cleanAlias = normalizeEntityAlias(params.alias);
  if (cleanAlias) {
    const encoded = encodeURIComponent(cleanAlias);
    return hasBoundHost ? `${origin}/${encoded}` : `${origin}/lp/${encoded}`;
  }
  const cleanId = (params.landingId ?? "").trim();
  return cleanId ? `${origin}/lp/site/${encodeURIComponent(cleanId)}` : "";
}
