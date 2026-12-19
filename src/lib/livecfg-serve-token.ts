/**
 * @module livecfg-serve-token
 * @description Shared HMAC token derivation, URL builder, and best-effort Zone Cache Purge
 * helper for `/__livecfg/serve/:campaignId` (Smart Tiered Cache snapshot delivery).
 */
import type { Env } from "../types";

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
  const explicit = ((env as unknown as CfZoneLookupSecrets).CF_ZONE_ID ?? "").trim();
  if (explicit) return explicit;
  let hostname = "";
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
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
 * Purges both the raw and snapshot `/__livecfg/serve/:campaignId` URLs from Cloudflare
 * Edge / Smart Tiered Cache when a campaign changes in D1. Best-effort; never throws.
 */
export async function purgeLiveConfigServeUrl(env: Env, campaignId: string): Promise<boolean> {
  const apiToken = extractCfApiToken(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origin = env.TRACKER_ORIGIN?.replace(/\/$/, "")?.trim();
  if (!apiToken || !secret || !origin || !campaignId) return false;
  try {
    const zoneId = await resolveZoneId(env, origin, apiToken);
    if (!zoneId) return false;
    const token = await liveConfigServeToken(secret, campaignId);
    const files = [
      buildLiveConfigServeUrl(origin, campaignId, token, "snapshot"),
      buildLiveConfigServeUrl(origin, campaignId, token),
    ];
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ files }),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
