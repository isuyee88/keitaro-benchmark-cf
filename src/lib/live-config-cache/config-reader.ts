/**
 * @module live-config-cache/config-reader
 * @description Multi-tier hot-path reader (`readLiveClickConfigCached`) for the
 * single-track `livecfg:v3` shared-block cache.
 */
import { bundleReadSource, readCampaignBundleCached } from "../../infra/cache/bundle-cache";
import type { HotPathReadMode } from "../../infra/db";
import type { Env } from "../../types";
import { recordCacheOutcome } from "../cache-telemetry";
import { configL1SnapshotEnabled, configSelectorSwrSeconds, contentKvCacheTtlSeconds } from "../env-tuning";
import { loadLiveClickConfig } from "../live-click-config";
import { scheduleSwrRefresh } from "../tiered-cache";
import { fillConfigCache } from "./config-fill";
import { seedL1Snapshot, serveL1Snapshot } from "./l1-revalidation";
import { getEpochRevision, inFlight, memoGet, memoPeek, memoSet, memoSwrRefreshInFlight } from "./memo-state";
import { readCampaignEpoch, readLiveConfigVersion } from "./selectors";
import { isCampaignDecisionBlockV3, parseCampaignDecisionBlockV3 } from "./shared-blocks";
import { hydrateCampaignBlockV3 } from "./shared-blocks-store";
import { captureSelectorState, trySnapshotFastPath, type SelectorState } from "./snapshot-fast-path";
import { liveConfigCacheTtlSeconds, readApiJson } from "./ttl-and-codecs";
import {
  epochScopedApiUrl,
  epochScopedNames,
  kv,
  type DeferTask,
  type FillConfigArgs,
  type LiveConfig,
  type LiveConfigCacheSource,
  type LiveConfigLoader,
  type ObserveConfigCache,
  type ObserveSelector,
} from "./types";

const defaultLoader: LiveConfigLoader = (database, campaignId, readMode) =>
  loadLiveClickConfig(database, campaignId, readMode);

async function tryMemoFastPath(
  env: Env,
  campaignId: string,
  state: SelectorState,
  ttlMs: number,
  swrMs: number,
  defer: DeferTask | undefined,
  observe: ObserveConfigCache | undefined,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
): Promise<{ hit: true; config: LiveConfig } | { hit: false; skipSnapshotFastPath: boolean }> {
  if (!state.memoVersionValid || state.versionValue === null || !state.epochUsableWithoutKv) {
    return { hit: false, skipSnapshotFastPath: false };
  }
  const observeEpoch: ObserveSelector | undefined = observe && ((...args) => observe("epoch", ...args));
  const epochResult = await readCampaignEpoch(env, campaignId, defer, observeEpoch);
  if (epochResult.status !== "known" || getEpochRevision() !== state.revisionAtRead) {
    return { hit: false, skipSnapshotFastPath: false };
  }
  observe?.("version", "memo", state.versionValue, 0);
  const { memoKey } = epochScopedNames(state.versionValue, epochResult.token, campaignId);
  const memo = memoPeek(memoKey, ttlMs, swrMs);
  if (memo && !memo.stale) {
    observe?.("memo", "hit");
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", "memo");
    return { hit: true, config: memo.config };
  }
  return { hit: false, skipSnapshotFastPath: Boolean(memo?.stale) };
}

