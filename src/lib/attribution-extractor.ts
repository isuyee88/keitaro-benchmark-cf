/**
 * @module src/lib/attribution-extractor
 * #1955 Phase 1 (revised): Unified multi-platform ClickID extractor & First-Party `__kcf_cid` cookie codec.
 *
 * Lives under `src/lib/` to stay aligned with the repository's layered architecture (no parallel `src/tracking/`).
 */
import {
  DEFAULT_CLICK_ID_PARAMS,
  EXTERNAL_CLICK_ID_TYPES,
  FIRST_PARTY_CID_COOKIE,
  FIRST_PARTY_CID_MAX_AGE_SEC,
  type AttributionMeta,
  type CanonicalAttributionContext,
  type ConsentGrantState,
  type ConsentState,
  type ExternalClickIdType,
} from "../../shared/tracking-contracts";

const KNOWN_EXT_ID_TYPES = new Set<string>(EXTERNAL_CLICK_ID_TYPES);
const SAFE_COOKIE_VALUE_RE = /^[A-Za-z0-9._-]{1,128}$/;

export interface ExtractedExternalClickId {
  extClickId: string | null;
  extIdType: ExternalClickIdType | null;
  matchedParam: string | null;
}

function cleanParamValue(raw: string | null, maxLen = 256): string {
  if (!raw) return "";
  return raw
    .split("")
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join("")
    .trim()
    .slice(0, maxLen);
}

function normalizeExtIdType(paramName: string): ExternalClickIdType {
  const lower = paramName.trim().toLowerCase();
  if (KNOWN_EXT_ID_TYPES.has(lower)) return lower as ExternalClickIdType;
  return "external_id";
}

/**
 * Extract the highest-priority external ClickID from a request URL.
 * Respects source-specific `configuredParams` first, then falls back to `DEFAULT_CLICK_ID_PARAMS`.
 */
export function extractExternalClickId(
  url: URL,
  configuredParams?: readonly string[] | null,
): ExtractedExternalClickId {
  const ordered =
    configuredParams && configuredParams.length > 0
      ? [...configuredParams, ...DEFAULT_CLICK_ID_PARAMS.filter((p) => !configuredParams.includes(p))]
      : DEFAULT_CLICK_ID_PARAMS;

  for (const paramName of ordered) {
    const key = paramName.trim();
    if (!key) continue;
    const value = cleanParamValue(url.searchParams.get(key));
    if (value) {
      return {
        extClickId: value,
        extIdType: normalizeExtIdType(key),
        matchedParam: key,
      };
    }
  }
  return { extClickId: null, extIdType: null, matchedParam: null };
}

function parseConsentGrant(raw: string | null): ConsentGrantState {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "granted" || v === "1" || v === "true") return "granted";
  if (v === "denied" || v === "0" || v === "false") return "denied";
  return "unspecified";
}

export function extractConsentState(url: URL): ConsentState | undefined {
  const adUserData = parseConsentGrant(url.searchParams.get("ad_user_data"));
  const adPersonalization = parseConsentGrant(url.searchParams.get("ad_personalization"));
  if (adUserData === "unspecified" && adPersonalization === "unspecified") return undefined;
  return { adUserData, adPersonalization };
}

export interface BuildAttributionContextArgs {
  clickId: string;
  url: URL;
  trafficSourceId?: string | null;
  configuredClickIdParams?: readonly string[] | null;
  ip?: string | null;
  ua?: string | null;
}

function firstCleanParam(url: URL, names: readonly string[], maxLen = 128): string {
  for (const name of names) {
    const cleaned = cleanParamValue(url.searchParams.get(name), maxLen);
    if (cleaned) return cleaned;
  }
  return "";
}

/** Assemble a canonical attribution context from an inbound `/c/*` request. */
export function extractCanonicalAttributionContext(args: BuildAttributionContextArgs): CanonicalAttributionContext {
  const { clickId, url, trafficSourceId = null, configuredClickIdParams, ip, ua } = args;
  const { extClickId, extIdType } = extractExternalClickId(url, configuredClickIdParams);
  const meta: AttributionMeta = {};
  const entries: Array<[keyof Omit<AttributionMeta, "consent">, string]> = [
    ["ip", cleanParamValue(ip ?? null, 128)],
    ["ua", cleanParamValue(ua ?? null, 512)],
    ["targetingDomainId", firstCleanParam(url, ["targetingDomainId", "sub_id_2", "t2"])],
    ["subid1", firstCleanParam(url, ["subid1", "sub_id_1", "s1"])],
    ["subId4", firstCleanParam(url, ["sub_id_4", "subid4", "s4"])],
  ];
  for (const [key, value] of entries) {
    if (value) meta[key] = value;
  }
  const consent = extractConsentState(url);
  if (consent) meta.consent = consent;

  return {
    clickId,
    trafficSourceId,
    extClickId,
    extIdType,
    attributionMeta: meta,
  };
}

export interface FirstPartyCookieOptions {
  secure?: boolean;
  maxAgeSec?: number;
  domain?: string | null;
}

/**
 * Format the First-Party `__kcf_cid` `Set-Cookie` header value.
 * Rejects unsafe characters to prevent header/cookie injection; returns `null` if invalid.
 */
export function buildFirstPartyClickCookie(clickId: string, options: FirstPartyCookieOptions = {}): string | null {
  const cleanId = clickId.trim();
  if (!SAFE_COOKIE_VALUE_RE.test(cleanId)) return null;
  const maxAge = Math.max(0, Math.floor(options.maxAgeSec ?? FIRST_PARTY_CID_MAX_AGE_SEC));
  const parts = [`${FIRST_PARTY_CID_COOKIE}=${cleanId}`, "Path=/", `Max-Age=${maxAge}`, "HttpOnly"];
  if (options.secure !== false) parts.push("Secure");
  parts.push("SameSite=Lax");
  const cleanDomain = options.domain?.trim();
  if (cleanDomain && /^[A-Za-z0-9.-]+$/.test(cleanDomain)) {
    parts.push(`Domain=${cleanDomain}`);
  }
  return parts.join("; ");
}

/** Read and validate `__kcf_cid` from an incoming `Cookie` header (roundtrip symmetric with builder). */
export function readFirstPartyClickCookie(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const segment of cookieHeader.split(";")) {
    const eq = segment.indexOf("=");
    if (eq === -1) continue;
    const name = segment.slice(0, eq).trim();
    if (name !== FIRST_PARTY_CID_COOKIE) continue;
    const value = segment.slice(eq + 1).trim();
    return SAFE_COOKIE_VALUE_RE.test(value) ? value : null;
  }
  return null;
}
