/**
 * @module livecfg-serve-fetch
 * @description Cold-colo HTTP fetch client for `/__livecfg/serve/:campaignId?format=snapshot`
 * backed by Cloudflare Zone Cache Rule + Smart Tiered Cache.
 */
import type { Env } from "../types";
import { parseL1Snapshot, type LiveConfigL1Snapshot } from "./live-config-l1";
import { buildLiveConfigServeUrl, liveConfigServeToken } from "./livecfg-serve-token";
import { isLiveConfig } from "./live-config-cache/ttl-and-codecs";
import type { LiveConfig } from "./live-config-cache/types";

const TIERED_FETCH_TIMEOUT_MS = 1200;

function resolveTieredOrigin(env: Env, cacheBase?: string): string | null {
  const candidate = (cacheBase || env.TRACKER_ORIGIN || "").replace(/\/$/, "").trim();
  if (!candidate || candidate.includes("livecfg.internal")) return null;
  if (!/^https:\/\//i.test(candidate)) return null;
  try {
    const host = new URL(candidate).hostname.toLowerCase();
    if (host.endsWith(".example") || host.endsWith(".test") || host.endsWith(".invalid") || host === "localhost") {
      return null;
    }
  } catch {
    return null;
  }
  return candidate;
}

/**
 * Fetches a campaign's live config snapshot through the zone's Smart Tiered Cache endpoint.
 * Returns `null` on missing config, non-2xx, timeout, or invalid payload so the caller falls
 * back seamlessly to KV `latest`.
 */
export async function fetchTieredLiveConfigSnapshot(
  env: Env,
  campaignId: string,
  cacheBase?: string,
): Promise<LiveConfigL1Snapshot<LiveConfig> | null> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origin = resolveTieredOrigin(env, cacheBase);
  if (!secret || !origin || typeof fetch !== "function") return null;
  try {
    const token = await liveConfigServeToken(secret, campaignId);
    const url = buildLiveConfigServeUrl(origin, campaignId, token, "snapshot");
    const init: RequestInit & { cf?: Record<string, unknown> } = {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIERED_FETCH_TIMEOUT_MS),
      cf: { cacheEverything: true, cacheTtl: 86_400 },
    };
    const res = await fetch(url, init);
    if (!res.ok) return null;
    const raw = (await res.json()) as unknown;
    return parseL1Snapshot<LiveConfig>(raw, isLiveConfig);
  } catch {
    return null;
  }
}
