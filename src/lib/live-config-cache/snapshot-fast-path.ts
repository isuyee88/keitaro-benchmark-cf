/**
 * @module live-config-cache/snapshot-fast-path
 * @description Selector state capture and L1 / R2 Smart Tiered Cache / KV latest snapshot
 * fast-path hydration helpers for `readLiveClickConfigCached`.
 */
import type { Env } from "../../types";
import { configSelectorMemoMs, configSelectorSwrSeconds, contentKvCacheTtlSeconds } from "../env-tuning";
import { parseL1Snapshot, readL1Snapshot, type LiveConfigL1Snapshot } from "../live-config-l1";
import { fetchTieredLatestGlobalRulesBlock, fetchTieredLiveConfigSnapshot } from "../livecfg-serve-fetch";
import { resolveLiveConfigTieredOrigin } from "../livecfg-serve-token";
import { epochMemo, getEpochRevision, getVersionMemo } from "./memo-state";
import { isCampaignDecisionBlockV3, type CampaignDecisionBlockV3 } from "./shared-blocks";
import { hydrateCampaignBlockV3, seedGlobalRulesBlockV3 } from "./shared-blocks-store";
import { kv, liveConfigLatestKey, type DeferTask, type LiveConfig, type ObserveConfigCache } from "./types";

export interface SelectorState {
  revisionAtRead: number;
  memoVersionValid: boolean;
  versionValue: string | null;
  epochFresh: boolean;
  cachedEpochToken: string | null;
  epochUsableWithoutKv: boolean;
}

export type SnapshotCandidate = {
  snapshot: LiveConfigL1Snapshot<LiveConfig>;
  block: CampaignDecisionBlockV3;
  source: "l1" | "cache" | "kv";
} | null;

export function captureSelectorState(env: Env, campaignId: string, defer: DeferTask | undefined): SelectorState {
  const now = Date.now();
  const selectorMs = configSelectorMemoMs(env);
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  const versionMemo = getVersionMemo();
  const memoVersionValid = versionMemo !== null && now - versionMemo.at <= selectorMs;
  const cachedEpoch = epochMemo.get(campaignId);
  const epochFresh = cachedEpoch !== undefined && now - cachedEpoch.at <= selectorMs;
  const epochUsableWithoutKv =
    cachedEpoch !== undefined && (epochFresh || (defer !== undefined && now - cachedEpoch.at <= selectorMs + swrMs));
  return {
    revisionAtRead: getEpochRevision(),
    memoVersionValid,
    versionValue: versionMemo ? versionMemo.value : null,
    epochFresh,
    cachedEpochToken: cachedEpoch ? cachedEpoch.token : null,
    epochUsableWithoutKv,
  };
}

function isSnapshotUsable<T>(state: SelectorState, snap: LiveConfigL1Snapshot<T> | null): boolean {
  if (!snap || getEpochRevision() !== state.revisionAtRead) return false;
  if (state.memoVersionValid && (state.versionValue === null || snap.version !== state.versionValue)) return false;
  return !state.epochFresh || state.cachedEpochToken === snap.token;
}

function parseSnapshotJson(raw: string | null): LiveConfigL1Snapshot<CampaignDecisionBlockV3> | null {
  return raw ? parseL1Snapshot<CampaignDecisionBlockV3>(JSON.parse(raw), isCampaignDecisionBlockV3) : null;
}

