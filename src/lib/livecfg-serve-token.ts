/**
 * @module livecfg-serve-token
 * @description Single-path R2 Smart Tiered Cache snapshot & version manifest publisher/purger.
 * Uses a 10-minute edge cache (`max-age=600`) when DB is idle (zero KV R/W on hot/cold reads)
 * and immediate Cloudflare Zone Cache Purge on DB writes (<=10s global freshness).
 */
import type { Env } from "../types";

export const TIERED_CACHE_TTL_SEC = 600;
const TIERED_CACHE_CONTROL = `public, max-age=${TIERED_CACHE_TTL_SEC}, s-maxage=${TIERED_CACHE_TTL_SEC}`;
const MANIFEST_SCOPE = "__manifest__";

export interface LiveConfigTieredManifest {
  version: string;
  epochs: Record<string, string>;
  updatedAt: number;
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function liveConfigServeToken(secret: string, campaignId: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`livecfg-serve:${campaignId}`)));
  return b64url(sig.slice(0, 16));
}

export function buildLiveConfigServeUrl(
  origin: string,
  campaignId: string,
  token: string,
  format?: "snapshot",
): string {
  const base = origin.replace(/\/$/, "");
  const query = new URLSearchParams({ t: token });
  if (format) query.set("format", format);
  return `${base}/__livecfg/serve/${encodeURIComponent(campaignId)}?${query.toString()}`;
}

export function liveConfigR2ObjectKey(campaignId: string, token: string): string {
  return `__livecfg/${encodeURIComponent(campaignId)}-${token}.json`;
}

export function liveConfigManifestObjectKey(token: string): string {
  return `__livecfg/manifest-${token}.json`;
}

export function buildLiveConfigTieredUrl(tieredOrigin: string, campaignId: string, token: string): string {
  const base = tieredOrigin.replace(/\/$/, "");
  return `${base}/${liveConfigR2ObjectKey(campaignId, token)}`;
}

export function buildLiveConfigManifestUrl(tieredOrigin: string, token: string): string {
  const base = tieredOrigin.replace(/\/$/, "");
  return `${base}/${liveConfigManifestObjectKey(token)}`;
}

function isDisallowedHost(host: string): boolean {
  return (
    !host ||
    host === "localhost" ||
    host.includes("livecfg.internal") ||
    host.endsWith(".example") ||
    host.endsWith(".test") ||
    host.endsWith(".invalid")
  );
}

function parseHttpsHostname(raw: string): string | null {
  if (!/^https:\/\//i.test(raw)) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Resolves the dedicated external R2/CDN Smart Tiered Cache origin (`LIVECFG_TIERED_ORIGIN`).
 * Never falls back to `TRACKER_ORIGIN` and rejects any origin sharing its hostname so the
 * Worker can never trigger same-zone self-fetch `522` / `bypass` loops.
 */
export function resolveLiveConfigTieredOrigin(env: Env): string | null {
  const raw = (env.LIVECFG_TIERED_ORIGIN ?? "").replace(/\/$/, "").trim();
  if (!raw || /^(off|false|0)$/i.test(raw)) return null;
  const host = parseHttpsHostname(raw);
  if (!host || isDisallowedHost(host)) return null;
  const trackerHost = parseHttpsHostname((env.TRACKER_ORIGIN ?? "").trim());
  if (trackerHost && host === trackerHost) return null;
  return raw;
}

export function parseLiveConfigManifest(raw: unknown): LiveConfigTieredManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== "string" || !o.version) return null;
  if (!o.epochs || typeof o.epochs !== "object" || Array.isArray(o.epochs)) return null;
  const epochs: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.epochs as Record<string, unknown>)) {
    if (typeof v === "string" && v) epochs[k] = v;
  }
  const updatedAt = typeof o.updatedAt === "number" && Number.isFinite(o.updatedAt) ? o.updatedAt : 0;
  return { version: o.version, epochs, updatedAt };
}

/**
 * Publishes `{ version, token, config }` JSON into R2 (`LANDING_MEDIA`) under the signed path
 * served by `LIVECFG_TIERED_ORIGIN` so cold colos read through Smart Tiered Cache.
 */
