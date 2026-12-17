/**
 * @module shared/visitor-history-cookie
 * First-party visitor history cookie (`__trk_vh`) encoding, decoding, and size-bounded compaction.
 */
// visitor-history-cookie.ts —— 全站共享加密访客历史 Cookie（__trk_vh）协议实现。
//
// 纯 WebCrypto、零外部依赖；模块顶层不实例化 TextEncoder / TextDecoder 或访问 crypto，
// 保持与 shared/click-id.ts 相同的受限沙箱兼容性。

/** Cookie name storing compact visitor campaign/offer history. */
export const VISITOR_HISTORY_COOKIE_NAME = "__trk_vh";
/** Binary/JSON format version of the visitor history cookie. */
export const VISITOR_HISTORY_VERSION = 1 as const;
/** Maximum number of recent visit entries retained in the cookie. */
export const VISITOR_HISTORY_MAX_ENTRIES = 5;
/** Maximum UTF-8 byte length for the encoded cookie value. */
export const VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES = 1024;
/** Default 30-day cookie TTL in seconds. */
export const VISITOR_HISTORY_DEFAULT_TTL_SEC = 2592000;

/** Default apex domains eligible for shared visitor history cookies. */
export const DEFAULT_SHARED_COOKIE_ROOTS = ["isuyee.com", "suyee.org", "isenmy.com", "liveandletsfly.info"] as const;

const HKDF_SALT = "trk-vh-salt-v1";
const HKDF_INFO = "trk-vh-aes-gcm-v1";
const AAD_PREFIX = "trk-vh:v1:";
const TOKEN_PREFIX = "vh1";
const MIN_SECRET_LENGTH = 32;
const MAX_SECRET_LENGTH = 4096;
const MAX_ID_LENGTH = 64;
const VID_RE = /^[0-9a-f]{16}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]*$/;

/** Single recorded campaign/offer visit entry in the visitor history cookie. */
export interface VisitorHistoryEntry {
  campaignId: string;
  offerId: string;
  landingId: string;
  ts: number;
}

/** Decoded visitor history cookie payload. */
export interface VisitorHistoryState {
  v: 1;
  vid: string;
  history: VisitorHistoryEntry[];
}

type SerializedTuple = [string, string, string, number];

interface SerializedPayload {
  v: 1;
  vid: string;
  h: SerializedTuple[];
}

function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(new TextEncoder().encode(value));
}

function decodeUtf8(bytes: ArrayBuffer): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64URL_RE.test(value) || value.length % 4 === 1) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    if (toBase64Url(bytes) !== value) return null;
    return bytes;
  } catch {
    return null;
  }
}

function validSecret(secret: string | undefined): secret is string {
  return typeof secret === "string" && secret.trim().length >= MIN_SECRET_LENGTH && secret.length <= MAX_SECRET_LENGTH;
}

function sanitizeId(value: string | undefined): string {
  if (typeof value !== "string" || value.length === 0) return "";
  let clean = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) clean += value[i];
  }
  return clean.trim().slice(0, MAX_ID_LENGTH);
}

function normalizeTimestamp(ts: number | undefined): number {
  const raw = ts ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(raw) || raw < 0) return Math.floor(Date.now() / 1000);
  return Math.floor(raw);
}

function normalizeHost(raw: string): string {
  let host = raw.trim().toLowerCase();
  if (!host) return "";
  if (host.startsWith("[")) {
    const closing = host.indexOf("]");
    if (closing !== -1) host = host.slice(1, closing);
  } else {
    const firstColon = host.indexOf(":");
    const lastColon = host.lastIndexOf(":");
    if (firstColon !== -1 && firstColon === lastColon) {
      host = host.slice(0, firstColon);
    }
  }
  return host.replace(/\.+$/, "");
}

function isLocalOrIpHost(host: string): boolean {
  if (!host || host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.includes(":") || IPV4_RE.test(host)) return true;
  return false;
}

async function deriveAesGcmKey(secret: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encodeUtf8(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encodeUtf8(HKDF_SALT),
      info: encodeUtf8(HKDF_INFO),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

function isValidSerializedId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_ID_LENGTH && PRINTABLE_ASCII_RE.test(value);
}

function parseSerializedEntry(item: unknown): VisitorHistoryEntry | null {
  if (!Array.isArray(item) || item.length !== 4) return null;
  const [c, o, l, ts] = item;
  if (!isValidSerializedId(c) || !isValidSerializedId(o) || !isValidSerializedId(l)) return null;
  if (typeof ts !== "number" || !Number.isSafeInteger(ts) || ts < 0) return null;
  return { campaignId: c, offerId: o, landingId: l, ts };
}

function parseSerializedPayload(raw: unknown): VisitorHistoryState | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length !== 3 || obj.v !== VISITOR_HISTORY_VERSION) return null;
  if (typeof obj.vid !== "string" || !VID_RE.test(obj.vid)) return null;
  if (!Array.isArray(obj.h) || obj.h.length > VISITOR_HISTORY_MAX_ENTRIES) return null;

  const history: VisitorHistoryEntry[] = [];
  for (const item of obj.h) {
    const entry = parseSerializedEntry(item);
    if (!entry) return null;
    history.push(entry);
  }
  return { v: VISITOR_HISTORY_VERSION, vid: obj.vid, history };
}