async function hydrateSnapshotCandidate(
  env: Env,
  rawSnap: LiveConfigL1Snapshot<CampaignDecisionBlockV3>,
  source: "l1" | "cache" | "kv",
  cacheBase: string | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<SnapshotCandidate> {
  const hydrated = await hydrateCampaignBlockV3(
    env,
    rawSnap.version,
    rawSnap.config,
    cacheBase,
    continent,
    colo,
    defer,
  );
  if (!hydrated) return null;
  return {
    snapshot: { version: rawSnap.version, token: rawSnap.token, config: hydrated },
    block: rawSnap.config,
    source,
  };
}

function recordSnapshotHit(
  observe: ObserveConfigCache | undefined,
  part: "l1" | "cache_api" | "kv",
  selectorTier: "l1" | "kv",
  snap: LiveConfigL1Snapshot<CampaignDecisionBlockV3>,
  elapsedMs: number,
): void {
  observe?.(part, "hit", undefined, elapsedMs);
  observe?.("version", selectorTier, snap.version);
  observe?.("epoch", selectorTier, snap.token);
}

async function tryLatestKvSnapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  state: SelectorState,
  observe: ObserveConfigCache | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<SnapshotCandidate> {
  const cache = kv(env);
  if ((state.memoVersionValid && state.versionValue === null) || !cache || typeof cache.get !== "function") {
    return null;
  }
  const kvStarted = observe ? performance.now() : 0;
  try {
    const raw = await cache.get(liveConfigLatestKey(campaignId), { cacheTtl: contentKvCacheTtlSeconds(env) });
    const kvSnap = parseSnapshotJson(raw);
    if (!kvSnap || !isSnapshotUsable(state, kvSnap)) {
      observe?.("kv", kvSnap ? "stale" : "miss", undefined, performance.now() - kvStarted);
      return null;
    }
    const candidate = await hydrateSnapshotCandidate(env, kvSnap, "kv", cacheBase, continent, colo, defer);
    if (!candidate) {
      observe?.("kv", "miss", undefined, performance.now() - kvStarted);
      return null;
    }
    recordSnapshotHit(observe, "kv", "kv", kvSnap, performance.now() - kvStarted);
    return candidate;
  } catch {
    observe?.("kv", "error", undefined, performance.now() - kvStarted);
    return null;
  }
}

async function tryTieredSnapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  state: SelectorState,
  observe: ObserveConfigCache | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<SnapshotCandidate> {
  const started = observe ? performance.now() : 0;
  // Overlap latest GlobalRulesBlockV3 fetch in parallel with CampaignDecisionBlockV3 so cold colos
  // complete hydration in 1 cross-region RTT instead of 2 serial RTTs.
  const [snap, latestGlobal] = await Promise.all([
    fetchTieredLiveConfigSnapshot(env, campaignId, continent, colo),
    fetchTieredLatestGlobalRulesBlock(env, continent, colo),
  ]);
  if (!snap || !isSnapshotUsable(state, snap)) {
    observe?.("cache_api", snap ? "stale" : "miss", undefined, performance.now() - started);
    return null;
  }
  if (latestGlobal && latestGlobal.version === snap.version) {
    seedGlobalRulesBlockV3(env, latestGlobal, cacheBase, defer);
  }
  const candidate = await hydrateSnapshotCandidate(env, snap, "cache", cacheBase, continent, colo, defer);
  if (!candidate) {
    observe?.("cache_api", "miss", undefined, performance.now() - started);
    return null;
  }
  recordSnapshotHit(observe, "cache_api", "l1", snap, performance.now() - started);
  return candidate;
}

export async function trySnapshotFastPath(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  state: SelectorState,
  observe: ObserveConfigCache | undefined,
  continent?: string,
  colo?: string,
  defer?: DeferTask,
): Promise<SnapshotCandidate> {
  const started = observe ? performance.now() : 0;
  const snapshot = await readL1Snapshot<CampaignDecisionBlockV3>(campaignId, cacheBase, isCampaignDecisionBlockV3);
  if (snapshot && isSnapshotUsable(state, snapshot)) {
    const candidate = await hydrateSnapshotCandidate(env, snapshot, "l1", cacheBase, continent, colo, defer);
    if (candidate) {
      recordSnapshotHit(observe, "l1", "l1", snapshot, performance.now() - started);
      return candidate;
    }
    observe?.("l1", "miss", undefined, performance.now() - started);
  } else {
    observe?.("l1", snapshot ? "stale" : "miss", undefined, performance.now() - started);
  }
  const tiered = await tryTieredSnapshot(env, campaignId, cacheBase, state, observe, continent, colo, defer);
  if (tiered || resolveLiveConfigTieredOrigin(env, continent, colo)) return tiered;
  return tryLatestKvSnapshot(env, campaignId, cacheBase, state, observe, continent, colo, defer);
}
