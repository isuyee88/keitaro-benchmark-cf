/**
 * @module live-config-cache/config-reader
 * @description Multi-tier hot-path reader (`readLiveClickConfigCached`) and fire-and-forget
 * cache fill helper (`fillConfigCache`) for campaign live click configuration.
 */
import type { HotPathReadMode } from "../../infra/db";
import type { Env } from "../../types";
import { recordCacheOutcome } from "../cache-telemetry";
import {
  configL1SnapshotEnabled,
  configL1SnapshotTtlSeconds,
  configSelectorMemoMs,
  configSelectorSwrSeconds,
  contentKvCacheTtlSeconds,
} from "../env-tuning";
import { loadLiveClickConfig } from "../live-click-config";
import { parseL1Snapshot, readL1Snapshot, writeL1Snapshot, type LiveConfigL1Snapshot } from "../live-config-l1";
import { fetchTieredLiveConfigSnapshot } from "../livecfg-serve-fetch";
import {
  publishLiveConfigManifest,
  publishLiveConfigTieredSnapshot,
  resolveLiveConfigTieredOrigin,
} from "../livecfg-serve-token";
import { scheduleSwrRefresh } from "../tiered-cache";
import { seedL1Snapshot, serveL1Snapshot } from "./l1-revalidation";
import {
  epochMemo,
  getEpochRevision,
  getVersionMemo,
  inFlight,
  memoGet,
  memoPeek,
  memoSet,
  memoSwrRefreshInFlight,
} from "./memo-state";
import { readCampaignEpoch, readLiveConfigVersion } from "./selectors";
import {
  contentWriteTtlSeconds,
  isLiveConfig,
  liveConfigCacheTtlSeconds,
  parseConfig,
  readApiJson,
  writeApiJson,
} from "./ttl-and-codecs";
import {
  epochScopedApiUrl,
  epochScopedNames,
  kv,
  liveConfigLatestKey,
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

function fillConfigCache(a: FillConfigArgs): void {
  if (getEpochRevision() !== a.revisionAtFill) return;
  memoSet(a.memoKey, a.config);
  const cache = kv(a.env);
  const ttlSeconds = liveConfigCacheTtlSeconds(a.env);
  const kvTtlSeconds = contentWriteTtlSeconds(a.env);
  const tasks: Promise<unknown>[] = [writeApiJson(a.apiUrl, a.config, ttlSeconds).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(cache.put(a.kvKey, JSON.stringify(a.config), { expirationTtl: kvTtlSeconds }).catch(() => {}));
  }
  if (configL1SnapshotEnabled(a.env)) {
    const snap: LiveConfigL1Snapshot<LiveConfig> = { version: a.version, token: a.token, config: a.config };
    tasks.push(
      writeL1Snapshot<LiveConfig>(a.campaignId, a.cacheBase, snap, configL1SnapshotTtlSeconds(a.env)).catch(() => {}),
      publishLiveConfigTieredSnapshot(a.env, a.campaignId, snap).catch(() => false),
      publishLiveConfigManifest(a.env, a.version, { [a.campaignId]: a.token }).catch(() => false),
    );
    if (!resolveLiveConfigTieredOrigin(a.env) && cache && typeof cache.put === "function") {
      tasks.push(
        cache
          .put(liveConfigLatestKey(a.campaignId), JSON.stringify(snap), { expirationTtl: kvTtlSeconds })
          .catch(() => {}),
      );
    }
  }
  if (a.defer) for (const task of tasks) a.defer(task);
  else for (const task of tasks) void task;
}

interface SelectorState {
  revisionAtRead: number;
  memoVersionValid: boolean;
  versionValue: string | null;
  epochFresh: boolean;
  cachedEpochToken: string | null;
  epochUsableWithoutKv: boolean;
}

function captureSelectorState(env: Env, campaignId: string, defer: DeferTask | undefined): SelectorState {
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

function isSnapshotUsable(state: SelectorState, snap: LiveConfigL1Snapshot<LiveConfig> | null): boolean {
  if (!snap || getEpochRevision() !== state.revisionAtRead) return false;
  if (state.memoVersionValid && (state.versionValue === null || snap.version !== state.versionValue)) return false;
  if (state.epochFresh && state.cachedEpochToken !== snap.token) return false;
  return true;
}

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

type SnapshotCandidate = { snapshot: LiveConfigL1Snapshot<LiveConfig>; source: "l1" | "cache" | "kv" } | null;

function parseSnapshotJson(raw: string | null): LiveConfigL1Snapshot<LiveConfig> | null {
  return raw ? parseL1Snapshot<LiveConfig>(JSON.parse(raw), isLiveConfig) : null;
}

async function tryLatestKvSnapshot(
  env: Env,
  campaignId: string,
  state: SelectorState,
  observe: ObserveConfigCache | undefined,
): Promise<SnapshotCandidate> {
  const cache = kv(env);
  if ((state.memoVersionValid && state.versionValue === null) || !cache || typeof cache.get !== "function") {
    return null;
  }
  const kvStarted = observe ? performance.now() : 0;
  try {
    const raw = await cache.get(liveConfigLatestKey(campaignId), { cacheTtl: contentKvCacheTtlSeconds(env) });
    const kvSnap = parseSnapshotJson(raw);
    const usable = isSnapshotUsable(state, kvSnap);
    observe?.("kv", usable ? "hit" : kvSnap ? "stale" : "miss", undefined, performance.now() - kvStarted);
    if (usable && kvSnap) {
      observe?.("version", "kv", kvSnap.version);
      observe?.("epoch", "kv", kvSnap.token);
      return { snapshot: kvSnap, source: "kv" };
    }
  } catch {
    observe?.("kv", "error", undefined, performance.now() - kvStarted);
  }
  return null;
}

async function trySnapshotFastPath(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  state: SelectorState,
  observe: ObserveConfigCache | undefined,
): Promise<SnapshotCandidate> {
  const started = observe ? performance.now() : 0;
  const snapshot = await readL1Snapshot<LiveConfig>(campaignId, cacheBase, isLiveConfig);
  const usable = isSnapshotUsable(state, snapshot);
  observe?.("l1", usable ? "hit" : snapshot ? "stale" : "miss", undefined, performance.now() - started);
  if (usable && snapshot) {
    observe?.("version", "l1", snapshot.version);
    observe?.("epoch", "l1", snapshot.token);
    return { snapshot, source: "l1" };
  }
  const tieredStarted = observe ? performance.now() : 0;
  const tieredSnap = await fetchTieredLiveConfigSnapshot(env, campaignId);
  const tieredUsable = isSnapshotUsable(state, tieredSnap);
  if (tieredUsable && tieredSnap) {
    observe?.("cache_api", "hit", undefined, performance.now() - tieredStarted);
    observe?.("version", "l1", tieredSnap.version);
    observe?.("epoch", "l1", tieredSnap.token);
    return { snapshot: tieredSnap, source: "cache" };
  }
  if (resolveLiveConfigTieredOrigin(env)) return null;
  return tryLatestKvSnapshot(env, campaignId, state, observe);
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

async function readFromCacheApiOrKv(
  env: Env,
  campaignId: string,
  version: string,
  token: string | null,
  memoKey: string,
  apiUrl: string,
  kvKey: string,
  cacheBase: string | undefined,
  defer: DeferTask | undefined,
  observe: ObserveConfigCache | undefined,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
): Promise<{ hit: true; config: LiveConfig } | { hit: false }> {
  const apiStarted = observe ? performance.now() : 0;
  const api = await readApiJson(apiUrl, isLiveConfig);
  observe?.("cache_api", api ? "hit" : "miss", undefined, performance.now() - apiStarted);
  if (api) {
    memoSet(memoKey, api);
    seedL1Snapshot(env, campaignId, cacheBase, version, token, api, defer);
    onSource?.("cache");
    recordCacheOutcome("live-config", "hit", "cache");
    return { hit: true, config: api };
  }
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return { hit: false };
  const kvStarted = observe ? performance.now() : 0;
  try {
    const hit = parseConfig(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
    observe?.("kv", hit ? "hit" : "miss", undefined, performance.now() - kvStarted);
    if (hit) {
      memoSet(memoKey, hit);
      seedL1Snapshot(env, campaignId, cacheBase, version, token, hit, defer);
      onSource?.("kv");
      recordCacheOutcome("live-config", "hit", "kv");
      return { hit: true, config: hit };
    }
  } catch {
    observe?.("kv", "error", undefined, performance.now() - kvStarted);
  }
  return { hit: false };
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

/**
 * 读 live-config：L1 快照（冷 isolate 快路径）→ 单键 KV latest（L1 miss）→ 版本/代次选择器 → config memo
 * → Cache API → KV(仅 miss) → D1。版本不可用（null）→ 直接回源 D1 且不写任何缓存（不冒充常量版本）。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @param readMode - D1 hot-path read mode (`"replica"` or `"primary"`).
 * @param loader - Optional custom D1 config loader (for testing).
 * @param onSource - Optional callback receiving the resolved cache tier.
 * @param cacheBase - Optional zone origin base URL for Cache API.
 * @param defer - Optional `waitUntil` scheduler for async cache writes and SWR refreshes.
 * @param observe - Optional detailed observer callback for telemetry.
 * @returns The campaign's {@link LiveConfig}, or `null` if unavailable.
 */
export async function readLiveClickConfigCached(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
  loader: LiveConfigLoader = defaultLoader,
  onSource?: (source: LiveConfigCacheSource) => void,
  cacheBase?: string,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
): Promise<LiveConfig> {
  if (!campaignId) return null;
  const state = captureSelectorState(env, campaignId, defer);
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;

  const memoFast = await tryMemoFastPath(env, campaignId, state, ttlMs, swrMs, defer, observe, onSource);
  if (memoFast.hit) return memoFast.config;

  if (!memoFast.skipSnapshotFastPath && defer && configL1SnapshotEnabled(env)) {
    const snapFast = await trySnapshotFastPath(env, campaignId, cacheBase, state, observe);
    if (snapFast)
      return serveL1Snapshot(env, campaignId, cacheBase, snapFast.snapshot, onSource, defer, snapFast.source);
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
  const fillFresh = async (): Promise<LiveConfig> => {
    const tierHit = await readFromCacheApiOrKv(
      env,
      campaignId,
      resolved.version,
      resolved.token,
      memoKey,
      apiUrl,
      kvKey,
      cacheBase,
      defer,
      observe,
      onSource,
    );
    if (tierHit.hit) return tierHit.config;
    return loadConfigSingleflight(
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
    );
  };
  const memo = memoGet(memoKey, ttlMs, swrMs, observe);
  if (memo) {
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", memo.status === "hit" ? "memo" : "memo_swr");
    if (memo.status === "stale") scheduleSwrRefresh(memoSwrRefreshInFlight, memoKey, fillFresh, defer);
    return memo.config;
  }
  return fillFresh();
}

/**
 * 读取包含 `{ version, token, config }` 的完整快照，专供 `/__livecfg/serve/:campaignId?format=snapshot`
 * 使用（不传 `defer`，因此不会递归触发 Tiered Cache 回拉）。
 */
export async function readLiveClickConfigSnapshot(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "primary",
): Promise<LiveConfigL1Snapshot<LiveConfig> | null> {
  if (!campaignId) return null;
  const state = captureSelectorState(env, campaignId, undefined);
  const resolved = await resolveAuthoritativeSelectors(env, campaignId, state, undefined, undefined);
  if (!resolved) return null;
  const { memoKey, kvKey } = epochScopedNames(resolved.version, resolved.token, campaignId);
  const cacheBase = env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : undefined;
  const apiUrl = epochScopedApiUrl(resolved.version, resolved.token, campaignId, cacheBase);
  const tier = await tryContentCacheTiers(
    env,
    campaignId,
    resolved.version,
    resolved.token,
    memoKey,
    apiUrl,
    kvKey,
    cacheBase,
    undefined,
    undefined,
    undefined,
  );
  const config = tier.hit ? tier.config : await defaultLoader(env.DB, campaignId, readMode);
  if (!config) return null;
  return { version: resolved.version, token: resolved.token, config };
}
