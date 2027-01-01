/**
 * @module independent-runtime-cache
 * @description Epoch-sharded tiered cache (`L0 + Singleflight + KV`) for v1 independent flow
 * authority (`currentFlow`) and active landing/offer eligibility (`eligibleIds`), eliminating
 * serial cross-region D1 primary roundtrips on the landing-page and CTA click hot paths.
 */
import type { Env } from "../types";
import { contentKvCacheTtlSeconds } from "./env-tuning";
import {
  liveConfigCacheTtlSeconds,
  readCampaignEpoch,
  readLandingEpoch,
  readLiveConfigVersion,
  readOfferEpoch,
} from "./live-config-cache";
import type { DeferTask } from "./outbound-subid";
import type { FlowRuntimeVersion } from "./runtime-versions";
import { TieredCache } from "./tiered-cache";

export interface IndependentCurrentFlow {
  collect_clicks: number;
  parameters: string | null;
  use_title_as_keyword: number;
}

const L0_TTL_MS = 60_000;
const L0_MAX_ENTRIES = 512;

const currentFlowCache = new TieredCache<string, IndependentCurrentFlow | null>({
  ttlMs: L0_TTL_MS,
  maxEntries: L0_MAX_ENTRIES,
});

const eligibleIdsCache = new TieredCache<string, string[]>({
  ttlMs: L0_TTL_MS,
  maxEntries: L0_MAX_ENTRIES,
});

/** Clears isolate-local caches for independent runtime lookups (test isolation). */
export function resetIndependentRuntimeCaches(): void {
  currentFlowCache.invalidateAll();
  eligibleIdsCache.invalidateAll();
}

function scheduleKvWrite(
  kv: NonNullable<Env["DOMAIN_CONFIG_CACHE"]>,
  cacheKey: string,
  payload: string,
  ttlSeconds: number,
  defer?: DeferTask,
): void {
  const write = kv.put(cacheKey, payload, { expirationTtl: ttlSeconds }).catch(() => {});
  if (defer) defer(write);
  else void write;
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

/**
 * Tiered-cached lookup for independent `currentFlow`, sharded by `(campaignId, flowId, liveConfigVersion, campaignEpoch)`.
 * Falls back directly to `loader` when `DOMAIN_CONFIG_CACHE` is unbound (e.g., bare SQLite unit tests).
 */
export async function loadIndependentCurrentFlowCached(
  env: Env,
  version: FlowRuntimeVersion,
  loader: () => Promise<IndependentCurrentFlow | null>,
  defer?: DeferTask,
): Promise<IndependentCurrentFlow | null> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") return loader();
  const [cfgVersion, epoch] = await Promise.all([
    readLiveConfigVersion(env, defer),
    readCampaignEpoch(env, version.campaignId, defer),
  ]);
  if (!cfgVersion || epoch.status === "unavailable") return loader();
  const cacheKey = `ind-flow:v1:${version.campaignId}:${version.flowId}:${cfgVersion}:${epoch.token ?? "0"}`;
  const result = await currentFlowCache.get(cacheKey, async () => {
    try {
      const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isCurrentFlowRow(parsed)) return parsed;
      }
    } catch {
      // KV read failure falls back to D1.
    }
    const fresh = await loader();
    if (fresh !== null) {
      scheduleKvWrite(kv, cacheKey, JSON.stringify(fresh), liveConfigCacheTtlSeconds(env), defer);
    }
    return fresh;
  });
  if (result === null) currentFlowCache.invalidate(cacheKey);
  return result;
}

/**
 * Tiered-cached lookup for active independent landing/offer IDs, sharded by `(kind, liveConfigVersion, entityEpochs)`.
 * Falls back directly to `loader` when `DOMAIN_CONFIG_CACHE` is unbound (e.g., bare SQLite unit tests).
 */
export async function loadIndependentEligibleIdsCached(
  env: Env,
  kind: "landing" | "offer",
  ids: readonly string[],
  loader: (uniqueIds: readonly string[]) => Promise<Set<string>>,
  defer?: DeferTask,
): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))].sort();
  if (!unique.length) return new Set();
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
    try {
      const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) return parsed;
      }
    } catch {
      // KV read failure falls back to D1.
    }
    const fresh = [...(await loader(unique))];
    scheduleKvWrite(kv, cacheKey, JSON.stringify(fresh), liveConfigCacheTtlSeconds(env), defer);
    return fresh;
  });
  return new Set(list);
}
