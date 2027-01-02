/**
 * @module src/lib/landing-entry-bundle
 * Single-file aggregated R2 Smart Tiered Cache bundle (`LandingEntryBundleV1`) for `/c/:alias`
 * landing page entries. Collapses 4 sequential cold-colo R2 hops (alias -> liveConfig ->
 * flowVersion -> currentFlow/eligibleIds/landingHtml) + capture check into 1 regional R2 GET
 * (`L0 10m -> L1 Cache API 7d -> 3-region R2 7d TTL / 30d SWR`, zero KV reads/writes).
 */
import { normalizeEntityAlias } from "../../shared/entity-alias";
import type { Env } from "../types";
import { configSelectorMemoMs } from "./env-tuning";
import type { IndependentCurrentFlow } from "./independent-runtime-cache";
import type { LiveConfig } from "./live-config-cache";
import { l1RevalidationDue } from "./live-config-l1";
import { deleteCacheEntry, readCacheJson, writeCacheJson } from "./livecfg-cache-store";
import { fetchTieredLiveConfigManifest, fetchTieredSharedBlockJson } from "./livecfg-serve-fetch";
import {
  liveConfigServeToken,
  publishLiveConfigTieredJson,
  resolveLiveConfigTieredOrigin,
} from "./livecfg-serve-token";
import type { DeferTask } from "./outbound-subid";
import type { FlowDeliveryVersion } from "./runtime-delivery-versions";
import type { FlowRuntimeVersion, LandingRuntimeVersion } from "./runtime-versions";
import { TieredCache } from "./tiered-cache";

export interface IndependentFlowMeta {
  currentFlow: IndependentCurrentFlow;
  eligibleLandingIds: string[];
  eligibleOfferIds: string[];
}

export interface LandingEntryBundleV1 {
  v: 1;
  version: string;
  campaignId: string;
  campaignEpoch: string;
  liveConfig: NonNullable<LiveConfig>;
  flowVersions: Record<string, FlowRuntimeVersion | FlowDeliveryVersion>;
  independentMeta: Record<string, IndependentFlowMeta>;
  landings: Record<string, LandingRuntimeVersion>;
  captureEnabled: boolean;
  builtAt: number;
}

export interface AliasBundleTarget {
  alias: string;
  host: string;
  allowAnyDomainFallback: boolean;
  cacheBase?: string;
  continent?: string;
  colo?: string;
}

export interface LandingBundlePublishInput {
  campaignId: string;
  liveConfig: NonNullable<LiveConfig>;
  flowVersion?: FlowRuntimeVersion | FlowDeliveryVersion;
  independentMeta?: Record<string, IndependentFlowMeta>;
  landings?: Record<string, LandingRuntimeVersion>;
  captureEnabled: boolean;
}

export const BUNDLE_MAX_BYTES = 512 * 1024;
const BUNDLE_L0_TTL_MS = 10 * 60 * 1000;
const BUNDLE_L0_MAX_ENTRIES = 128;
const BUNDLE_LONG_TTL_SEC = 7 * 86_400;
const BUNDLE_R2_SWR_SEC = 30 * 86_400;
const BUNDLE_R2_CACHE_CONTROL = `public, max-age=${BUNDLE_LONG_TTL_SEC}, s-maxage=${BUNDLE_LONG_TTL_SEC}, stale-while-revalidate=${BUNDLE_R2_SWR_SEC}`;
const DEFAULT_CACHE_BASE = "https://livecfg.internal";

const bundleL0Cache = new TieredCache<string, LandingEntryBundleV1 | null>({
  ttlMs: BUNDLE_L0_TTL_MS,
  maxEntries: BUNDLE_L0_MAX_ENTRIES,
});
const bundleRevalAt = new Map<string, number>();

/** Clears isolate-local landing entry bundle caches (invalidation & test isolation). */
export function resetLandingEntryBundleCache(): void {
  bundleL0Cache.invalidateAll();
  bundleRevalAt.clear();
}

