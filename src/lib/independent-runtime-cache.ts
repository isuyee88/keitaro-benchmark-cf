/**
 * @module independent-runtime-cache
 * @description Epoch-sharded tiered cache (`L0 10m + Singleflight + stable-URL L1 Cache API 7d + edge KV 7d`)
 * for v1 independent flow authority (`currentFlow`) and active landing/offer eligibility (`eligibleIds`),
 * eliminating serial cross-region KV/D1 roundtrips on cold & warm landing-page and CTA hot paths.
 */
import type { Env } from "../types";
import { configSelectorMemoMs, contentKvCacheTtlSeconds } from "./env-tuning";
import { readCampaignEpoch, readLandingEpoch, readLiveConfigVersion, readOfferEpoch } from "./live-config-cache";
import { l1RevalidationDue } from "./live-config-l1";
import { deleteCacheEntry, readCacheJson, writeCacheJson } from "./livecfg-cache-store";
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

function scheduleKvWrite(
  kv: NonNullable<Env["DOMAIN_CONFIG_CACHE"]>,
  cacheKey: string,
  payload: string,
  ttlSeconds: number,
  defer?: DeferTask,
): void {
  scheduleTask(kv.put(cacheKey, payload, { expirationTtl: ttlSeconds }), defer);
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

/**
 * Tiered-cached lookup for independent `currentFlow`, sharded by `(campaignId, flowId, liveConfigVersion, campaignEpoch)`.
 * With `defer`, cold isolates serve directly from the stable-URL L1 snapshot (0 KV/0 D1) and revalidate in `waitUntil`.
 */
export async function loadIndependentCurrentFlowCached(
  env: Env,
  version: FlowRuntimeVersion,
  loader: () => Promise<IndependentCurrentFlow | null>,
  defer?: DeferTask,
  cacheBase?: string,
): Promise<IndependentCurrentFlow | null> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") return loader();
  const stableId = `ind-flow:${version.campaignId}:${version.flowId}`;
  const l1Url = cacheApiUrl(
    `ind-flow-latest/${encodeURIComponent(version.campaignId)}/${encodeURIComponent(version.flowId)}`,
    cacheBase,
  );
  if (defer) {
    const fast = await currentFlowCache.get(`latest:${stableId}`, async () => {
      const snap = await readCacheJson(l1Url, isStableSnapshot(isCurrentFlowRow));
      if (!snap) return null;
      const now = Date.now();
      if (l1RevalidationDue(revalState, stableId, now, configSelectorMemoMs(env))) {
        revalState.set(stableId, now);
        scheduleTask(
          (async () => {
            const [liveVer, ep] = await Promise.all([
              readLiveConfigVersion(env),
              readCampaignEpoch(env, version.campaignId),
            ]);
            if (liveVer && (liveVer !== snap.version || (ep.status !== "unavailable" && (ep.token ?? "0") !== snap.scope))) {
              currentFlowCache.invalidateAll();
              await deleteCacheEntry(l1Url);
            }
          })(),
          defer,
        );
      }
      return snap.data;
    });
    if (fast !== null) return fast;
    currentFlowCache.invalidate(`latest:${stableId}`);
  }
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
      scheduleKvWrite(kv, cacheKey, JSON.stringify(fresh), LONG_EDGE_TTL_SECONDS, defer);
    }
    return fresh;
  });
  if (result === null) currentFlowCache.invalidate(cacheKey);
  return result;
}

/**
 * Tiered-cached lookup for active independent landing/offer IDs, sharded by `(kind, liveConfigVersion, entityEpochs)`.
 * With `defer`, cold isolates serve directly from the stable-URL L1 snapshot (0 KV/0 D1) and revalidate in `waitUntil`.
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
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") return loader(unique);
  const readEpoch = kind === "landing" ? readLandingEpoch : readOfferEpoch;
  const idsKey = unique.join(",");
  const stableId = `ind-elig:${kind}:${idsKey}`;
  const l1Url = cacheApiUrl(`ind-elig-latest/${kind}/${encodeURIComponent(idsKey)}`, cacheBase);
  if (defer) {
    let hit = false;
    const fast = await eligibleIdsCache.get(`latest:${stableId}`, async () => {
      const snap = await readCacheJson(l1Url, isStableSnapshot(isStringArray));
      if (!snap) return [];
      hit = true;
      const now = Date.now();
      if (l1RevalidationDue(revalState, stableId, now, configSelectorMemoMs(env))) {
        revalState.set(stableId, now);
        scheduleTask(
          (async () => {
            const [liveVer, epochs] = await Promise.all([
              readLiveConfigVersion(env),
              Promise.all(unique.map((id) => readEpoch(env, id))),
            ]);
            const liveScope = unique.map((id, idx) => `${id}@${epochs[idx] ?? "0"}`).join(",");
            if (liveVer && (liveVer !== snap.version || liveScope !== snap.scope)) {
              eligibleIdsCache.invalidateAll();
              await deleteCacheEntry(l1Url);
            }
          })(),
          defer,
        );
      }
      return snap.data;
    });
    if (hit || fast.length > 0) return new Set(fast);
    eligibleIdsCache.invalidate(`latest:${stableId}`);
  }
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
    scheduleKvWrite(kv, cacheKey, JSON.stringify(fresh), LONG_EDGE_TTL_SECONDS, defer);
    return fresh;
  });
  return new Set(list);
}
