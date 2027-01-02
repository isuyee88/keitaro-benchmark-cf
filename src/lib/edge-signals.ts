/**
 * Unified EdgeSignals adapter for Cloudflare direct ingress and Fastly thin-VCL dual ingress (#1947 Phase 4 & 5).
 *
 * Security invariants:
 * - Fastly `X-Edge-*` headers are ONLY trusted when `X-Edge-Auth` matches either
 *   `FASTLY_EDGE_AUTH_SECRET_CURRENT` or `FASTLY_EDGE_AUTH_SECRET_NEXT` in constant time.
 * - `X-Forwarded-Host` is ONLY accepted when Fastly auth succeeds AND the host matches `FASTLY_ALLOWED_HOSTS`.
 * - Fail-closed: unauthenticated or malformed Fastly headers are completely ignored and fall back to Cloudflare `request.cf`.
 */

export type EdgeIngressProvider = "cloudflare" | "fastly";
export type EdgeProxyTier = "none" | "privacy_relay" | "datacenter_or_vpn";

export interface EdgeSignalsEnv {
  FASTLY_EDGE_AUTH_SECRET_CURRENT?: string;
  FASTLY_EDGE_AUTH_SECRET_NEXT?: string;
  FASTLY_ALLOWED_HOSTS?: string;
}

export interface EdgeSignals {
  ingress: EdgeIngressProvider;
  authenticatedFastly: boolean;
  host: string;
  clientIp: string;
  country: string;
  region: string;
  city: string;
  asn: number | null;
  asOrganization: string;
  colo: string;
  tlsVersion: string;
  httpProtocol: string;
  proxyType: string;
  proxyTier: EdgeProxyTier;
}

export interface EdgeFraudObservation {
  mode: "observe_only";
  proxyTier: EdgeProxyTier;
  suspicious: boolean;
  reasons: string[];
}

const SAFE_PRIVACY_RELAYS = new Set(["apple", "icloud", "icloud_private_relay", "google", "google_one_vpn"]);
const RISKY_PROXY_TYPES = new Set([
  "anonymous",
  "anonymizer",
  "corporate",
  "datacenter",
  "hosting",
  "open_proxy",
  "proxy",
  "public",
  "tor",
  "tor_exit",
  "vpn",
]);

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/** Verifies Fastly `X-Edge-Auth` against CURRENT and NEXT secrets for zero-downtime key rotation. */
export function verifyFastlyEdgeAuth(headerValue: string | null | undefined, env?: EdgeSignalsEnv): boolean {
  const token = headerValue?.trim() ?? "";
  if (!token || !env) return false;
  const current = env.FASTLY_EDGE_AUTH_SECRET_CURRENT?.trim() ?? "";
  const next = env.FASTLY_EDGE_AUTH_SECRET_NEXT?.trim() ?? "";
  const matchCurrent = current.length > 0 && timingSafeEqual(token, current);
  const matchNext = next.length > 0 && timingSafeEqual(token, next);
  return matchCurrent || matchNext;
}

function parseAllowedHosts(raw: string | undefined): Set<string> {
  const hosts = new Set<string>();
  if (!raw) return hosts;
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase().replace(/:\d+$/, "");
    if (clean.length > 0) hosts.add(clean);
  }
  return hosts;
}

function normalizeHostHeader(raw: string | null | undefined): string {
  if (!raw) return "";
  const first = raw.split(",")[0]?.trim().toLowerCase() ?? "";
  return first.replace(/:\d+$/, "");
}

/** Resolves trusted Host: only honors `X-Forwarded-Host` for authenticated Fastly requests matching the allowlist. */
export function resolveTrustedHost(
  request: Request,
  env: EdgeSignalsEnv | undefined,
  authenticatedFastly: boolean,
): string {
  const directHost = normalizeHostHeader(request.headers.get("host")) || normalizeHostHeader(new URL(request.url).host);
  if (!authenticatedFastly) return directHost;
  const forwarded = normalizeHostHeader(request.headers.get("x-forwarded-host"));
  if (!forwarded) return directHost;
  const allowed = parseAllowedHosts(env?.FASTLY_ALLOWED_HOSTS);
  return allowed.has(forwarded) ? forwarded : directHost;
}

/** 3-tier proxy classifier (#1947 Phase 5): distinguishes safe Apple/Google privacy relays from datacenter/VPN proxies. */
export function classifyEdgeProxyTier(proxyType: string | null | undefined, asOrganization?: string): EdgeProxyTier {
  const norm = (proxyType ?? "").trim().toLowerCase();
  if (!norm || norm === "?" || norm === "none" || norm === "direct") return "none";
  if (SAFE_PRIVACY_RELAYS.has(norm)) return "privacy_relay";
  const orgLower = (asOrganization ?? "").toLowerCase();
  if (norm === "private_relay" && (orgLower.includes("apple") || orgLower.includes("icloud"))) {
    return "privacy_relay";
  }
  if (RISKY_PROXY_TYPES.has(norm) || norm.includes("proxy") || norm.includes("vpn") || norm.includes("tor")) {
    return "datacenter_or_vpn";
  }
  return "none";
}

