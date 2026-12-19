/**
 * @module lib/postback-security
 * @description #1188 (D2) F11: opt-in inbound postback IP CIDR allowlist and HMAC-SHA256
 * signature verification helpers. Both checks are disabled by default when unconfigured.
 */
import ipaddr from "ipaddr.js";

import { safeEqual } from "./auth";

const SIGNATURE_PARAMS = new Set(["sig", "signature"]);

/** Parses a comma/whitespace/newline-separated CIDR or IP list into unique trimmed entries. */
export function parseAllowedCidrs(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function matchSingleIpOrCidr(address: ipaddr.IPv4 | ipaddr.IPv6, rule: string): boolean {
  try {
    if (rule.includes("/")) {
      const cidr = ipaddr.parseCIDR(rule);
      if (cidr[0] instanceof ipaddr.IPv6 && cidr[0].isIPv4MappedAddress() && cidr[1] >= 96) {
        return address.kind() === "ipv4" && address.match(cidr[0].toIPv4Address(), cidr[1] - 96);
      }
      return address.kind() === cidr[0].kind() && address.match(cidr);
    }
    const target = ipaddr.process(rule);
    return address.kind() === target.kind() && address.toString() === target.toString();
  } catch {
    return false;
  }
}

/**
 * Returns true if `sourceIp` matches at least one entry in `allowedCidrs`.
 * When `allowedCidrs` is empty, allowlisting is disabled and all IPs are permitted.
 */
export function isIpAllowedByCidrs(sourceIp: string, allowedCidrs: readonly string[]): boolean {
  if (allowedCidrs.length === 0) return true;
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.process(sourceIp.trim());
  } catch {
    return false;
  }
  return allowedCidrs.some((rule) => matchSingleIpOrCidr(parsed, rule));
}

/** Builds a deterministic sorted query payload excluding `sig` and `signature` parameters. */
export function canonicalPostbackPayload(requestUrl: URL): string {
  const pairs: Array<[string, string]> = [];
  for (const [key, value] of requestUrl.searchParams.entries()) {
    if (SIGNATURE_PARAMS.has(key.toLowerCase())) continue;
    pairs.push([key, value]);
  }
  pairs.sort(([ka, va], [kb, vb]) => (ka === kb ? va.localeCompare(vb) : ka.localeCompare(kb)));
  return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
}

/** Computes lowercase hex HMAC-SHA256 digest using Web Crypto. */
export async function computePostbackHmacHex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Verifies an inbound postback HMAC-SHA256 signature (accepts raw hex or `sha256=<hex>`). */
export async function verifyPostbackHmac(
  secret: string,
  requestUrl: URL,
  presentedSig: string | null | undefined,
): Promise<boolean> {
  const cleanSecret = secret.trim();
  if (!cleanSecret) return true;
  const raw = presentedSig?.trim() ?? "";
  if (!raw) return false;
  const normalized = raw.toLowerCase().startsWith("sha256=") ? raw.slice(7).trim().toLowerCase() : raw.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false;
  const expected = await computePostbackHmacHex(cleanSecret, canonicalPostbackPayload(requestUrl));
  return safeEqual(normalized, expected);
}