export async function publishLiveConfigTieredSnapshot(
  env: Env,
  campaignId: string,
  snapshot: unknown,
): Promise<boolean> {
  const bucket = env.LANDING_MEDIA;
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (!bucket || typeof bucket.put !== "function" || !secret || !campaignId) return false;
  try {
    const token = await liveConfigServeToken(secret, campaignId);
    await bucket.put(liveConfigR2ObjectKey(campaignId, token), JSON.stringify(snapshot), {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: TIERED_CACHE_CONTROL },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Publishes or updates the global version/epoch manifest in R2 so active colos revalidate
 * against Edge Cache (zero KV reads) and detect DB updates within <=10s after purge.
 */
export async function publishLiveConfigManifest(
  env: Env,
  version: string,
  epochPatch?: Record<string, string | null>,
): Promise<boolean> {
  const bucket = env.LANDING_MEDIA;
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (!bucket || typeof bucket.put !== "function" || !secret || !version) return false;
  try {
    const token = await liveConfigServeToken(secret, MANIFEST_SCOPE);
    const key = liveConfigManifestObjectKey(token);
    let epochs: Record<string, string> = {};
    if (epochPatch && typeof bucket.get === "function") {
      const existing = await bucket.get(key);
      if (existing) {
        const parsed = parseLiveConfigManifest(await existing.json());
        if (parsed && parsed.version === version) epochs = { ...parsed.epochs };
      }
      for (const [cid, ep] of Object.entries(epochPatch)) {
        if (ep) epochs[cid] = ep;
        else delete epochs[cid];
      }
    }
    const manifest: LiveConfigTieredManifest = { version, epochs, updatedAt: Date.now() };
    await bucket.put(key, JSON.stringify(manifest), {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: TIERED_CACHE_CONTROL },
    });
    return true;
  } catch {
    return false;
  }
}

interface CfZoneLookupSecrets {
  CF_API_TOKEN?: string;
  CF_DOMAIN_TOKEN?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CF_ZONE_ID?: string;
}

const zoneIdMemo = new Map<string, string>();

function extractCfApiToken(env: Env): string {
  const secrets = env as unknown as CfZoneLookupSecrets;
  return (secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN || "").trim();
}

function apexCandidate(hostname: string): string {
  const parts = hostname.toLowerCase().split(".").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join(".") : hostname.toLowerCase();
}

async function resolveZoneId(env: Env, origin: string, apiToken: string): Promise<string | null> {
  const explicit = (env.CF_ZONE_ID || (env as unknown as CfZoneLookupSecrets).CF_ZONE_ID || "").trim();
  if (explicit) return explicit;
  const hostname = parseHttpsHostname(origin);
  if (!hostname) return null;
  const apex = apexCandidate(hostname);
  const cached = zoneIdMemo.get(apex);
  if (cached) return cached;
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(apex)}`, {
      headers: { authorization: `Bearer ${apiToken}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { success?: boolean; result?: Array<{ id?: string }> };
    const id = body?.success ? body.result?.[0]?.id : undefined;
    if (typeof id === "string" && id.trim()) {
      zoneIdMemo.set(apex, id.trim());
      return id.trim();
    }
  } catch {
    /* best-effort lookup */
  }
  return null;
}

/**
 * Purges the version manifest and any affected campaign snapshot URLs from Cloudflare Edge /
 * Smart Tiered Cache in Free-plan-compatible batches of 30. Best-effort; never throws.
 */
export async function purgeLiveConfigTieredUrls(env: Env, campaignIds: string[] = []): Promise<boolean> {
  const apiToken = extractCfApiToken(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const tieredOrigin = resolveLiveConfigTieredOrigin(env);
  if (!apiToken || !secret || !tieredOrigin) return false;
  try {
    const zoneId = await resolveZoneId(env, tieredOrigin, apiToken);
    if (!zoneId) return false;
    const manifestToken = await liveConfigServeToken(secret, MANIFEST_SCOPE);
    const files: string[] = [buildLiveConfigManifestUrl(tieredOrigin, manifestToken)];
    for (const cid of [...new Set(campaignIds.filter(Boolean))]) {
      const tok = await liveConfigServeToken(secret, cid);
      files.push(buildLiveConfigTieredUrl(tieredOrigin, cid, tok));
    }
    let allOk = true;
    for (let i = 0; i < files.length; i += 30) {
      const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
        body: JSON.stringify({ files: files.slice(i, i + 30) }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) allOk = false;
    }
    return allOk;
  } catch {
    return false;
  }
}

export async function purgeLiveConfigServeUrl(env: Env, campaignId: string): Promise<boolean> {
  return purgeLiveConfigTieredUrls(env, campaignId ? [campaignId] : []);
}
