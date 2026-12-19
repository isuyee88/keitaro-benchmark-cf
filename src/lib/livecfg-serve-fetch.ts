/**
 * @module livecfg-serve-fetch
 * @description Cold-colo HTTP fetch client for the R2-backed Smart Tiered Cache snapshot
 * and version manifest (`LIVECFG_TIERED_ORIGIN/__livecfg/...`).
 */
import type { Env } from "../types";
import { parseL1Snapshot, type LiveConfigL1Snapshot } from "./live-config-l1";
import {
  buildLiveConfigManifestUrl,
  buildLiveConfigTieredUrl,
  liveConfigServeToken,
  parseLiveConfigManifest,
  resolveLiveConfigTieredOrigin,
  TIERED_CACHE_TTL_SEC,
  type LiveConfigTieredManifest,
} from "./livecfg-serve-token";
import { isLiveConfig } from "./live-config-cache/ttl-and-codecs";
import type { LiveConfig } from "./live-config-cache/types";

const TIERED_FETCH_TIMEOUT_MS = 800;

async function fetchTieredJson(url: string): Promise<unknown> {
  const init: RequestInit & { cf?: Record<string, unknown> } = {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIERED_FETCH_TIMEOUT_MS),
    cf: { cacheEverything: true, cacheTtl: TIERED_CACHE_TTL_SEC },
  };
  const res = await fetch(url, init);
  if (!res.ok) return null;
  return (await res.json()) as unknown;
}

/**
 * Fetches a campaign's live config snapshot through the external R2 custom domain backed by
 * Cloudflare Smart Tiered Cache (10-minute edge cache).
 */
export async function fetchTieredLiveConfigSnapshot(
  env: Env,
  campaignId: string,
): Promise<LiveConfigL1Snapshot<LiveConfig> | null> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origin = resolveLiveConfigTieredOrigin(env);
  if (!secret || !origin || typeof fetch !== "function") return null;
  try {
    const token = await liveConfigServeToken(secret, campaignId);
    const raw = await fetchTieredJson(buildLiveConfigTieredUrl(origin, campaignId, token));
    return raw ? parseL1Snapshot<LiveConfig>(raw, isLiveConfig) : null;
  } catch {
    return null;
  }
}

/**
 * Fetches the global version/epoch manifest through Edge/Tiered Cache so L1 background
 * revalidation performs zero KV reads while DB is idle and sees DB updates within <=10s.
 */
export async function fetchTieredLiveConfigManifest(env: Env): Promise<LiveConfigTieredManifest | null> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origin = resolveLiveConfigTieredOrigin(env);
  if (!secret || !origin || typeof fetch !== "function") return null;
  try {
    const token = await liveConfigServeToken(secret, "__manifest__");
    const raw = await fetchTieredJson(buildLiveConfigManifestUrl(origin, token));
    return raw ? parseLiveConfigManifest(raw) : null;
  } catch {
    return null;
  }
}
