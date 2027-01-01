/**
 * @module livecfg-serve-fetch
 * @description Cold-colo HTTP fetch client for the R2-backed Smart Tiered Cache snapshot,
 * shared v3 blocks (`GlobalRulesBlockV3`, `SharedFlowBlockV3`), immutable runtime versions,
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
import { isCampaignDecisionBlockV3, type CampaignDecisionBlockV3 } from "./live-config-cache/shared-blocks";

/**
 * Cold cross-continent Tiered Cache fills (e.g. SA/GRU -> WNAM cfg-us) can take 900-1300ms;
 * 1500ms avoids premature aborts that would otherwise fall back to 3 KV reads (~1360ms total).
 */
export const TIERED_FETCH_TIMEOUT_MS = 1500;

async function fetchTieredJson(url: string, cacheTtlSec: number = TIERED_CACHE_TTL_SEC): Promise<unknown> {
  const init: RequestInit & { cf?: Record<string, unknown> } = {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIERED_FETCH_TIMEOUT_MS),
    cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": cacheTtlSec, "400-599": 0 } },
  };
  const res = await fetch(url, init);
  if (!res.ok) return null;
  return (await res.json()) as unknown;
}

/**
 * Fetches a JSON object through the nearest regional R2 Smart Tiered Cache origin.
 */
export async function fetchTieredSharedBlockJson<T>(
  env: Env,
  objectKey: string,
  validate: (value: unknown) => value is T,
  continent?: string,
  colo?: string,
  cacheTtlSec: number = TIERED_CACHE_TTL_SEC,
): Promise<T | null> {
  const origin = resolveLiveConfigTieredOrigin(env, continent, colo);
  if (!origin || !objectKey || typeof fetch !== "function") return null;
  try {
    const raw = await fetchTieredJson(`${origin.replace(/\/$/, "")}/${objectKey}`, cacheTtlSec);
    return raw && validate(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Fetches a campaign's slim v3 decision snapshot through the nearest regional R2 custom domain backed by
 * Cloudflare Smart Tiered Cache (10-minute edge cache + 24h SWR, 0s negative cache on 4xx/5xx).
 */
export async function fetchTieredLiveConfigSnapshot(
  env: Env,
  campaignId: string,
  continent?: string,
  colo?: string,
): Promise<LiveConfigL1Snapshot<CampaignDecisionBlockV3> | null> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origin = resolveLiveConfigTieredOrigin(env, continent, colo);
  if (!secret || !origin || typeof fetch !== "function") return null;
  try {
    const token = await liveConfigServeToken(secret, campaignId);
    const raw = await fetchTieredJson(buildLiveConfigTieredUrl(origin, campaignId, token));
    return raw ? parseL1Snapshot<CampaignDecisionBlockV3>(raw, isCampaignDecisionBlockV3) : null;
  } catch {
    return null;
  }
}

/**
 * Fetches the global version/epoch manifest through Edge/Tiered Cache so L1 background
 * revalidation performs zero KV reads while DB is idle and sees DB updates within <=10s.
 */
export async function fetchTieredLiveConfigManifest(
  env: Env,
  continent?: string,
  colo?: string,
): Promise<LiveConfigTieredManifest | null> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origin = resolveLiveConfigTieredOrigin(env, continent, colo);
  if (!secret || !origin || typeof fetch !== "function") return null;
  try {
    const token = await liveConfigServeToken(secret, "__manifest__");
    const raw = await fetchTieredJson(buildLiveConfigManifestUrl(origin, token));
    return raw ? parseLiveConfigManifest(raw) : null;
  } catch {
    return null;
  }
}
