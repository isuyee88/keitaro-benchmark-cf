/**
 * @module live-config-cache/l1-revalidation
 * @description Colo-local L1 snapshot serving, TTL renewal, seeding, and throttled
 * background selector revalidation for single-track `livecfg:v3` shared-block cache.
 */
import type { Env } from "../../types";
import { recordCacheOutcome } from "../cache-telemetry";
import {
  configL1SnapshotEnabled,
  configL1SnapshotTtlSeconds,
  configSelectorMemoMs,
  contentKvCacheTtlSeconds,
  selectorEdgeCacheTtlSeconds,
} from "../env-tuning";
import { loadLiveClickConfig } from "../live-click-config";
import {
  deleteL1Snapshot,
  l1RevalidationDue,
  parseL1Snapshot,
  writeL1Snapshot,
  type LiveConfigL1Snapshot,
} from "../live-config-l1";
import { fetchTieredLiveConfigManifest, fetchTieredLiveConfigSnapshot } from "../livecfg-serve-fetch";
import { publishLiveConfigTieredSnapshot, resolveLiveConfigTieredOrigin } from "../livecfg-serve-token";
import {
  epochMemo,
  getEpochRevision,
  l1RefreshedAt,
  l1RevalidatedAt,
  l1RevalidationInFlight,
  memoSet,
  setVersionMemo,
} from "./memo-state";
import { readCampaignEpochEdgeCached, readVersionEdgeCached } from "./selectors";
import { isCampaignDecisionBlockV3, parseCampaignDecisionBlockV3, type CampaignDecisionBlockV3 } from "./shared-blocks";
import { hydrateCampaignBlockV3, splitAndPublishSharedBlocksV3 } from "./shared-blocks-store";
import { readApiJson } from "./ttl-and-codecs";
import {
  epochScopedApiUrl,
  epochScopedNames,
  kv,
  liveConfigLatestKey,
  type DeferTask,
  type L1RevalidationOutcome,
  type LiveConfig,
  type LiveConfigCacheSource,
} from "./types";

interface RevalidatedPayload {
  config: NonNullable<LiveConfig>;
  block: CampaignDecisionBlockV3;
}

/**
 * 快照命中后的后台选择器重验（`waitUntil`）：读权威 version+epoch，与快照对比；
 * 未变化/选择器不可用 → 什么都不做（调用方可续期旧快照）；
 * 变化 → 立即切换 memos、删除旧 L1/latest，并拉取新配置原地写回 L1（v3 瘦块）+ `liveConfigMemo`；
 * 回填失败则保留删除，让下一击走权威路径。
 */
export function scheduleL1Revalidation(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
  defer: DeferTask | undefined,
  continent?: string,
  colo?: string,
): Promise<L1RevalidationOutcome> | null {
  if (!defer) return null;
  const existing = l1RevalidationInFlight.get(campaignId);
  if (existing) return existing;
  const now = Date.now();
  const edgeIntervalMs = selectorEdgeCacheTtlSeconds(env) * 1000;
  const throttleMs = resolveLiveConfigTieredOrigin(env, continent, colo)
    ? configSelectorMemoMs(env)
    : Math.max(configSelectorMemoMs(env), edgeIntervalMs);
  if (!l1RevalidationDue(l1RevalidatedAt, campaignId, now, throttleMs)) return null;
  l1RevalidatedAt.set(campaignId, now);
  const task = revalidateL1Selector(env, campaignId, cacheBase, snapshot, continent, colo)
    .catch((): L1RevalidationOutcome => "changed")
    .finally(() => {
      if (l1RevalidationInFlight.get(campaignId) === task) l1RevalidationInFlight.delete(campaignId);
    });
  l1RevalidationInFlight.set(campaignId, task);
  defer(task);
  return task;
}

async function readFreshLatestForRevalidation(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  continent?: string,
  colo?: string,
): Promise<RevalidatedPayload | null> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  try {
    const raw = await cache.get(liveConfigLatestKey(campaignId));
    const latest = raw ? parseL1Snapshot<CampaignDecisionBlockV3>(JSON.parse(raw), isCampaignDecisionBlockV3) : null;
    if (latest && latest.version === version && latest.token === token) {
      const hydrated = await hydrateCampaignBlockV3(env, version, latest.config, cacheBase, continent, colo);
      if (hydrated) return { config: hydrated, block: latest.config };
    }
  } catch {
    /* 读失败按未命中继续 */
  }
  return null;
}

