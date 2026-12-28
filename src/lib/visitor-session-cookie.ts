/**
 * @module src/lib/visitor-session-cookie
 * Host-only same-domain First-Party Cookies (`_tc_vid` and HMAC-signed `_tc_attr`)
 * carrying visitor identity, inherited entry ad-platform parameters, and bounded
 * cross-page journey trail (A -> B -> C -> D) with zero hot-path D1/DO/KV reads.
 */
import type { Env } from "../types";

export const VISITOR_COOKIE_NAME = "_tc_vid";
export const ATTR_COOKIE_NAME = "_tc_attr";
const COOKIE_MAX_AGE_SEC = 30 * 86_400; // 30 days
const MAX_TRAIL_HOPS = 8;
const MAX_ATTR_COOKIE_BYTES = 1024;
const SAFE_VID_RE = /^[A-Za-z0-9._-]{6,64}$/;

export interface VisitorEntryParams {
  gclid?: string;
  fbclid?: string;
  ttclid?: string;
  externalId?: string;
  sourceId?: string;
  campaignId?: string;
  sub1?: string;
  sub2?: string;
  sub3?: string;
  sub4?: string;
  sub5?: string;
  entryLandingId?: string;
  entryTs?: number;
}

export interface VisitorTrailHop {
  lid: string;
  ts: number;
}

