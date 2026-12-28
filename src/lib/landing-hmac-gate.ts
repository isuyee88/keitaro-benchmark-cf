/**
 * landing-hmac-gate.ts —— Phase 3 无 URL 密钥 HMAC 一次性门禁 + HttpOnly 会话 Cookie。
 *
 * 设计要点：
 * 1. HMAC-SHA256 签名短效令牌（jti + landingId + clickId + exp），支持双密钥平滑轮换；
 * 2. HEAD / Purpose: prefetch / Bot 预加载不消耗一次性 jti；
 * 3. 验证通过后签发 `__lp_sess` HttpOnly 签名 Cookie，跨 A/B 变体与 Preload 保持会话；
 * 4. 未授权访问按 `gate_block_action`（403 / safe_html / redirect）拦截，绝不泄露门禁密钥进 URL。
 */
import type { Env } from "../types";
import { isLikelyBot } from "./dimensions";

export const LANDING_GATE_COOKIE_NAME = "__lp_sess";
export const DEFAULT_GATE_TTL_SEC = 900;
const MIN_GATE_TTL_SEC = 60;
const MAX_GATE_TTL_SEC = 86_400;
const JTI_KV_PREFIX = "lp_gate_jti:";

export type LandingGateMode = "off" | "hmac_cookie";
export type LandingGateBlockAction = "403" | "safe_html" | "redirect";

export interface LandingGatePolicy {
  landingId: string;
  gate_enabled?: number | boolean | null;
  gate_mode?: string | null;
  gate_block_action?: string | null;
  gate_fallback_url?: string | null;
  gate_safe_html?: string | null;
  gate_ttl_seconds?: number | null;
}

export interface LandingGateTokenPayload {
  jti: string;
  lid: string;
  cid?: string;
  clk?: string;
  iat: number;
  exp: number;
}

