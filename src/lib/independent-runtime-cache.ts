/**
 * @module independent-runtime-cache
 * @description Tiered cache (`L0 10m -> L1 Cache API 7d -> 3-region R2 Smart Tiered Cache (7d TTL / 30d SWR) -> D1`, 0 KV in prod)
 * for v1 independent flow authority (`currentFlow`) and active landing/offer eligibility (`eligibleIds`).
 */
import type { Env } from "../types";
import { configSelectorMemoMs, contentKvCacheTtlSeconds } from "./env-tuning";
import { readCampaignEpoch, readLandingEpoch, readLiveConfigVersion, readOfferEpoch } from "./live-config-cache";
import { l1RevalidationDue } from "./live-config-l1";
import { deleteCacheEntry, readCacheJson, writeCacheJson } from "./livecfg-cache-store";
import { fetchTieredLiveConfigManifest, fetchTieredSharedBlockJson } from "./livecfg-serve-fetch";
import {
  liveConfigServeToken,
  publishLiveConfigTieredJson,
  resolveLiveConfigTieredOrigin,
} from "./livecfg-serve-token";
import type { DeferTask } from "./outbound-subid";
import type { FlowRuntimeVersion } from "./runtime-versions";
import { TieredCache } from "./tiered-cache";

export interface IndependentCurrentFlow {
  collect_clicks: number;
  parameters: string | null;
  use_title_as_keyword: number;
}

interface StableSnapshot<T> {
  version: string;
  scope: string;
  data: T;
}

const L0_TTL_MS = 10 * 60 * 1000;
const L0_MAX_ENTRIES = 512;
const LONG_EDGE_TTL_SECONDS = 7 * 86_400;
const LONG_R2_SWR_SECONDS = 30 * 86_400;
const LONG_R2_CACHE_CONTROL = `public, max-age=${LONG_EDGE_TTL_SECONDS}, s-maxage=${LONG_EDGE_TTL_SECONDS}, stale-while-revalidate=${LONG_R2_SWR_SECONDS}`;
const DEFAULT_CACHE_BASE = "https://livecfg.internal";

const currentFlowCache = new TieredCache<string, IndependentCurrentFlow | null>({
  ttlMs: L0_TTL_MS,
  maxEntries: L0_MAX_ENTRIES,
});
const eligibleIdsCache = new TieredCache<string, string[]>({
  ttlMs: L0_TTL_MS,
  maxEntries: L0_MAX_ENTRIES,
});
const revalState = new Map<string, number>();

/** Clears isolate-local caches for independent runtime lookups (test isolation). */
export function resetIndependentRuntimeCaches(): void {
  currentFlowCache.invalidateAll();
  eligibleIdsCache.invalidateAll();
  revalState.clear();
}

function scheduleTask(task: Promise<unknown>, defer?: DeferTask): void {
  const safe = task.catch(() => {});
  if (defer) defer(safe);
  else void safe;
}

function canUseTieredR2(env: Env): boolean {
  return Boolean(env.CLICK_TOKEN_SECRET?.trim() && resolveLiveConfigTieredOrigin(env));
}

function isCurrentFlowRow(value: unknown): value is IndependentCurrentFlow {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.collect_clicks === "number" &&
    (row.parameters === null || typeof row.parameters === "string") &&
    typeof row.use_title_as_keyword === "number"
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isStableSnapshot<T>(validate: (v: unknown) => v is T) {
  return (value: unknown): value is StableSnapshot<T> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const o = value as Record<string, unknown>;
    return typeof o.version === "string" && o.version !== "" && typeof o.scope === "string" && validate(o.data);
  };
}

function cacheApiUrl(path: string, cacheBase?: string): string {
  const base = (cacheBase ?? DEFAULT_CACHE_BASE).replace(/\/$/, "");
  return `${base}/__livecfg/v1/${path}`;
}

function scheduleR2ManifestReval(
  env: Env,
  stableId: string,
  l1Url: string,
  snap: StableSnapshot<unknown>,
  campaignId: string | null,
  invalidate: () => void,
  defer: DeferTask,
): void {
  const now = Date.now();
  if (!l1RevalidationDue(revalState, stableId, now, configSelectorMemoMs(env))) return;
  revalState.set(stableId, now);
  scheduleTask(
    Promise.resolve().then(async () => {
      const manifest = await fetchTieredLiveConfigManifest(env);
      if (!manifest) return;
      const liveScope = campaignId ? (manifest.epochs[campaignId] ?? "0") : snap.scope;
      if (manifest.version !== snap.version || liveScope !== snap.scope) {
        invalidate();
        await deleteCacheEntry(l1Url);
      }
    }),
    defer,
  );
}