export interface VisitorAttrPayload {
  entry: VisitorEntryParams;
  trail: VisitorTrailHop[];
  activeClickId?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): Uint8Array | null {
  try {
    const padded = b64.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((b64.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function resolveCookieSecrets(env: Partial<Env> | undefined): string[] {
  const list = [env?.CLICK_TOKEN_SECRET, env?.CLICK_TOKEN_SECRET_PREVIOUS, env?.ADMIN_JWT_SECRET]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter((s) => s.length > 0);
  return [...new Set(list)];
}

async function signAttr(secret: string, encoded: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(`vattr:${encoded}`));
  return toBase64Url(new Uint8Array(sig));
}

async function verifyAttrSig(secrets: string[], encoded: string, sig: string): Promise<boolean> {
  const sigBytes = fromBase64Url(sig);
  if (!sigBytes) return false;
  for (const secret of secrets) {
    const expected = fromBase64Url(await signAttr(secret, encoded));
    if (expected && timingSafeEqual(sigBytes, expected)) return true;
  }
  return false;
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function trimParam(url: URL, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = url.searchParams.get(key)?.trim();
    if (val) return val.slice(0, 128);
  }
  return undefined;
}

/** Reads the host-only `_tc_vid` visitor ID cookie if present and syntactically valid. */
export function readVisitorIdCookie(request: Request): string | null {
  const raw = readCookie(request.headers.get("cookie"), VISITOR_COOKIE_NAME);
  return raw && SAFE_VID_RE.test(raw) ? raw : null;
}

/** Generates a compact URL-safe visitor ID (`vid_<16hex>`). */
export function newVisitorId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `vid_${hex}`;
}

/** Builds a host-only `Set-Cookie` header for `_tc_vid` (30-day TTL, HttpOnly, SameSite=Lax). */
export function mintVisitorIdCookie(vid: string, isHttps: boolean): string {
  const parts = [
    `${VISITOR_COOKIE_NAME}=${vid}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${COOKIE_MAX_AGE_SEC}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

const ENTRY_PARAM_MAP: ReadonlyArray<[Exclude<keyof VisitorEntryParams, "entryTs">, readonly string[]]> = [
  ["gclid", ["gclid"]],
  ["fbclid", ["fbclid"]],
  ["ttclid", ["ttclid"]],
  ["externalId", ["external_id", "ext_id"]],
  ["sourceId", ["source", "source_id"]],
  ["sub1", ["sub_id_1", "sub1"]],
  ["sub2", ["sub_id_2", "sub2"]],
  ["sub3", ["sub_id_3", "sub3"]],
  ["sub4", ["sub_id_4", "sub4"]],
  ["sub5", ["sub_id_5", "sub5"]],
];

/** Extracts explicit inbound ad-platform click parameters from an incoming URL; returns null if none present. */
export function extractEntryAdParams(
  url: URL,
  extras?: { landingId?: string; campaignId?: string; sourceId?: string; nowSec?: number },
): VisitorEntryParams | null {
  const entry: VisitorEntryParams = {};
  let hasAny = false;
  for (const [field, keys] of ENTRY_PARAM_MAP) {
    const val = trimParam(url, ...keys);
    if (val) {
      entry[field] = val;
      hasAny = true;
    }
  }
  if (extras?.sourceId && !entry.sourceId) {
    entry.sourceId = extras.sourceId;
    hasAny = true;
  }
  if (!hasAny) return null;
  entry.entryTs = extras?.nowSec ?? Math.floor(Date.now() / 1000);
  if (extras?.campaignId) entry.campaignId = extras.campaignId;
  if (extras?.landingId) entry.entryLandingId = extras.landingId;
  return entry;
}

function hasPrimaryAdClickId(entry: VisitorEntryParams): boolean {
  return Boolean(entry.gclid || entry.fbclid || entry.ttclid || entry.externalId);
}

/** Merges new entry ad params and/or a landing hop into existing `_tc_attr` state (deduplicating reloads). */
export function mergeVisitorAttr(
  existing: VisitorAttrPayload | null,
  update: { entry?: VisitorEntryParams | null; landingId?: string; activeClickId?: string; nowSec?: number },
): VisitorAttrPayload {
  const nowSec = update.nowSec ?? Math.floor(Date.now() / 1000);
  const prevEntry = existing?.entry ?? {};
  const entry: VisitorEntryParams = update.entry
    ? hasPrimaryAdClickId(update.entry)
      ? { ...update.entry }
      : { ...prevEntry, ...update.entry }
    : { ...prevEntry };
  const trail: VisitorTrailHop[] = existing?.trail ? existing.trail.map((h) => ({ ...h })) : [];
  if (update.landingId) {
    const last = trail[trail.length - 1];
    if (!last || last.lid !== update.landingId) {
      trail.push({ lid: update.landingId, ts: nowSec });
    }
  }
  const boundedTrail = trail.length > MAX_TRAIL_HOPS ? trail.slice(trail.length - MAX_TRAIL_HOPS) : trail;
  const activeClickId = update.activeClickId ?? existing?.activeClickId;
  return {
    entry,
    trail: boundedTrail,
    ...(activeClickId ? { activeClickId } : {}),
  };
}

function decodeAttrPayload(encoded: string): VisitorAttrPayload | null {
  const bytes = fromBase64Url(encoded);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(decoder.decode(bytes)) as VisitorAttrPayload;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.trail)) return null;
    return {
      entry: parsed.entry && typeof parsed.entry === "object" ? parsed.entry : {},
      trail: parsed.trail.slice(-MAX_TRAIL_HOPS),
      ...(typeof parsed.activeClickId === "string" ? { activeClickId: parsed.activeClickId } : {}),
    };
  } catch {
    return null;
  }
}

/** Verifies and decodes the HMAC-signed `_tc_attr` cookie; fails closed to null on tamper or error. */
export async function readVisitorAttrCookie(
  env: Partial<Env> | undefined,
  request: Request,
): Promise<VisitorAttrPayload | null> {
  const raw = readCookie(request.headers.get("cookie"), ATTR_COOKIE_NAME);
  if (!raw) return null;
  const secrets = resolveCookieSecrets(env);
  if (!secrets.length) return null;
  const parts = raw.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!(await verifyAttrSig(secrets, parts[0], parts[1]))) return null;
  return decodeAttrPayload(parts[0]);
}

/** Signs and builds the `_tc_attr` Set-Cookie header, trimming oldest trail hops to stay <= 1024 bytes. */
export async function mintVisitorAttrCookie(
  env: Partial<Env> | undefined,
  payload: VisitorAttrPayload,
  isHttps: boolean,
): Promise<string | null> {
  const secrets = resolveCookieSecrets(env);
  if (!secrets.length) return null;
  const draft: VisitorAttrPayload = {
    entry: payload.entry,
    trail: payload.trail.slice(-MAX_TRAIL_HOPS),
    ...(payload.activeClickId ? { activeClickId: payload.activeClickId } : {}),
  };
  let encoded = toBase64Url(encoder.encode(JSON.stringify(draft)));
  let sig = await signAttr(secrets[0], encoded);
  while (
    encoder.encode(`${ATTR_COOKIE_NAME}=${encoded}.${sig}`).length > MAX_ATTR_COOKIE_BYTES &&
    draft.trail.length > 0
  ) {
    draft.trail.shift();
    encoded = toBase64Url(encoder.encode(JSON.stringify(draft)));
    sig = await signAttr(secrets[0], encoded);
  }
  if (encoder.encode(`${ATTR_COOKIE_NAME}=${encoded}.${sig}`).length > MAX_ATTR_COOKIE_BYTES) return null;
  const parts = [
    `${ATTR_COOKIE_NAME}=${encoded}.${sig}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${COOKIE_MAX_AGE_SEC}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}