/** Mint a 16-char lowercase hex anonymous visitor id from 8 random bytes. */
export function createAnonymousVisitorId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Resolve shared parent cookie domain (e.g. '.isuyee.com') or null for host-only cookies. */
export function resolveSharedCookieDomain(
  hostname: string,
  sharedRoots: readonly string[] = DEFAULT_SHARED_COOKIE_ROOTS,
): string | null {
  if (typeof hostname !== "string") return null;
  const normalized = normalizeHost(hostname);
  if (isLocalOrIpHost(normalized)) return null;

  for (const rawRoot of sharedRoots) {
    const root = normalizeHost(rawRoot);
    if (!root || isLocalOrIpHost(root)) continue;
    if (normalized === root || normalized.endsWith(`.${root}`)) {
      return `.${root}`;
    }
  }
  return null;
}

/** Upsert a visit into visitor history (LRU dedup by (campaignId, offerId, landingId), capped at maxEntries). */
export function recordVisitorHistory(
  current: VisitorHistoryState | null,
  visit: { campaignId?: string; offerId?: string; landingId?: string; ts?: number },
  opts?: { maxEntries?: number },
): VisitorHistoryState {
  const maxEntries = Math.max(
    1,
    Math.min(VISITOR_HISTORY_MAX_ENTRIES, Math.floor(opts?.maxEntries ?? VISITOR_HISTORY_MAX_ENTRIES)),
  );
  const vid = current && VID_RE.test(current.vid) ? current.vid : createAnonymousVisitorId();
  const nextEntry: VisitorHistoryEntry = {
    campaignId: sanitizeId(visit.campaignId),
    offerId: sanitizeId(visit.offerId),
    landingId: sanitizeId(visit.landingId),
    ts: normalizeTimestamp(visit.ts),
  };

  const existing = current?.history ?? [];
  const filtered = existing.filter(
    (entry) =>
      entry.campaignId !== nextEntry.campaignId ||
      entry.offerId !== nextEntry.offerId ||
      entry.landingId !== nextEntry.landingId,
  );

  return {
    v: VISITOR_HISTORY_VERSION,
    vid,
    history: [nextEntry, ...filtered].slice(0, maxEntries),
  };
}

function entryMatchesTargets(
  entry: VisitorHistoryEntry,
  campaignId: string,
  offerId: string,
  landingId: string,
): boolean {
  if (campaignId && entry.campaignId !== campaignId) return false;
  if (offerId && entry.offerId !== offerId) return false;
  if (landingId && entry.landingId !== landingId) return false;
  return true;
}

/** Pure 0-I/O fast dedup check against decrypted visitor history. */
export function hasRecentVisit(
  state: VisitorHistoryState | null,
  match: { campaignId?: string; offerId?: string; landingId?: string; ttlSeconds: number; nowSec?: number },
): boolean {
  if (!state || state.history.length === 0) return false;
  if (!Number.isFinite(match.ttlSeconds) || match.ttlSeconds < 0) return false;

  const campaignId = sanitizeId(match.campaignId);
  const offerId = sanitizeId(match.offerId);
  const landingId = sanitizeId(match.landingId);
  if (!campaignId && !offerId && !landingId) return false;

  const nowSec = normalizeTimestamp(match.nowSec);
  return state.history.some((entry) => {
    if (!entryMatchesTargets(entry, campaignId, offerId, landingId)) return false;
    const age = nowSec - entry.ts;
    return age >= 0 && age <= match.ttlSeconds;
  });
}