export function buildAliasBundleStableKey(host: string, allowAny: boolean, rawAlias: string): string | null {
  const cleanAlias = normalizeEntityAlias(rawAlias);
  if (!cleanAlias || cleanAlias.startsWith("ct3.")) return null;
  const cleanHost = host.toLowerCase().trim() || "_";
  return `${cleanHost}:${allowAny ? "1" : "0"}:${cleanAlias.toLowerCase()}`;
}

export function landingBundleR2ObjectKey(stableKey: string, token: string): string {
  return `__livecfg/v1/lp-bundle/${encodeURIComponent(stableKey)}-${token}.json`;
}

function landingBundleL1Url(stableKey: string, cacheBase?: string): string {
  const base = (cacheBase ?? DEFAULT_CACHE_BASE).replace(/\/$/, "");
  return `${base}/__livecfg/v1/lp-bundle-latest/${encodeURIComponent(stableKey)}`;
}

function scheduleTask(task: Promise<unknown>, defer?: DeferTask): void {
  const safe = task.catch(() => {});
  if (defer) defer(safe);
  else void safe;
}

function canUseTieredR2(env: Env, continent?: string, colo?: string): boolean {
  return Boolean(env.CLICK_TOKEN_SECRET?.trim() && resolveLiveConfigTieredOrigin(env, continent, colo));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isLandingEntryBundleV1(value: unknown): value is LandingEntryBundleV1 {
  if (!isPlainRecord(value)) return false;
  return (
    value.v === 1 &&
    typeof value.version === "string" &&
    value.version.length > 0 &&
    typeof value.campaignId === "string" &&
    value.campaignId.length > 0 &&
    typeof value.campaignEpoch === "string" &&
    isPlainRecord(value.liveConfig) &&
    isPlainRecord(value.flowVersions) &&
    isPlainRecord(value.independentMeta) &&
    isPlainRecord(value.landings) &&
    typeof value.captureEnabled === "boolean" &&
    typeof value.builtAt === "number"
  );
}

function scheduleBundleRevalidation(
  env: Env,
  stableKey: string,
  l1Url: string,
  bundle: LandingEntryBundleV1,
  defer: DeferTask,
  continent?: string,
  colo?: string,
): void {
  const now = Date.now();
  if (!l1RevalidationDue(bundleRevalAt, stableKey, now, configSelectorMemoMs(env))) return;
  bundleRevalAt.set(stableKey, now);
  scheduleTask(
    Promise.resolve().then(async () => {
      const manifest = await fetchTieredLiveConfigManifest(env, continent, colo);
      if (!manifest) return;
      const liveEpoch = manifest.epochs[bundle.campaignId] ?? "0";
      if (manifest.version !== bundle.version || liveEpoch !== bundle.campaignEpoch) {
        bundleL0Cache.invalidateAll();
        await deleteCacheEntry(l1Url);
      }
    }),
    defer,
  );
}

/**
 * Reads an aggregated `/c/:alias` landing entry bundle in 1 hop (`L0 -> L1 -> 3-region R2`, 0 KV).
 * Returns `null` when R2 Smart Tiered Cache is not configured or on cold miss (never caches nulls).
 */
export async function readLandingEntryBundleCached(
  env: Env,
  target: AliasBundleTarget,
  defer?: DeferTask,
): Promise<LandingEntryBundleV1 | null> {
  if (!canUseTieredR2(env, target.continent, target.colo)) return null;
  const stableKey = buildAliasBundleStableKey(target.host, target.allowAnyDomainFallback, target.alias);
  if (!stableKey) return null;
  const l1Url = landingBundleL1Url(stableKey, target.cacheBase);

  const resolved = await bundleL0Cache.get(stableKey, async () => {
    const l1 = await readCacheJson(l1Url, isLandingEntryBundleV1);
    if (l1) {
      if (defer) scheduleBundleRevalidation(env, stableKey, l1Url, l1, defer, target.continent, target.colo);
      return l1;
    }
    const token = await liveConfigServeToken(env.CLICK_TOKEN_SECRET!.trim(), `lp-bundle:${stableKey}`);
    const objKey = landingBundleR2ObjectKey(stableKey, token);
    const tiered = await fetchTieredSharedBlockJson(
      env,
      objKey,
      isLandingEntryBundleV1,
      target.continent,
      target.colo,
      BUNDLE_LONG_TTL_SEC,
    );
    if (tiered) {
      scheduleTask(writeCacheJson(l1Url, tiered, BUNDLE_LONG_TTL_SEC), defer);
      return tiered;
    }
    return null;
  });
  if (resolved === null) bundleL0Cache.invalidate(stableKey);
  return resolved;
}

/**
 * Enforces the 512KB serialized size guard: if oversized, omits `landings` HTML so
 * metadata stays bundled in 1 hop while large HTML falls back to concurrent R2 fetch.
 */
export function applyBundleSizeGuard(bundle: LandingEntryBundleV1): LandingEntryBundleV1 {
  const bytes = new TextEncoder().encode(JSON.stringify(bundle)).byteLength;
  if (bytes <= BUNDLE_MAX_BYTES) return bundle;
  return { ...bundle, landings: {} };
}

/**
 * Assembles and publishes a `LandingEntryBundleV1` to L0, L1 Cache API, and all 3 regional R2 buckets
 * with 7d edge TTL + 30d SWR. Designed to run in `waitUntil` after a cold miss.
 */
export async function publishLandingEntryBundle(
  env: Env,
  target: AliasBundleTarget,
  input: LandingBundlePublishInput,
): Promise<boolean> {
  if (!canUseTieredR2(env, target.continent, target.colo)) return false;
  const stableKey = buildAliasBundleStableKey(target.host, target.allowAnyDomainFallback, target.alias);
  if (!stableKey) return false;
  const manifest = await fetchTieredLiveConfigManifest(env, target.continent, target.colo);
  const flowVersions: LandingEntryBundleV1["flowVersions"] = {};
  if (input.flowVersion) {
    flowVersions[input.flowVersion.flowVersionId] = input.flowVersion;
  }
  const rawBundle: LandingEntryBundleV1 = {
    v: 1,
    version: manifest?.version ?? "v1",
    campaignId: input.campaignId,
    campaignEpoch: manifest?.epochs[input.campaignId] ?? "0",
    liveConfig: input.liveConfig,
    flowVersions,
    independentMeta: input.independentMeta ?? {},
    landings: input.landings ?? {},
    captureEnabled: input.captureEnabled,
    builtAt: Date.now(),
  };
  const guarded = applyBundleSizeGuard(rawBundle);
  const l1Url = landingBundleL1Url(stableKey, target.cacheBase);
  const token = await liveConfigServeToken(env.CLICK_TOKEN_SECRET!.trim(), `lp-bundle:${stableKey}`);
  const objKey = landingBundleR2ObjectKey(stableKey, token);
  bundleL0Cache.set(stableKey, guarded);
  const [, r2Ok] = await Promise.all([
    writeCacheJson(l1Url, guarded, BUNDLE_LONG_TTL_SEC).catch(() => {}),
    publishLiveConfigTieredJson(env, objKey, guarded, BUNDLE_R2_CACHE_CONTROL),
  ]);
  return r2Ok;
}

/**
 * Computes R2 object keys for all `(host, alias)` combinations to purge when campaigns mutate.
 */
export async function computeLandingBundlePurgeKeys(
  secret: string,
  aliases: readonly string[],
  hosts: readonly string[],
): Promise<string[]> {
  if (!secret || aliases.length === 0) return [];
  const uniqueAliases = [...new Set(aliases.map((a) => normalizeEntityAlias(a)).filter((a): a is string => Boolean(a)))];
  const uniqueHosts = [...new Set(["_", ...hosts.map((h) => h.toLowerCase().trim()).filter(Boolean)])];
  const keys: string[] = [];
  for (const alias of uniqueAliases) {
    for (const host of uniqueHosts) {
      const stableKey = buildAliasBundleStableKey(host, true, alias);
      if (!stableKey) continue;
      const tok = await liveConfigServeToken(secret, `lp-bundle:${stableKey}`);
      keys.push(landingBundleR2ObjectKey(stableKey, tok));
    }
  }
  return keys;
}
