/**
 * @module src/lib/sticky-binding-cookie
 * #1947 Phase 2: Zero-DO hot-path master switch & HMAC-SHA256 signed sticky binding cookie.
 *
 * Replaces `UniqueShard` DO visitor/bundle sticky binding with an edge-verified browser cookie
 * signed via WebCrypto HMAC-SHA256 using `CLICK_TOKEN_SECRET`. Supports cross-subdomain sharing
 * (e.g. `c.brand.com` -> `lp.brand.com` via `Domain=.brand.com`).
 */
import type { Env } from "../types";

export const STICKY_BINDING_COOKIE_NAME = "__kcf_sb";
const DEFAULT_STICKY_TTL_SEC = 86_400; // 24h
const SAFE_DOMAIN_RE = /^\.?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export interface StickyBindingPayload {
  /** Campaign ID */
  c: string;
  /** Bound Flow ID */
  f: string;
  /** Campaign binding generation (invalidates stale sticky cookies on admin reset) */
  g?: string;
  /** Bound Offer ID (optional) */
  o?: string;
  /** Bound Landing ID (optional) */
  l?: string;
  /** Expiration epoch seconds */
  exp: number;
}

export interface StickyCookieOptions {
  secure?: boolean;
  domain?: string | null;
  ttlSeconds?: number;
}

/** Master switch for #1947 Phase 2 Zero-DO hot path (`on`/`true`/`1` enables 0-DO click execution). */
export function zeroDoHotPathEnabled(env: Pick<Env, "ZERO_DO_HOT_PATH"> | undefined | null): boolean {
  const raw = env?.ZERO_DO_HOT_PATH?.trim().toLowerCase();
  return raw === "on" || raw === "true" || raw === "1";
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function hmacSha256(message: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function assignOptionalFields(
  target: StickyBindingPayload,
  source: Partial<StickyBindingPayload>,
): StickyBindingPayload {
  for (const key of ["g", "o", "l"] as const) {
    const val = source[key];
    if (typeof val === "string" && val) target[key] = val;
  }
  return target;
}

/** Sign a sticky binding payload into a `Set-Cookie` header value. Returns `null` if secret is missing. */
export async function signStickyBindingCookie(
  payload: Omit<StickyBindingPayload, "exp"> & { exp?: number },
  secret: string | undefined | null,
  options: StickyCookieOptions = {},
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  if (!secret || !payload.c || !payload.f) return null;
  const rawTtl = options.ttlSeconds;
  const ttl =
    typeof rawTtl === "number" && Number.isFinite(rawTtl) ? Math.max(60, Math.floor(rawTtl)) : DEFAULT_STICKY_TTL_SEC;
  const full = assignOptionalFields({ c: payload.c, f: payload.f, exp: payload.exp ?? nowSec + ttl }, payload);
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(full)));
  const sig = await hmacSha256(encoded, secret);
  const parts = [`${STICKY_BINDING_COOKIE_NAME}=${encoded}.${sig}`, "Path=/", `Max-Age=${ttl}`, "HttpOnly"];
  if (options.secure !== false) parts.push("Secure");
  parts.push("SameSite=Lax");
  const cleanDomain = options.domain?.trim();
  if (cleanDomain && SAFE_DOMAIN_RE.test(cleanDomain)) parts.push(`Domain=${cleanDomain}`);
  return parts.join("; ");
}

function extractRawStickyCookie(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  let found: string | null = null;
  for (const segment of cookieHeader.split(";")) {
    const eq = segment.indexOf("=");
    if (eq === -1) continue;
    if (segment.slice(0, eq).trim() !== STICKY_BINDING_COOKIE_NAME) continue;
    if (found !== null) return null; // Reject duplicate cookie names to prevent ambiguity.
    found = segment.slice(eq + 1).trim() || null;
  }
  return found;
}

function parseStickyPayload(encoded: string, nowSec: number): StickyBindingPayload | null {
  const decodedBytes = fromBase64Url(encoded);
  if (!decodedBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(decodedBytes)) as Partial<StickyBindingPayload>;
    const validIds =
      typeof parsed.c === "string" && parsed.c.length > 0 && typeof parsed.f === "string" && parsed.f.length > 0;
    const validExp = typeof parsed.exp === "number" && Number.isFinite(parsed.exp) && parsed.exp > nowSec;
    if (!validIds || !validExp) return null;
    const out: StickyBindingPayload = { c: parsed.c!, f: parsed.f!, exp: parsed.exp! };
    return assignOptionalFields(out, parsed);
  } catch {
    return null;
  }
}

/** Verify and decode `__kcf_sb` from an incoming `Cookie` header. Returns `null` if invalid/tampered/expired. */
export async function verifyStickyBindingCookie(
  cookieHeader: string | null | undefined,
  secret: string | undefined | null,
  nowSec: number = Math.floor(Date.now() / 1000),
  previousSecret?: string | null,
): Promise<StickyBindingPayload | null> {
  if (!secret && !previousSecret) return null;
  const token = extractRawStickyCookie(cookieHeader);
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const encoded = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const secrets = [secret, previousSecret].filter((s): s is string => Boolean(s));
  let matched = false;
  for (const candidate of secrets) {
    if (constantTimeEqual(providedSig, await hmacSha256(encoded, candidate))) {
      matched = true;
      break;
    }
  }
  if (!matched) return null;
  return parseStickyPayload(encoded, nowSec);
}