async function loadCurrentFlowViaR2(
  env: Env,
  version: FlowRuntimeVersion,
  stableId: string,
  l1Url: string,
  loader: () => Promise<IndependentCurrentFlow | null>,
  defer?: DeferTask,
): Promise<IndependentCurrentFlow | null> {
  const validate = isStableSnapshot(isCurrentFlowRow);
  const result = await currentFlowCache.get(`r2:${stableId}`, async () => {
    const snap = await readCacheJson(l1Url, validate);
    if (snap) {
      if (defer) {
        scheduleR2ManifestReval(
          env,
          stableId,
          l1Url,
          snap,
          version.campaignId,
          () => currentFlowCache.invalidateAll(),
          defer,
        );
      }
      return snap.data;
    }
    const token = await liveConfigServeToken(env.CLICK_TOKEN_SECRET!.trim(), stableId);
    const objKey = `__livecfg/v1/ind-flow/${encodeURIComponent(version.campaignId)}-${encodeURIComponent(version.flowId)}-${token}.json`;
    const tiered = await fetchTieredSharedBlockJson(
      env,
      objKey,
      validate,
      undefined,
      undefined,
      LONG_EDGE_TTL_SECONDS,
    );
    if (tiered) {
      scheduleTask(writeCacheJson(l1Url, tiered, LONG_EDGE_TTL_SECONDS), defer);
      return tiered.data;
    }
    const [fresh, manifest] = await Promise.all([loader(), fetchTieredLiveConfigManifest(env)]);
    if (fresh !== null) {
      const nextSnap: StableSnapshot<IndependentCurrentFlow> = {
        version: manifest?.version ?? "v1",
        scope: manifest?.epochs[version.campaignId] ?? "0",
        data: fresh,
      };
      scheduleTask(writeCacheJson(l1Url, nextSnap, LONG_EDGE_TTL_SECONDS), defer);
      scheduleTask(publishLiveConfigTieredJson(env, objKey, nextSnap, LONG_R2_CACHE_CONTROL), defer);
    }
    return fresh;
  });
  if (result === null) currentFlowCache.invalidate(`r2:${stableId}`);
  return result;
}

/**
 * Tiered-cached lookup for independent `currentFlow`.
 * Production (R2 Smart Tiered Cache): `L0 10m -> L1 7d -> 3-region R2 (7d/30d SWR) -> D1` (0 KV).
 */
export async function loadIndependentCurrentFlowCached(
  env: Env,
  version: FlowRuntimeVersion,
  loader: () => Promise<IndependentCurrentFlow | null>,
  defer?: DeferTask,
  cacheBase?: string,
): Promise<IndependentCurrentFlow | null> {
  const stableId = `ind-flow:${version.campaignId}:${version.flowId}`;
  const l1Url = cacheApiUrl(
    `ind-flow-latest/${encodeURIComponent(version.campaignId)}/${encodeURIComponent(version.flowId)}`,
    cacheBase,
  );
  if (canUseTieredR2(env)) {
    return loadCurrentFlowViaR2(env, version, stableId, l1Url, loader, defer);
  }
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") return loader();
  const [cfgVersion, epoch] = await Promise.all([
    readLiveConfigVersion(env, defer),
    readCampaignEpoch(env, version.campaignId, defer),
  ]);
  if (!cfgVersion || epoch.status === "unavailable") return loader();
  const scope = epoch.token ?? "0";
  const cacheKey = `ind-flow:v1:${version.campaignId}:${version.flowId}:${cfgVersion}:${scope}`;
  const result = await currentFlowCache.get(cacheKey, async () => {
    const snap = await readCacheJson(l1Url, isStableSnapshot(isCurrentFlowRow));
    if (snap && snap.version === cfgVersion && snap.scope === scope) return snap.data;
    try {
      const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isCurrentFlowRow(parsed)) {
          scheduleTask(
            writeCacheJson(l1Url, { version: cfgVersion, scope, data: parsed }, LONG_EDGE_TTL_SECONDS),
            defer,
          );
          return parsed;
        }
      }
    } catch {
      // KV read failure falls back to D1.
    }
    const fresh = await loader();
    if (fresh !== null) {
      scheduleTask(writeCacheJson(l1Url, { version: cfgVersion, scope, data: fresh }, LONG_EDGE_TTL_SECONDS), defer);
      scheduleTask(kv.put(cacheKey, JSON.stringify(fresh), { expirationTtl: LONG_EDGE_TTL_SECONDS }), defer);
    }
    return fresh;
  });
  if (result === null) currentFlowCache.invalidate(cacheKey);
  return result;
}