async function readFallbackConfigForRevalidation(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  continent?: string,
  colo?: string,
): Promise<RevalidatedPayload | null> {
  try {
    const apiBlock = await readApiJson(
      epochScopedApiUrl(version, token, campaignId, cacheBase),
      isCampaignDecisionBlockV3,
    );
    if (apiBlock) {
      const hydrated = await hydrateCampaignBlockV3(env, version, apiBlock, cacheBase, continent, colo);
      if (hydrated) return { config: hydrated, block: apiBlock };
    }
  } catch {
    /* 继续下一层 */
  }
  const cache = kv(env);
  if (cache && typeof cache.get === "function") {
    try {
      const { kvKey } = epochScopedNames(version, token, campaignId);
      const kvBlock = parseCampaignDecisionBlockV3(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
      if (kvBlock) {
        const hydrated = await hydrateCampaignBlockV3(env, version, kvBlock, cacheBase, continent, colo);
        if (hydrated) return { config: hydrated, block: kvBlock };
      }
    } catch {
      /* 继续下一层 */
    }
  }
  if (!env.DB) return null;
  try {
    const loaded = await loadLiveClickConfig(env.DB, campaignId, "primary");
    if (!loaded) return null;
    const block = await splitAndPublishSharedBlocksV3(env, version, loaded, cacheBase);
    return { config: loaded, block };
  } catch {
    return null;
  }
}

async function fetchConfigForRevalidation(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  continent?: string,
  colo?: string,
): Promise<(RevalidatedPayload & { latestFresh: boolean }) | null> {
  const latest = await readFreshLatestForRevalidation(env, campaignId, cacheBase, version, token, continent, colo);
  if (latest) return { ...latest, latestFresh: true };
  const fallback = await readFallbackConfigForRevalidation(env, campaignId, cacheBase, version, token, continent, colo);
  return fallback ? { ...fallback, latestFresh: false } : null;
}

async function readCurrentSelectorsForRevalidation(
  env: Env,
  campaignId: string,
  continent?: string,
  colo?: string,
): Promise<{ version: string; token: string | null; fromTiered: boolean } | null> {
  if (resolveLiveConfigTieredOrigin(env, continent, colo)) {
    const manifest = await fetchTieredLiveConfigManifest(env, continent, colo);
    if (manifest) {
      return { version: manifest.version, token: manifest.epochs[campaignId] ?? null, fromTiered: true };
    }
  }
  const version = await readVersionEdgeCached(env);
  if (version === null) return null;
  const token = await readCampaignEpochEdgeCached(env, campaignId);
  if (token === undefined) return null;
  return { version, token, fromTiered: false };
}

async function refreshRevalidatedConfig(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  fromTiered: boolean,
  continent?: string,
  colo?: string,
): Promise<(RevalidatedPayload & { tieredFresh: boolean }) | null> {
  if (fromTiered) {
    const snap = await fetchTieredLiveConfigSnapshot(env, campaignId, continent, colo);
    if (snap && snap.version === version && snap.token === token) {
      const hydrated = await hydrateCampaignBlockV3(env, version, snap.config, cacheBase, continent, colo);
      if (hydrated) return { config: hydrated, block: snap.config, tieredFresh: true };
    }
  }
  const fetched = await fetchConfigForRevalidation(env, campaignId, cacheBase, version, token, continent, colo);
  if (!fromTiered && !fetched?.latestFresh) {
    const cache = kv(env);
    if (cache && typeof cache.delete === "function") {
      await cache.delete(liveConfigLatestKey(campaignId)).catch(() => {});
    }
  }
  return fetched ? { config: fetched.config, block: fetched.block, tieredFresh: false } : null;
}

async function revalidateL1Selector(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
  continent?: string,
  colo?: string,
): Promise<L1RevalidationOutcome> {
  const revisionAtStart = getEpochRevision();
  const current = await readCurrentSelectorsForRevalidation(env, campaignId, continent, colo);
  if (!current) return "unavailable";
  const { version, token, fromTiered } = current;
  if (version === snapshot.version && token === snapshot.token) return "unchanged";
  if (getEpochRevision() !== revisionAtStart) return "changed";

  const changedAt = Date.now();
  setVersionMemo({ at: changedAt, value: version });
  epochMemo.set(campaignId, { token, at: changedAt });
  await deleteL1Snapshot(campaignId, cacheBase);

  const refreshed = await refreshRevalidatedConfig(
    env,
    campaignId,
    cacheBase,
    version,
    token,
    fromTiered,
    continent,
    colo,
  );
  if (!refreshed || getEpochRevision() !== revisionAtStart) return "changed";

  const doneAt = Date.now();
  setVersionMemo({ at: doneAt, value: version });
  epochMemo.set(campaignId, { token, at: doneAt });
  memoSet(epochScopedNames(version, token, campaignId).memoKey, refreshed.config);
  const freshSnap: LiveConfigL1Snapshot<CampaignDecisionBlockV3> = { version, token, config: refreshed.block };
  await Promise.all([
    writeL1Snapshot<CampaignDecisionBlockV3>(campaignId, cacheBase, freshSnap, configL1SnapshotTtlSeconds(env)),
    ...(refreshed.tieredFresh ? [] : [publishLiveConfigTieredSnapshot(env, campaignId, freshSnap).catch(() => false)]),
  ]);
  return "changed";
}

/**
 * L1 快照命中：把快照选择器与水合后的完整内容播种进本 isolate 的 memo（后续点击 0 I/O），
 * 并按节流触发后台权威重验。续期/补写只落盘 v3 瘦 `CampaignDecisionBlockV3`。
 */
export function serveL1Snapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
  block: CampaignDecisionBlockV3,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
  defer: DeferTask,
  source: "l1" | "cache" | "kv" = "l1",
  continent?: string,
  colo?: string,
): LiveConfig {
  const now = Date.now();
  setVersionMemo({ at: now, value: snapshot.version });
  epochMemo.set(campaignId, { token: snapshot.token, at: now });
  memoSet(epochScopedNames(snapshot.version, snapshot.token, campaignId).memoKey, snapshot.config);
  const revalidation = scheduleL1Revalidation(env, campaignId, cacheBase, snapshot, defer, continent, colo);
  const blockSnap: LiveConfigL1Snapshot<CampaignDecisionBlockV3> = {
    version: snapshot.version,
    token: snapshot.token,
    config: block,
  };
  const isFreshRemoteFill = source === "kv" || source === "cache";
  const commitSnapshot = (): Promise<void> | null =>
    isFreshRemoteFill
      ? l1SeedTask(env, campaignId, cacheBase, snapshot.version, snapshot.token, block)
      : refreshL1SnapshotTtl(env, campaignId, cacheBase, blockSnap);
  if (isFreshRemoteFill) {
    // Seed L1 immediately so the very next click in this colo hits L1 without waiting for
    // background manifest revalidation; if revalidation detects a newer version it overwrites L1.
    const immediateSeed = commitSnapshot();
    if (immediateSeed) defer(immediateSeed);
  } else if (revalidation) {
    defer(
      revalidation
        .then(async (outcome) => {
          if (outcome === "changed") return;
          await commitSnapshot();
        })
        .catch(() => {}),
    );
  } else {
    const task = commitSnapshot();
    if (task) defer(task);
  }
  onSource?.(source);
  recordCacheOutcome("live-config", "hit", source);
  return snapshot.config;
}

