/**
 * @module live-config-cache/l1-revalidation
 * @description Colo-local L1 snapshot serving, TTL renewal, seeding, and throttled
 * background selector revalidation for live-config-cache.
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
import {
  epochMemo,
  getEpochRevision,
  l1RefreshedAt,
  l1RevalidatedAt,
  l1RevalidationInFlight,
  memoSet,
  setVersionMemo,
} from "./memo-state";
import { fetchTieredLiveConfigManifest, fetchTieredLiveConfigSnapshot } from "../livecfg-serve-fetch";
import { publishLiveConfigTieredSnapshot, resolveLiveConfigTieredOrigin } from "../livecfg-serve-token";
import { readCampaignEpochEdgeCached, readVersionEdgeCached } from "./selectors";
import { isLiveConfig, parseConfig, readApiJson } from "./ttl-and-codecs";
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

/**
 * 快照命中后的后台选择器重验（`waitUntil`）：读权威 version+epoch，与快照对比；
 * 未变化/选择器不可用 → 什么都不做（调用方可续期旧快照）；
 * 变化 → 立即切换 memos、删除旧 L1/latest，并拉取新配置原地写回 L1 + `liveConfigMemo`；
 * 回填失败则保留删除，让下一击走权威路径。
 * 按 `CONFIG_SELECTOR_MEMO_MS` 节流，避免每击都付一次 KV 读。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @param cacheBase - Optional zone origin base URL for Cache API.
 * @param snapshot - Served L1 snapshot to validate against authoritative selectors.
 * @param defer - Optional `waitUntil` scheduler.
 * @param continent - Optional visitor continent hint.
 * @param colo - Optional executing Cloudflare PoP IATA code.
 * @returns Promise of revalidation outcome if scheduled, or `null` if throttled/unscheduled.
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
  version: string,
  token: string | null,
): Promise<LiveConfig | null> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  try {
    const raw = await cache.get(liveConfigLatestKey(campaignId));
    const latest = raw ? parseL1Snapshot<LiveConfig>(JSON.parse(raw), isLiveConfig) : null;
    if (latest && latest.version === version && latest.token === token) return latest.config;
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
): Promise<LiveConfig | null> {
  try {
    const api = await readApiJson(epochScopedApiUrl(version, token, campaignId, cacheBase), isLiveConfig);
    if (api) return api;
  } catch {
    /* 继续下一层 */
  }
  const cache = kv(env);
  if (cache && typeof cache.get === "function") {
    try {
      const { kvKey } = epochScopedNames(version, token, campaignId);
      const hit = parseConfig(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
      if (hit) return hit;
    } catch {
      /* 继续下一层 */
    }
  }
  if (!env.DB) return null;
  try {
    return await loadLiveClickConfig(env.DB, campaignId, "primary");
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
): Promise<{ config: LiveConfig; latestFresh: boolean } | null> {
  const latestConfig = await readFreshLatestForRevalidation(env, campaignId, version, token);
  if (latestConfig) return { config: latestConfig, latestFresh: true };
  const fallback = await readFallbackConfigForRevalidation(env, campaignId, cacheBase, version, token);
  return fallback ? { config: fallback, latestFresh: false } : null;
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
): Promise<{ config: LiveConfig; tieredFresh: boolean } | null> {
  if (fromTiered) {
    const snap = await fetchTieredLiveConfigSnapshot(env, campaignId, continent, colo);
    if (snap && snap.version === version && snap.token === token) {
      return { config: snap.config, tieredFresh: true };
    }
  }
  const fetched = await fetchConfigForRevalidation(env, campaignId, cacheBase, version, token);
  if (!fromTiered && !fetched?.latestFresh) {
    const cache = kv(env);
    if (cache && typeof cache.delete === "function") {
      await cache.delete(liveConfigLatestKey(campaignId)).catch(() => {});
    }
  }
  return fetched ? { config: fetched.config, tieredFresh: false } : null;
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
  const freshSnap: LiveConfigL1Snapshot<LiveConfig> = { version, token, config: refreshed.config };
  await Promise.all([
    writeL1Snapshot<LiveConfig>(campaignId, cacheBase, freshSnap, configL1SnapshotTtlSeconds(env)),
    ...(refreshed.tieredFresh ? [] : [publishLiveConfigTieredSnapshot(env, campaignId, freshSnap).catch(() => false)]),
  ]);
  return "changed";
}

/**
 * L1 快照命中：把快照选择器与内容同时播种进本 isolate 的 memo（后续点击 0 I/O），并按节流触发后台权威重验。
 * 重验未变/选择器不可用 → 续期或补写旧快照；重验发现变化 → 由 `revalidateL1Selector` 原地替换 L1/memo
 * （回填失败保留删除），此处不再回写旧快照，避免回填与续期竞态覆盖新配置。
 * 仅在有 defer（302 热路径）时启用——无 executionCtx 的调用方仍走权威路径，避免无界陈旧。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @param cacheBase - Optional zone origin base URL.
 * @param snapshot - Validated L1 or `latest` KV snapshot.
 * @param onSource - Optional source telemetry callback.
 * @param defer - `waitUntil` task scheduler.
 * @param source - Origin tier of the snapshot (`"l1"` or `"kv"`).
 * @param continent - Optional visitor continent hint.
 * @param colo - Optional executing Cloudflare PoP IATA code.
 * @returns The snapshot's {@link LiveConfig} payload.
 */
export function serveL1Snapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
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
  const commitSnapshot = (): Promise<void> | null =>
    source === "kv" || source === "cache"
      ? l1SeedTask(env, campaignId, cacheBase, snapshot.version, snapshot.token, snapshot.config)
      : refreshL1SnapshotTtl(env, campaignId, cacheBase, snapshot);
  if (revalidation) {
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
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
): Promise<void> | null {
  const intervalMs = (configL1SnapshotTtlSeconds(env) * 1000) / 2;
  const now = Date.now();
  const last = l1RefreshedAt.get(campaignId);
  if (last !== undefined && now - last < intervalMs) return null;
  l1RefreshedAt.set(campaignId, now);
  return writeL1Snapshot<LiveConfig>(campaignId, cacheBase, snapshot, configL1SnapshotTtlSeconds(env)).catch(() => {});
}

function l1SeedTask(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  config: LiveConfig,
): Promise<void> | null {
  if (!configL1SnapshotEnabled(env)) return null;
  return writeL1Snapshot<LiveConfig>(
    campaignId,
    cacheBase,
    { version, token, config },
    configL1SnapshotTtlSeconds(env),
  ).catch(() => {});
}

/**
 * 在 Cache API / KV 命中路径上补写 colo-local L1 快照（fire-and-forget，不阻塞 302）。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @param cacheBase - Optional zone origin base URL.
 * @param version - Global config version token.
 * @param token - Campaign epoch token.
 * @param config - Validated live click config.
 * @param defer - Optional `waitUntil` scheduler.
 */
export function seedL1Snapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  config: LiveConfig,
  defer: DeferTask | undefined,
  backfillTiered = false,
): void {
  if (!defer) return;
  const task = l1SeedTask(env, campaignId, cacheBase, version, token, config);
  if (task) defer(task);
  if (backfillTiered && configL1SnapshotEnabled(env) && resolveLiveConfigTieredOrigin(env)) {
    defer(publishLiveConfigTieredSnapshot(env, campaignId, { version, token, config }).catch(() => false));
  }
}