async function loadEligibleIdsViaR2(
  env: Env,
  kind: "landing" | "offer",
  unique: readonly string[],
  idsKey: string,
  stableId: string,
  l1Url: string,
  loader: (uniqueIds: readonly string[]) => Promise<Set<string>>,
  defer?: DeferTask,
): Promise<Set<string>> {
  const validate = isStableSnapshot(isStringArray);
  const list = await eligibleIdsCache.get(`r2:${stableId}`, async () => {
    const snap = await readCacheJson(l1Url, validate);
    if (snap) {
      if (defer) {
        scheduleR2ManifestReval(env, stableId, l1Url, snap, null, () => eligibleIdsCache.invalidateAll(), defer);
      }
      return snap.data;
    }
    const token = await liveConfigServeToken(env.CLICK_TOKEN_SECRET!.trim(), stableId);
    const objKey = `__livecfg/v1/ind-elig/${kind}/${encodeURIComponent(idsKey)}-${token}.json`;
    const tiered = await fetchTieredSharedBlockJson(
      env,
      objKey,
      validate,
      undefined,
      undefined,
      LONG_EDGE_TTL_SECONDS,
    );
    if (tiered) {
      scheduleTask(writeCacheJson(l1Url, tiered, LONG_EDGE_TTL_SECONDS), defer);
      return tiered.data;
    }
    const [freshSet, manifest] = await Promise.all([loader(unique), fetchTieredLiveConfigManifest(env)]);
    const fresh = [...freshSet];
    const nextSnap: StableSnapshot<string[]> = { version: manifest?.version ?? "v1", scope: "0", data: fresh };
    scheduleTask(writeCacheJson(l1Url, nextSnap, LONG_EDGE_TTL_SECONDS), defer);
    scheduleTask(publishLiveConfigTieredJson(env, objKey, nextSnap, LONG_R2_CACHE_CONTROL), defer);
    return fresh;
  });
  return new Set(list);
}

/**
 * Tiered-cached lookup for active independent landing/offer IDs.
 * Production (R2 Smart Tiered Cache): `L0 10m -> L1 7d -> 3-region R2 (7d/30d SWR) -> D1` (0 KV).
 */
export async function loadIndependentEligibleIdsCached(
  env: Env,
  kind: "landing" | "offer",
  ids: readonly string[],
  loader: (uniqueIds: readonly string[]) => Promise<Set<string>>,
  defer?: DeferTask,
  cacheBase?: string,
): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))].sort();
  if (!unique.length) return new Set();
  const idsKey = unique.join(",");
  const stableId = `ind-elig:${kind}:${idsKey}`;
  const l1Url = cacheApiUrl(`ind-elig-latest/${kind}/${encodeURIComponent(idsKey)}`, cacheBase);
  if (canUseTieredR2(env)) {
    return loadEligibleIdsViaR2(env, kind, unique, idsKey, stableId, l1Url, loader, defer);
  }
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") return loader(unique);
  const readEpoch = kind === "landing" ? readLandingEpoch : readOfferEpoch;
  const [cfgVersion, epochs] = await Promise.all([
    readLiveConfigVersion(env, defer),
    Promise.all(unique.map((id) => readEpoch(env, id, defer))),
  ]);
  if (!cfgVersion) return loader(unique);
  const scope = unique.map((id, index) => `${id}@${epochs[index] ?? "0"}`).join(",");
  const cacheKey = `ind-elig:v1:${kind}:${cfgVersion}:${scope}`;
  const list = await eligibleIdsCache.get(cacheKey, async () => {
    const snap = await readCacheJson(l1Url, isStableSnapshot(isStringArray));
    if (snap && snap.version === cfgVersion && snap.scope === scope) return snap.data;
    try {
      const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isStringArray(parsed)) {
          scheduleTask(
            writeCacheJson(l1Url, { version: cfgVersion, scope, data: parsed }, LONG_EDGE_TTL_SECONDS),
            defer,
          );
          return parsed;
        }
      }
    } catch {
      // KV read failure falls back to D1.
    }
    const fresh = [...(await loader(unique))];
    scheduleTask(writeCacheJson(l1Url, { version: cfgVersion, scope, data: fresh }, LONG_EDGE_TTL_SECONDS), defer);
    scheduleTask(kv.put(cacheKey, JSON.stringify(fresh), { expirationTtl: LONG_EDGE_TTL_SECONDS }), defer);
    return fresh;
  });
  return new Set(list);
}
