/**
 * @module livecfg-serve-token
 * @description Single-path R2 Smart Tiered Cache snapshot & version manifest publisher/purger.
 * Uses a 10-minute edge cache (`max-age=600`) when DB is idle (zero KV R/W on hot/cold reads)
 * and immediate Cloudflare Zone Cache Purge on DB writes (<=10s global freshness).
 */
import type { R2Bucket } from "@cloudflare/workers-types";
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

function sanitizeTieredOrigin(env: Env, rawValue: string | undefined): string | null {
  const raw = (rawValue ?? "").replace(/\/$/, "").trim();
  if (!raw || /^(off|false|0)$/i.test(raw)) return null;
  const host = parseHttpsHostname(raw);
  if (!host || isDisallowedHost(host)) return null;
  const trackerHost = parseHttpsHostname((env.TRACKER_ORIGIN ?? "").trim());
  if (trackerHost && host === trackerHost) return null;
  return raw;
}

export interface LiveConfigTieredOrigins {
  us: string | null;
  eu: string | null;
  ap: string | null;
  fallback: string | null;
}

export function resolveLiveConfigTieredOrigins(env: Env): LiveConfigTieredOrigins {
  return {
    us: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN_US),
    eu: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN_EU),
    ap: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN_AP),
    fallback: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN),
  };
}

/**
 * Picks the nearest regional R2 Smart Tiered Cache origin based on `request.cf.continent`:
 * - EU / AF -> WEUR (`cfg-eu`)
 * - AS / OC -> APAC (`cfg-ap`)
 * - NA / SA / default -> WNAM (`cfg-us`)
 */
export function pickLiveConfigTieredOrigin(env: Env, continent?: string): string | null {
  const o = resolveLiveConfigTieredOrigins(env);
  const c = (continent ?? "").trim().toUpperCase();
  if (c === "EU" || c === "AF") return o.eu ?? o.fallback ?? o.us ?? o.ap;
  if (c === "AS" || c === "OC") return o.ap ?? o.fallback ?? o.us ?? o.eu;
  return o.us ?? o.fallback ?? o.eu ?? o.ap;
}

/**
 * Resolves the dedicated external R2/CDN Smart Tiered Cache origin.
 * Never falls back to `TRACKER_ORIGIN` and rejects any origin sharing its hostname so the
 * Worker can never trigger same-zone self-fetch `522` / `bypass` loops.
 */
export function resolveLiveConfigTieredOrigin(env: Env, continent?: string): string | null {
  return pickLiveConfigTieredOrigin(env, continent);
}

function listLiveConfigPurgeOrigins(env: Env): string[] {
  const o = resolveLiveConfigTieredOrigins(env);
  const regional = [o.us, o.eu, o.ap].filter((x): x is string => Boolean(x));
  if (regional.length > 0) return [...new Set(regional)];
  return o.fallback ? [o.fallback] : [];
}

function listLiveConfigBuckets(env: Env): R2Bucket[] {
  const regional = [env.LIVECFG_R2_US, env.LIVECFG_R2_EU, env.LIVECFG_R2_AP].filter(
    (b): b is R2Bucket => Boolean(b && typeof b.put === "function"),
  );
  if (regional.length > 0) return regional;
  return env.LANDING_MEDIA && typeof env.LANDING_MEDIA.put === "function" ? [env.LANDING_MEDIA] : [];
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
 * Publishes `{ version, token, config }` JSON concurrently into all configured regional R2 buckets
 * (or legacy `LANDING_MEDIA` when regional bindings are absent).
 */
export async function publishLiveConfigTieredSnapshot(
  env: Env,
  campaignId: string,
  snapshot: unknown,
): Promise<boolean> {
  const buckets = listLiveConfigBuckets(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (buckets.length === 0 || !secret || !campaignId) return false;
  try {
    const token = await liveConfigServeToken(secret, campaignId);
    const key = liveConfigR2ObjectKey(campaignId, token);
    const payload = JSON.stringify(snapshot);
    const opts = {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: TIERED_CACHE_CONTROL },
    };
    const results = await Promise.allSettled(buckets.map((bucket) => bucket.put(key, payload, opts)));
    return results.some((r) => r.status === "fulfilled");
  } catch {
    return false;
  }
}

/**
 * Publishes or updates the global version/epoch manifest concurrently in all configured regional R2 buckets
 * so active colos revalidate against Edge Cache (zero KV reads) and detect DB updates within <=10s after purge.
 */
export async function publishLiveConfigManifest(
  env: Env,
  version: string,
  epochPatch?: Record<string, string | null>,
): Promise<boolean> {
  const buckets = listLiveConfigBuckets(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (buckets.length === 0 || !secret || !version) return false;
  try {
    const token = await liveConfigServeToken(secret, MANIFEST_SCOPE);
    const key = liveConfigManifestObjectKey(token);
    let epochs: Record<string, string> = {};
    const reader = buckets.find((b) => typeof b.get === "function");
    if (epochPatch && reader) {
      const existing = await reader.get(key);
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
    const payload = JSON.stringify(manifest);
    const opts = {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: TIERED_CACHE_CONTROL },
    };
    const results = await Promise.allSettled(buckets.map((bucket) => bucket.put(key, payload, opts)));
    return results.some((r) => r.status === "fulfilled");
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
 * Purges the version manifest and any affected campaign snapshot URLs across all configured
 * regional origins concurrently in Free-plan-compatible batches of 30. Best-effort; never throws.
 */
export async function purgeLiveConfigTieredUrls(env: Env, campaignIds: string[] = []): Promise<boolean> {
  const apiToken = extractCfApiToken(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origins = listLiveConfigPurgeOrigins(env);
  if (!apiToken || !secret || origins.length === 0) return false;
  try {
    const zoneId = await resolveZoneId(env, origins[0], apiToken);
    if (!zoneId) return false;
    const manifestToken = await liveConfigServeToken(secret, MANIFEST_SCOPE);
    const uniqueCids = [...new Set(campaignIds.filter(Boolean))];
    const campaignTokens = await Promise.all(
      uniqueCids.map(async (cid) => ({ cid, tok: await liveConfigServeToken(secret, cid) })),
    );
    const files: string[] = [];
    for (const origin of origins) {
      files.push(buildLiveConfigManifestUrl(origin, manifestToken));
      for (const { cid, tok } of campaignTokens) {
        files.push(buildLiveConfigTieredUrl(origin, cid, tok));
      }
    }
    const batches: string[][] = [];
    for (let i = 0; i < files.length; i += 30) {
      batches.push(files.slice(i, i + 30));
    }
    const results = await Promise.all(
      batches.map(async (batch) => {
        const res = await fetch(
          `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
            body: JSON.stringify({ files: batch }),
            signal: AbortSignal.timeout(3000),
          },
        );
        return res.ok;
      }),
    );
    return results.every(Boolean);
  } catch {
    return false;
  }
}

export async function purgeLiveConfigServeUrl(env: Env, campaignId: string): Promise<boolean> {
  return purgeLiveConfigTieredUrls(env, campaignId ? [campaignId] : []);
}