/** Encrypt visitor history state using HKDF-SHA256 + AES-256-GCM bound to domainScope AAD. */
export async function encryptVisitorHistory(
  state: VisitorHistoryState,
  secret: string,
  domainScope: string,
): Promise<string> {
  if (!validSecret(secret)) {
    throw new Error("Visitor history secret must be at least 32 characters");
  }
  if (typeof domainScope !== "string" || domainScope.trim().length === 0) {
    throw new Error("Visitor history domainScope must be non-empty");
  }
  if (state.v !== VISITOR_HISTORY_VERSION || !VID_RE.test(state.vid)) {
    throw new Error("Invalid visitor history state");
  }

  const compact: SerializedPayload = {
    v: VISITOR_HISTORY_VERSION,
    vid: state.vid,
    h: state.history
      .slice(0, VISITOR_HISTORY_MAX_ENTRIES)
      .map((entry) => [
        sanitizeId(entry.campaignId),
        sanitizeId(entry.offerId),
        sanitizeId(entry.landingId),
        normalizeTimestamp(entry.ts),
      ]),
  };

  const plaintext = encodeUtf8(JSON.stringify(compact));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        tagLength: 128,
        additionalData: encodeUtf8(AAD_PREFIX + domainScope),
      },
      await deriveAesGcmKey(secret, "encrypt"),
      plaintext,
    ),
  );

  const token = `${TOKEN_PREFIX}.${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
  if (encodeUtf8(token).byteLength > VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES) {
    throw new Error(`Visitor history token exceeds ${VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES} bytes`);
  }
  return token;
}

function parseTokenEnvelope(
  token: string,
): { iv: Uint8Array<ArrayBuffer>; ciphertext: Uint8Array<ArrayBuffer> } | null {
  if (typeof token !== "string" || token.length === 0 || token.length > VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;
  const iv = fromBase64Url(parts[1]!);
  const ciphertext = fromBase64Url(parts[2]!);
  if (!iv || !ciphertext || iv.length !== 12 || ciphertext.length <= 16) return null;
  return { iv, ciphertext };
}

async function tryDecryptWithSecrets(
  iv: Uint8Array<ArrayBuffer>,
  ciphertext: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
  secrets: readonly (string | undefined)[],
): Promise<ArrayBuffer | null> {
  for (const secret of secrets) {
    if (!validSecret(secret)) continue;
    try {
      return await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, tagLength: 128, additionalData: aad },
        await deriveAesGcmKey(secret, "decrypt"),
        ciphertext,
      );
    } catch {
      // Fallback to previousSecret during zero-downtime key rotation.
    }
  }
  return null;
}

/** Decrypt visitor history cookie with optional previousSecret rotation fallback; never throws. */
export async function decryptVisitorHistory(
  token: string,
  currentSecret: string,
  previousSecret: string | undefined,
  domainScope: string,
): Promise<VisitorHistoryState | null> {
  if (typeof domainScope !== "string" || domainScope.trim().length === 0) return null;
  const envelope = parseTokenEnvelope(token);
  if (!envelope) return null;

  const aad = encodeUtf8(AAD_PREFIX + domainScope);
  const plaintext = await tryDecryptWithSecrets(envelope.iv, envelope.ciphertext, aad, [currentSecret, previousSecret]);
  if (!plaintext) return null;

  try {
    return parseSerializedPayload(JSON.parse(decodeUtf8(plaintext)));
  } catch {
    return null;
  }
}

/** Extract a named cookie value from an HTTP Cookie header. */
export function readCookieValue(
  cookieHeader: string | null | undefined,
  name: string = VISITOR_HISTORY_COOKIE_NAME,
): string | null {
  if (typeof cookieHeader !== "string" || cookieHeader.length === 0 || !name) return null;
  const pairs = cookieHeader.split(";");
  for (const rawPair of pairs) {
    const eqIndex = rawPair.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = rawPair.slice(0, eqIndex).trim();
    if (key === name) {
      return rawPair.slice(eqIndex + 1).trim();
    }
  }
  return null;
}

/** Format Set-Cookie header value for __trk_vh. */
export function formatVisitorHistorySetCookie(
  token: string,
  opts?: { domain?: string | null; maxAgeSeconds?: number; secure?: boolean },
): string {
  const maxAge = Math.max(0, Math.floor(opts?.maxAgeSeconds ?? VISITOR_HISTORY_DEFAULT_TTL_SEC));
  let header = `${VISITOR_HISTORY_COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`;
  if (opts?.domain) {
    header += `; Domain=${opts.domain}`;
  }
  if (opts?.secure !== false) {
    header += "; Secure";
  }
  return header;
}

/** Decide whether setting/updating __trk_vh must be suppressed for privacy/consent compliance. */
export function shouldSuppressVisitorCookie(
  headers: Headers | { get(name: string): string | null },
  opts?: { allowCollectingData?: boolean; honorGpc?: boolean },
): boolean {
  if (opts?.allowCollectingData === false) return true;
  if (opts?.honorGpc !== false) {
    const gpc = headers.get("Sec-GPC")?.trim();
    const dnt = headers.get("DNT")?.trim();
    if (gpc === "1" || dnt === "1") return true;
  }
  const consent = readCookieValue(headers.get("Cookie"), "tc_consent");
  if (consent?.toLowerCase() === "denied") return true;
  return false;
}