export interface LandingSessionPayload {
  lid: string;
  clk?: string;
  scope?: "landing" | "domain";
  host?: string;
  iat: number;
  exp: number;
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

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function resolveGateSecrets(env: Partial<Env> | undefined): string[] {
  const candidates = [env?.CLICK_TOKEN_SECRET, env?.CLICK_TOKEN_SECRET_PREVIOUS, env?.ADMIN_JWT_SECRET]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter((s) => s.length > 0);
  return [...new Set(candidates)];
}

async function signHmacSha256(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return toBase64Url(new Uint8Array(sig));
}

async function verifyHmacWithSecrets(secrets: string[], data: string, sigB64: string): Promise<boolean> {
  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return false;
  for (const secret of secrets) {
    const expectedB64 = await signHmacSha256(secret, data);
    const expectedBytes = fromBase64Url(expectedB64);
    if (expectedBytes && timingSafeEqualBytes(sigBytes, expectedBytes)) return true;
  }
  return false;
}

export function clampGateTtl(raw: number | null | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_GATE_TTL_SEC;
  return Math.max(MIN_GATE_TTL_SEC, Math.min(MAX_GATE_TTL_SEC, Math.floor(raw)));
}

export function isGateEnabled(policy: LandingGatePolicy): boolean {
  return Boolean(policy.gate_enabled) && policy.gate_mode !== "off";
}

export function isPrefetchOrHeadRequest(request: Request): boolean {
  if (request.method === "HEAD") return true;
  const purpose = (request.headers.get("purpose") ?? "").toLowerCase();
  const secPurpose = (request.headers.get("sec-purpose") ?? "").toLowerCase();
  const xMoz = (request.headers.get("x-moz") ?? "").toLowerCase();
  if (purpose.includes("prefetch") || secPurpose.includes("prefetch") || xMoz.includes("prefetch")) return true;
  const ua = request.headers.get("user-agent") ?? "";
  return Boolean(ua && isLikelyBot(ua));
}

export async function mintLandingGateToken(
  env: Partial<Env> | undefined,
  opts: { landingId: string; campaignId?: string; clickId?: string; ttlSec?: number; nowSec?: number },
): Promise<string | null> {
  const secrets = resolveGateSecrets(env);
  if (!secrets.length) return null;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = clampGateTtl(opts.ttlSec);
  const payload: LandingGateTokenPayload = {
    jti: crypto.randomUUID(),
    lid: String(opts.landingId),
    ...(opts.campaignId ? { cid: String(opts.campaignId) } : {}),
    ...(opts.clickId ? { clk: String(opts.clickId) } : {}),
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encoded = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await signHmacSha256(secrets[0], encoded);
  return `${encoded}.${sig}`;
}

function decodeGatePayload(
  encoded: string,
  expectedLandingId: string | undefined,
  nowSec: number,
): { ok: true; payload: LandingGateTokenPayload } | { ok: false; reason: string } {
  const rawBytes = fromBase64Url(encoded);
  if (!rawBytes) return { ok: false, reason: "bad_payload" };
  try {
    const payload = JSON.parse(decoder.decode(rawBytes)) as LandingGateTokenPayload;
    if (!payload?.jti || !payload?.lid || typeof payload.exp !== "number") return { ok: false, reason: "bad_claims" };
    if (payload.exp <= nowSec) return { ok: false, reason: "expired" };
    if (expectedLandingId && String(payload.lid) !== String(expectedLandingId)) {
      return { ok: false, reason: "landing_mismatch" };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, reason: "bad_json" };
  }
}

export async function verifyLandingGateToken(
  env: Partial<Env> | undefined,
  token: string | null | undefined,
  expectedLandingId?: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; payload: LandingGateTokenPayload } | { ok: false; reason: string }> {
  if (!token || !token.includes(".")) return { ok: false, reason: "malformed" };
  const secrets = resolveGateSecrets(env);
  if (!secrets.length) return { ok: false, reason: "secret_missing" };
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return { ok: false, reason: "malformed" };
  if (!(await verifyHmacWithSecrets(secrets, encoded, sig))) return { ok: false, reason: "bad_sig" };
  return decodeGatePayload(encoded, expectedLandingId, nowSec);
}

export async function consumeGateJti(kv: KVNamespace | undefined, jti: string, ttlSec: number): Promise<boolean> {
  if (!kv) return true;
  const key = `${JTI_KV_PREFIX}${jti}`;
  const existing = await kv.get(key);
  if (existing !== null) return false;
  await kv.put(key, "1", { expirationTtl: Math.max(MIN_GATE_TTL_SEC, clampGateTtl(ttlSec)) });
  return true;
}

export async function mintLandingSessionCookie(
  env: Partial<Env> | undefined,
  opts: {
    landingId: string;
    clickId?: string;
    scope?: "landing" | "domain";
    host?: string;
    ttlSec?: number;
    isHttps?: boolean;
    nowSec?: number;
  },
): Promise<string | null> {
  const secrets = resolveGateSecrets(env);
  if (!secrets.length) return null;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = clampGateTtl(opts.ttlSec);
  const cleanHost = opts.host?.trim().toLowerCase();
  const payload: LandingSessionPayload = {
    lid: String(opts.landingId),
    ...(opts.clickId ? { clk: String(opts.clickId) } : {}),
    ...(opts.scope === "domain" && cleanHost ? { scope: "domain", host: cleanHost } : {}),
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encoded = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await signHmacSha256(secrets[0], `sess:${encoded}`);
  const parts = [
    `${LANDING_GATE_COOKIE_NAME}=${encoded}.${sig}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${ttl}`,
  ];
  if (opts.isHttps !== false) parts.push("Secure");
  return parts.join("; ");
}

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function matchesSessionScope(payload: LandingSessionPayload, expectedLandingId: string, requestUrl: string): boolean {
  if (String(payload.lid) === String(expectedLandingId)) return true;
  const reqHost = new URL(requestUrl).hostname.toLowerCase();
  return payload.scope === "domain" && Boolean(payload.host) && payload.host === reqHost;
}

export async function verifyLandingSessionCookie(
  env: Partial<Env> | undefined,
  request: Request,
  expectedLandingId: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ valid: true; clickId?: string } | { valid: false }> {
  const rawCookie = readCookieValue(request.headers.get("cookie"), LANDING_GATE_COOKIE_NAME);
  if (!rawCookie || !rawCookie.includes(".")) return { valid: false };
  const secrets = resolveGateSecrets(env);
  if (!secrets.length) return { valid: false };
  const parts = rawCookie.split(".");
  if (parts.length !== 2) return { valid: false };
  const [encoded, sig] = parts;
  if (!encoded || !sig || !(await verifyHmacWithSecrets(secrets, `sess:${encoded}`, sig))) return { valid: false };
  const bytes = fromBase64Url(encoded);
  if (!bytes) return { valid: false };
  try {
    const payload = JSON.parse(decoder.decode(bytes)) as LandingSessionPayload;
    if (typeof payload?.exp !== "number" || payload.exp <= nowSec) return { valid: false };
    if (!matchesSessionScope(payload, expectedLandingId, request.url)) return { valid: false };
    return { valid: true, clickId: payload.clk };
  } catch {
    return { valid: false };
  }
}

function isSafeHttpRedirectUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function buildGateBlockResponse(policy: LandingGatePolicy): Response {
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  if (policy.gate_block_action === "redirect" && isSafeHttpRedirectUrl(policy.gate_fallback_url)) {
    return new Response(null, { status: 302, headers: { ...headers, Location: policy.gate_fallback_url } });
  }
  if (policy.gate_block_action === "safe_html" && policy.gate_safe_html) {
    return new Response(policy.gate_safe_html, {
      status: 200,
      headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
    });
  }
  return new Response("Forbidden", {
    status: 403,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}

async function tryWashUrlGateToken(
  env: Partial<Env> | undefined,
  policy: LandingGatePolicy,
  request: Request,
): Promise<Response | null> {
  if (request.method !== "GET") return null;
  const parsedUrl = new URL(request.url);
  const urlToken = parsedUrl.searchParams.get("_lp_gate");
  if (!urlToken) return null;
  const verified = await verifyLandingGateToken(env, urlToken, policy.landingId);
  if (!verified.ok) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const remainingTtl = Math.max(MIN_GATE_TTL_SEC, verified.payload.exp - nowSec);
  const ttl = clampGateTtl(policy.gate_ttl_seconds);
  const consumed = await consumeGateJti(env?.DOMAIN_CONFIG_CACHE, verified.payload.jti, remainingTtl);
  if (!consumed) return null;
  const setCookie = await mintLandingSessionCookie(env, {
    landingId: policy.landingId,
    clickId: verified.payload.clk,
    scope: "domain",
    host: parsedUrl.hostname,
    ttlSec: ttl,
    isHttps: parsedUrl.protocol === "https:",
  });
  parsedUrl.searchParams.delete("_lp_gate");
  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    Location: parsedUrl.toString(),
  };
  if (setCookie) headers["Set-Cookie"] = setCookie;
  return new Response(null, { status: 302, headers });
}

/** 边缘统一门禁评估：验证 __lp_sess Cookie、?_lp_gate= URL 一次性洗参数或 Header 令牌，预加载/HEAD 不核销 jti。 */
export async function evaluateLandingGate(
  env: Partial<Env> | undefined,
  policy: LandingGatePolicy,
  request: Request | undefined,
): Promise<{ allow: true; clickId?: string; setCookie?: string } | { allow: false; response: Response }> {
  if (!isGateEnabled(policy) || !request) return { allow: true };
  const sess = await verifyLandingSessionCookie(env, request, policy.landingId);
  if (sess.valid) return { allow: true, clickId: sess.clickId };

  // 预加载/HEAD 绝不消耗一次性 jti，直接放行安全占位或拒绝。
  if (isPrefetchOrHeadRequest(request)) {
    return { allow: false, response: buildGateBlockResponse(policy) };
  }

  const washed = await tryWashUrlGateToken(env, policy, request);
  if (washed) return { allow: false, response: washed };

  const headerToken = request.headers.get("x-lp-gate-token");
  if (headerToken) {
    const verified = await verifyLandingGateToken(env, headerToken, policy.landingId);
    if (verified.ok) {
      const ttl = clampGateTtl(policy.gate_ttl_seconds);
      const consumed = await consumeGateJti(env?.DOMAIN_CONFIG_CACHE, verified.payload.jti, ttl);
      if (consumed) {
        const parsedUrl = new URL(request.url);
        const setCookie = await mintLandingSessionCookie(env, {
          landingId: policy.landingId,
          clickId: verified.payload.clk,
          scope: "domain",
          host: parsedUrl.hostname,
          ttlSec: ttl,
          isHttps: parsedUrl.protocol === "https:",
        });
        return { allow: true, clickId: verified.payload.clk, ...(setCookie ? { setCookie } : {}) };
      }
    }
  }
  return { allow: false, response: buildGateBlockResponse(policy) };
}