async function resolveAuthoritativeSelectors(
  env: Env,
  campaignId: string,
  state: SelectorState,
  defer: DeferTask | undefined,
  observe: ObserveConfigCache | undefined,
): Promise<{ version: string; token: string | null } | null> {
  const observeVersion: ObserveSelector | undefined = observe && ((...args) => observe("version", ...args));
  const observeEpoch: ObserveSelector | undefined = observe && ((...args) => observe("epoch", ...args));
  let version: string | null;
  let prefetchedEpoch: { status: "known"; token: string | null } | { status: "unavailable" } | null = null;
  if (state.memoVersionValid) {
    version = state.versionValue;
    observeVersion?.("memo", version, 0);
  } else {
    const [v, ep] = await Promise.all([
      readLiveConfigVersion(env, defer, observeVersion),
      readCampaignEpoch(env, campaignId, defer, observeEpoch),
    ]);
    version = v;
    prefetchedEpoch = ep;
  }
  if (version === null) return null;
  let epoch = prefetchedEpoch ?? (await readCampaignEpoch(env, campaignId, defer, observeEpoch));
  if (epoch.status === "unavailable") return null;
  if (getEpochRevision() !== state.revisionAtRead) {
    epoch = await readCampaignEpoch(
      env,
      campaignId,
      undefined,
      observe && ((...args) => observe("epoch_recheck", ...args)),
    );
    if (epoch.status === "unavailable") return null;
  }
  return { version, token: epoch.token };
}

async function readFromCacheApi(
  a: Omit<FillConfigArgs, "config">,
  observe: ObserveConfigCache | undefined,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
  continent?: string,
  colo?: string,
): Promise<LiveConfig | null> {
  const apiStarted = observe ? performance.now() : 0;
  const apiBlock = await readApiJson(a.apiUrl, isCampaignDecisionBlockV3);
  const apiConfig = apiBlock
    ? await hydrateCampaignBlockV3(a.env, a.version, apiBlock, a.cacheBase, continent, colo, a.defer)
    : null;
  observe?.("cache_api", apiConfig ? "hit" : "miss", undefined, performance.now() - apiStarted);
  if (!apiConfig || !apiBlock) return null;
  memoSet(a.memoKey, apiConfig);
  seedL1Snapshot(a.env, a.campaignId, a.cacheBase, a.version, a.token, apiBlock, a.defer);
  onSource?.("cache");
  recordCacheOutcome("live-config", "hit", "cache");
  return apiConfig;
}

async function readFromKv(
  a: Omit<FillConfigArgs, "config">,
  observe: ObserveConfigCache | undefined,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
  continent?: string,
  colo?: string,
): Promise<LiveConfig | null> {
  const cache = kv(a.env);
  if (!cache || typeof cache.get !== "function") return null;
  const kvStarted = observe ? performance.now() : 0;
  try {
    const kvBlock = parseCampaignDecisionBlockV3(
      await cache.get(a.kvKey, { cacheTtl: contentKvCacheTtlSeconds(a.env) }),
    );
    const hit = kvBlock
      ? await hydrateCampaignBlockV3(a.env, a.version, kvBlock, a.cacheBase, continent, colo, a.defer)
      : null;
    observe?.("kv", hit ? "hit" : "miss", undefined, performance.now() - kvStarted);
    if (!hit || !kvBlock) return null;
    memoSet(a.memoKey, hit);
    seedL1Snapshot(a.env, a.campaignId, a.cacheBase, a.version, a.token, kvBlock, a.defer, true);
    onSource?.("kv");
    recordCacheOutcome("live-config", "hit", "kv");
    return hit;
  } catch {
    observe?.("kv", "error", undefined, performance.now() - kvStarted);
    return null;
  }
}

async function loadConfigSingleflight(
  a: Omit<FillConfigArgs, "config"> & { readMode: HotPathReadMode; loader: LiveConfigLoader },
  observe: ObserveConfigCache | undefined,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
): Promise<LiveConfig> {
  let fillPromise = inFlight.get(a.memoKey) as Promise<LiveConfig> | undefined;
  if (fillPromise) observe?.("d1", "in_flight");
  if (!fillPromise) {
    const p = a.loader(a.env.DB, a.campaignId, a.readMode).then((config) => {
      if (config) fillConfigCache({ ...a, config });
      return config;
    });
    inFlight.set(a.memoKey, p);
    void p.finally(() => inFlight.delete(a.memoKey)).catch(() => undefined);
    fillPromise = p;
  }
  const config = await fillPromise;
  onSource?.("d1");
  recordCacheOutcome("live-config", "miss", "d1");
  return config;
}