function refreshL1SnapshotTtl(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<CampaignDecisionBlockV3>,
): Promise<void> | null {
  const intervalMs = (configL1SnapshotTtlSeconds(env) * 1000) / 2;
  const now = Date.now();
  const last = l1RefreshedAt.get(campaignId);
  if (last !== undefined && now - last < intervalMs) return null;
  l1RefreshedAt.set(campaignId, now);
  return writeL1Snapshot<CampaignDecisionBlockV3>(
    campaignId,
    cacheBase,
    snapshot,
    configL1SnapshotTtlSeconds(env),
  ).catch(() => {});
}

function l1SeedTask(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  block: CampaignDecisionBlockV3,
): Promise<void> | null {
  if (!configL1SnapshotEnabled(env)) return null;
  return writeL1Snapshot<CampaignDecisionBlockV3>(
    campaignId,
    cacheBase,
    { version, token, config: block },
    configL1SnapshotTtlSeconds(env),
  ).catch(() => {});
}

/**
 * 在 Cache API / KV 命中路径上补写 colo-local L1 快照（v3 瘦块，fire-and-forget，不阻塞 302）。
 */
export function seedL1Snapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  block: CampaignDecisionBlockV3,
  defer: DeferTask | undefined,
  backfillTiered = false,
): void {
  if (!defer) return;
  const task = l1SeedTask(env, campaignId, cacheBase, version, token, block);
  if (task) defer(task);
  if (backfillTiered && configL1SnapshotEnabled(env) && resolveLiveConfigTieredOrigin(env)) {
    defer(publishLiveConfigTieredSnapshot(env, campaignId, { version, token, config: block }).catch(() => false));
  }
}