function parseOptionalAsn(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(/^AS/i, "");
    if (/^\d{1,10}$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isSafeInteger(n) && n > 0 ? n : null;
    }
  }
  return null;
}

function readCfField(cf: Record<string, unknown>, key: string): string {
  const val = cf[key];
  return typeof val === "string" ? val.trim() : "";
}

function headerOrCf(request: Request, cf: Record<string, unknown>, headerName: string, cfKey: string): string {
  return request.headers.get(headerName)?.trim() || readCfField(cf, cfKey);
}

function extractFastlyEdgeSignals(request: Request, cf: Record<string, unknown>, host: string): EdgeSignals {
  const asOrg = headerOrCf(request, cf, "x-edge-as-org", "asOrganization");
  const proxyType = request.headers.get("x-edge-proxy-type")?.trim() ?? "";
  return {
    ingress: "fastly",
    authenticatedFastly: true,
    host,
    clientIp: request.headers.get("x-edge-client-ip")?.trim() || request.headers.get("cf-connecting-ip")?.trim() || "",
    country: headerOrCf(request, cf, "x-edge-country", "country").toUpperCase(),
    region: headerOrCf(request, cf, "x-edge-region", "region"),
    city: headerOrCf(request, cf, "x-edge-city", "city"),
    asn: parseOptionalAsn(request.headers.get("x-edge-asn")) ?? parseOptionalAsn(cf.asn),
    asOrganization: asOrg,
    colo: headerOrCf(request, cf, "x-edge-pop", "colo"),
    tlsVersion: headerOrCf(request, cf, "x-edge-tls-version", "tlsVersion"),
    httpProtocol: headerOrCf(request, cf, "x-edge-http-proto", "httpProtocol"),
    proxyType,
    proxyTier: classifyEdgeProxyTier(proxyType, asOrg),
  };
}

function extractCloudflareEdgeSignals(request: Request, cf: Record<string, unknown>, host: string): EdgeSignals {
  return {
    ingress: "cloudflare",
    authenticatedFastly: false,
    host,
    clientIp: request.headers.get("cf-connecting-ip")?.trim() || "",
    country: readCfField(cf, "country").toUpperCase(),
    region: readCfField(cf, "region"),
    city: readCfField(cf, "city"),
    asn: parseOptionalAsn(cf.asn),
    asOrganization: readCfField(cf, "asOrganization"),
    colo: readCfField(cf, "colo"),
    tlsVersion: readCfField(cf, "tlsVersion"),
    httpProtocol: readCfField(cf, "httpProtocol"),
    proxyType: "",
    proxyTier: "none",
  };
}

/** Extracts normalized `EdgeSignals` from either authenticated Fastly headers or Cloudflare `request.cf`. */
export function extractEdgeSignals(request: Request, env?: EdgeSignalsEnv): EdgeSignals {
  const authenticatedFastly = verifyFastlyEdgeAuth(request.headers.get("x-edge-auth"), env);
  const cf =
    "cf" in request && request.cf && typeof request.cf === "object" ? (request.cf as Record<string, unknown>) : {};
  const host = resolveTrustedHost(request, env, authenticatedFastly);
  return authenticatedFastly
    ? extractFastlyEdgeSignals(request, cf, host)
    : extractCloudflareEdgeSignals(request, cf, host);
}

/**
 * Network × behavior anti-fraud observation evaluator (#1947 Phase 5 observe_only).
 * Never flags Apple/Google privacy relays alone; combines datacenter/VPN signals with non-human behavior.
 */
export function evaluateEdgeFraudObservation(
  signals: EdgeSignals,
  behavior?: { hasHumanInput?: boolean; dwellMs?: number },
): EdgeFraudObservation {
  const reasons: string[] = [];
  if (signals.proxyTier === "datacenter_or_vpn") {
    reasons.push(`edge_proxy:${signals.proxyType.toLowerCase() || "unknown"}`);
  }
  if (signals.proxyTier === "datacenter_or_vpn" && behavior?.hasHumanInput === false) {
    reasons.push("proxy_without_human_input");
  }
  if (signals.proxyTier === "datacenter_or_vpn" && typeof behavior?.dwellMs === "number" && behavior.dwellMs < 800) {
    reasons.push("proxy_subsecond_bounce");
  }
  return {
    mode: "observe_only",
    proxyTier: signals.proxyTier,
    suspicious: reasons.length > 0,
    reasons,
  };
}