async function fillFreshConfig(
  a: Omit<FillConfigArgs, "config"> & { readMode: HotPathReadMode; loader: LiveConfigLoader },
  observe: ObserveConfigCache | undefined,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
  continent?: string,
  colo?: string,
): Promise<LiveConfig> {
  const apiHit = await readFromCacheApi(a, observe, onSource, continent, colo);
  if (apiHit) return apiHit;
  const kvHit = await readFromKv(a, observe, onSource, continent, colo);
  if (kvHit) return kvHit;
  return loadConfigSingleflight(a, observe, onSource);
}

async function readLiveClickConfigLegacy(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode,
  loader: LiveConfigLoader,
  onSource?: (source: LiveConfigCacheSource) => void,
  cacheBase?: string,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
  continent?: string,
  colo?: string,
): Promise<LiveConfig> {
  const state = captureSelectorState(env, campaignId, defer);
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;

  const memoFast = await tryMemoFastPath(env, campaignId, state, ttlMs, swrMs, defer, observe, onSource);
  if (memoFast.hit) return memoFast.config;

  if (!memoFast.skipSnapshotFastPath && defer && configL1SnapshotEnabled(env)) {
    const snapFast = await trySnapshotFastPath(env, campaignId, cacheBase, state, observe, continent, colo, defer);
    if (snapFast)
      return serveL1Snapshot(
        env,
        campaignId,
        cacheBase,
        snapFast.snapshot,
        snapFast.block,
        onSource,
        defer,
        snapFast.source,
        continent,
        colo,
      );
  }

  const resolved = await resolveAuthoritativeSelectors(env, campaignId, state, defer, observe);
  if (!resolved) {
    onSource?.("d1");
    recordCacheOutcome("live-config", "bypass", "d1");
    return loader(env.DB, campaignId, readMode);
  }
  const revisionAtFill = getEpochRevision();
  const { memoKey, kvKey } = epochScopedNames(resolved.version, resolved.token, campaignId);
  const apiUrl = epochScopedApiUrl(resolved.version, resolved.token, campaignId, cacheBase);
  const fillFresh = (): Promise<LiveConfig> =>
    fillFreshConfig(
      {
        env,
        version: resolved.version,
        token: resolved.token,
        campaignId,
        memoKey,
        apiUrl,
        kvKey,
        cacheBase,
        revisionAtFill,
        defer,
        readMode,
        loader,
      },
      observe,
      onSource,
      continent,
      colo,
    );
  const memo = memoGet(memoKey, ttlMs, swrMs, observe);
  if (memo) {
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", memo.status === "hit" ? "memo" : "memo_swr");
    if (memo.status === "stale") scheduleSwrRefresh(memoSwrRefreshInFlight, memoKey, fillFresh, defer);
    return memo.config;
  }
  return fillFresh();
}

/** 读 live-config：按 `BUNDLE_READ_SOURCE` 路由至 D1 全球读副本+Cache API（#1947）或既有 v3 共享块单轨。 */
export function readLiveClickConfigCached(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
  loader: LiveConfigLoader = defaultLoader,
  onSource?: (source: LiveConfigCacheSource) => void,
  cacheBase?: string,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
  continent?: string,
  colo?: string,
): Promise<LiveConfig> {
  if (!campaignId) return Promise.resolve(null);
  if (bundleReadSource(env) === "d1_replica") {
    return readCampaignBundleCached({
      env,
      campaignId,
      readMode,
      cacheBase,
      loader,
      defer,
      observe,
      onSource,
    });
  }
  return readLiveClickConfigLegacy(
    env,
    campaignId,
    readMode,
    loader,
    onSource,
    cacheBase,
    defer,
    observe,
    continent,
    colo,
  );
}
