/**
 * @module livecfg-serve-fetch
 * @description Cold-colo HTTP fetch client for the R2-backed Smart Tiered Cache snapshot,
 * shared v3 blocks (`GlobalRulesBlockV3`, `SharedFlowBlockV3`), and version manifest
 * (`LIVECFG_TIERED_ORIGIN/__livecfg/...`).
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
import {
  isCampaignDecisionBlockV3,
  isGlobalRulesBlockV3,
  type CampaignDecisionBlockV3,
  type GlobalRulesBlockV3,
} from "./live-config-cache/shared-blocks";

export const GLOBAL_RULES_LATEST_R2_SCOPE = "v3:global:latest";

export function globalRulesLatestR2ObjectKey(token: string): string {
  return `__livecfg/v3/global-latest-${token}.json`;
}

/**
 * Cold cross-continent Tiered Cache fills (e.g. SA/GRU -> WNAM cfg-us) can take 900-1300ms;
 * 1500ms avoids premature aborts that would otherwise fall back to 3 KV reads (~1360ms total).
 */
export const TIERED_FETCH_TIMEOUT_MS = 1500;

async function fetchTieredJson(url: string): Promise<unknown> {
  const init: RequestInit & { cf?: Record<string, unknown> } = {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIERED_FETCH_TIMEOUT_MS),
    cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": TIERED_CACHE_TTL_SEC, "400-599": 0 } },
  };
  const res = await fetch(url, init);
  if (!res.ok) return null;
  return (await res.json()) as unknown;
}

/**
 * Fetches an immutable v3 shared block JSON object (`GlobalRulesBlockV3` or `SharedFlowBlockV3`)
 * through the nearest regional R2 Smart Tiered Cache origin.
 */
export async function fetchTieredSharedBlockJson<T>(
  env: Env,
  objectKey: string,
  validate: (value: unknown) => value is T,
  continent?: string,
  colo?: string,
): Promise<T | null> {
  const origin = resolveLiveConfigTieredOrigin(env, continent, colo);
  if (!origin || !objectKey || typeof fetch !== "function") return null;
  try {
    const raw = await fetchTieredJson(`${origin.replace(/\/$/, "")}/${objectKey}`);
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

/**
 * Speculatively fetches the latest `GlobalRulesBlockV3` pointer from the nearest regional R2
 * Smart Tiered Cache origin so cold colos overlap it in parallel with `CampaignDecisionBlockV3`
 * (1 RTT instead of 2 serial RTTs). Callers MUST verify `block.version === snap.version`.
 */
export async function fetchTieredLatestGlobalRulesBlock(
  env: Env,
  continent?: string,
  colo?: string,
): Promise<GlobalRulesBlockV3 | null> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (!secret || !resolveLiveConfigTieredOrigin(env, continent, colo)) return null;
  try {
    const tok = await liveConfigServeToken(secret, GLOBAL_RULES_LATEST_R2_SCOPE);
    return await fetchTieredSharedBlockJson(
      env,
      globalRulesLatestR2ObjectKey(tok),
      isGlobalRulesBlockV3,
      continent,
      colo,
    );
  } catch {
    return null;
  }
}
