/**
 * @module src/lib/cta-beacon-token
 * HMAC-SHA256 signed CTA beacon token minting/verification (binding edge-issued clickId,
 * campaignId, landingId, offerId, and fromC flag) plus mark-only client bot signal scoring.
 */
import type { Env } from "../types";

export interface CtaBeaconTokenPayload {
  clk: string;
  cid?: string;
  lid?: string;
  oid?: string;
  fromC?: boolean;
  iat: number;
  exp: number;
}

export interface ClientBotSignals {
  wd?: unknown;
  hl?: unknown;
  tz?: unknown;
  vp?: unknown;
  dwellMs?: unknown;
  scrollPct?: unknown;
  hasPointer?: unknown;
  fastClick?: unknown;
}

export interface ClientBotEvaluation {
  flags: string[];
  score: number;
}

const DEFAULT_CTA_TOKEN_TTL_SEC = 1800; // 30 minutes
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

function resolveSecrets(env: Partial<Env> | undefined): string[] {
  const list = [env?.CLICK_TOKEN_SECRET, env?.CLICK_TOKEN_SECRET_PREVIOUS, env?.ADMIN_JWT_SECRET]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter((s) => s.length > 0);
  return [...new Set(list)];
}

async function signData(secret: string, encoded: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(`ctab:${encoded}`));
  return toBase64Url(new Uint8Array(sig));
}

async function verifySig(secrets: string[], encoded: string, sig: string): Promise<boolean> {
  const sigBytes = fromBase64Url(sig);
  if (!sigBytes) return false;
  for (const secret of secrets) {
    const expected = fromBase64Url(await signData(secret, encoded));
    if (expected && timingSafeEqual(sigBytes, expected)) return true;
  }
  return false;
}

/** Mints a short-lived HMAC-signed token binding the edge-issued clickId and landing context. */
export async function mintCtaBeaconToken(
  env: Partial<Env> | undefined,
  opts: {
    clickId: string;
    campaignId?: string | null;
    landingId?: string | null;
    offerId?: string | null;
    fromC?: boolean;
    ttlSec?: number;
    nowSec?: number;
  },
): Promise<string | null> {
  const secrets = resolveSecrets(env);
  if (!secrets.length || !opts.clickId) return null;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, Math.min(86_400, Math.floor(opts.ttlSec ?? DEFAULT_CTA_TOKEN_TTL_SEC)));
  const payload: CtaBeaconTokenPayload = {
    clk: opts.clickId,
    ...(opts.campaignId ? { cid: String(opts.campaignId) } : {}),
    ...(opts.landingId ? { lid: String(opts.landingId) } : {}),
    ...(opts.offerId ? { oid: String(opts.offerId) } : {}),
    ...(opts.fromC !== undefined ? { fromC: Boolean(opts.fromC) } : {}),
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encoded = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await signData(secrets[0], encoded);
  return `${encoded}.${sig}`;
}

function decodeCtaPayload(
  encoded: string,
  expectedClickId: string,
  nowSec: number,
): { ok: true; payload: CtaBeaconTokenPayload } | { ok: false } {
  const bytes = fromBase64Url(encoded);
  if (!bytes) return { ok: false };
  try {
    const payload = JSON.parse(decoder.decode(bytes)) as CtaBeaconTokenPayload;
    if (!payload?.clk || payload.clk !== expectedClickId) return { ok: false };
    if (typeof payload.exp !== "number" || payload.exp <= nowSec) return { ok: false };
    return { ok: true, payload };
  } catch {
    return { ok: false };
  }
}

/** Verifies a signed CTA beacon token and confirms it matches the claimed clickId. */
export async function verifyCtaBeaconToken(
  env: Partial<Env> | undefined,
  token: string | null | undefined,
  expectedClickId: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; payload: CtaBeaconTokenPayload } | { ok: false }> {
  if (!token) return { ok: false };
  const secrets = resolveSecrets(env);
  if (!secrets.length) return { ok: false };
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false };
  if (!(await verifySig(secrets, parts[0], parts[1]))) return { ok: false };
  return decodeCtaPayload(parts[0], expectedClickId, nowSec);
}

function isFastClickSignal(signals: ClientBotSignals): boolean {
  if (signals.fastClick === true) return true;
  const dwell = signals.dwellMs;
  return typeof dwell === "number" && Number.isFinite(dwell) && dwell >= 0 && dwell < 150;
}

function isTzMismatch(signals: ClientBotSignals, cfTimezone?: string | null): boolean {
  const clientTz = typeof signals.tz === "string" ? signals.tz.trim().toLowerCase() : "";
  const edgeTz = typeof cfTimezone === "string" ? cfTimezone.trim().toLowerCase() : "";
  return Boolean(clientTz && edgeTz && clientTz !== edgeTz);
}

/** Evaluates passive client-side bot signals into mark-only flags and a 0..100 score (never blocks). */
export function evaluateClientBotSignals(
  signals: ClientBotSignals | null | undefined,
  cfTimezone?: string | null,
): ClientBotEvaluation {
  if (!signals || typeof signals !== "object") return { flags: [], score: 0 };
  const rules: Array<[boolean, string, number]> = [
    [signals.wd === true, "webdriver", 45],
    [signals.hl === true || signals.vp === "0x0", "headless", 30],
    [isFastClickSignal(signals), "fast_click", 20],
    [signals.hasPointer === false, "no_pointer", 15],
    [isTzMismatch(signals, cfTimezone), "tz_mismatch", 10],
  ];
  const flags: string[] = [];
  let score = 0;
  for (const [hit, flag, pts] of rules) {
    if (hit) {
      flags.push(flag);
      score += pts;
    }
  }
  return { flags, score: Math.min(100, score) };
}
