/**
 * @module src/lib/campaign-alias
 * Resolves an active Campaign ID by its URL alias (case-insensitive, trim-safe),
 * preferring a domain-bound match on the current request host before falling back
 * to unbound or any active Campaign with that alias.
 *
 * Production `/c/:alias` uses `resolveCampaignIdByAliasCached`:
 *   L0 (10m) -> stable-URL L1 Cache API (7d) -> 3-region R2 Smart Tiered Cache (7d TTL / 30d SWR, 0 KV) -> D1 replica.
 * Background `waitUntil` revalidation checks the R2 version manifest (0 KV) and evicts stale L1 entries.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { normalizeEntityAlias } from "../../shared/entity-alias";
import { hotPathSession, queryOne } from "../infra/db";
import type { Env } from "../types";
import { configSelectorMemoMs, contentKvCacheTtlSeconds } from "./env-tuning";
import { readLiveConfigVersion } from "./live-config-cache";
import { l1RevalidationDue } from "./live-config-l1";
import { deleteCacheEntry, readCacheJson, writeCacheJson } from "./livecfg-cache-store";
import { fetchTieredLiveConfigManifest, fetchTieredSharedBlockJson } from "./livecfg-serve-fetch";
import {
  liveConfigServeToken,
  publishLiveConfigTieredJson,
  resolveLiveConfigTieredOrigin,
} from "./livecfg-serve-token";
import type { DeferTask } from "./outbound-subid";
import { TieredCache } from "./tiered-cache";

interface CampaignAliasRow {
  id: number | string;
}

interface CachedAliasEntry {
  id: string;
}

interface AliasL1Snapshot {
  id: string;
  version: string;
}

const ALIAS_L0_TTL_MS = 10 * 60 * 1000;
const ALIAS_L0_MAX_ENTRIES = 512;
const ALIAS_LONG_TTL_SEC = 7 * 86_400;
const ALIAS_R2_SWR_SEC = 30 * 86_400;
const ALIAS_R2_CACHE_CONTROL = `public, max-age=${ALIAS_LONG_TTL_SEC}, s-maxage=${ALIAS_LONG_TTL_SEC}, stale-while-revalidate=${ALIAS_R2_SWR_SEC}`;
const DEFAULT_CACHE_BASE = "https://livecfg.internal";

const aliasL0Cache = new TieredCache<string, string | null>({
  ttlMs: ALIAS_L0_TTL_MS,
  maxEntries: ALIAS_L0_MAX_ENTRIES,
});
const aliasRevalAt = new Map<string, number>();

/** Clears isolate-local campaign alias caches (for test isolation). */
export function resetCampaignAliasCache(): void {
  aliasL0Cache.invalidateAll();
  aliasRevalAt.clear();
}

function isCachedAliasEntry(value: unknown): value is CachedAliasEntry {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).id === "string" &&
    (value as Record<string, unknown>).id !== ""
  );
}

function isAliasL1Snapshot(value: unknown): value is AliasL1Snapshot {
  if (!isCachedAliasEntry(value)) return false;
  const v = (value as unknown as Record<string, unknown>).version;
  return typeof v === "string" && v !== "";
}

function aliasLatestL1Url(cleanHost: string, allowAny: boolean, lowerAlias: string, cacheBase?: string): string {
  const base = (cacheBase ?? DEFAULT_CACHE_BASE).replace(/\/$/, "");
  return `${base}/__livecfg/v1/alias-latest/${encodeURIComponent(cleanHost || "_")}/${allowAny ? "1" : "0"}/${encodeURIComponent(lowerAlias)}`;
}

function aliasR2ObjectKey(stableKey: string, token: string): string {
  return `__livecfg/v1/alias/${encodeURIComponent(stableKey)}-${token}.json`;
}

function scheduleTask(task: Promise<unknown>, defer?: DeferTask): void {
  const safe = task.catch(() => {});
  if (defer) defer(safe);
  else void safe;
}

function canUseTieredR2(env: Env, continent?: string, colo?: string): boolean {
  return Boolean(env.CLICK_TOKEN_SECRET?.trim() && resolveLiveConfigTieredOrigin(env, continent, colo));
}

function scheduleAliasRevalidation(
  env: Env,
  stableKey: string,
  l1Url: string,
  expectedVersion: string,
  defer: DeferTask,
  useTieredR2: boolean,
  continent?: string,
  colo?: string,
): void {
  const now = Date.now();
  if (!l1RevalidationDue(aliasRevalAt, stableKey, now, configSelectorMemoMs(env))) return;
  aliasRevalAt.set(stableKey, now);
  scheduleTask(
    Promise.resolve().then(async () => {
      const liveVersion = useTieredR2
        ? ((await fetchTieredLiveConfigManifest(env, continent, colo))?.version ?? null)
        : await readLiveConfigVersion(env);
      if (liveVersion && liveVersion !== expectedVersion) {
        aliasL0Cache.invalidateAll();
        await deleteCacheEntry(l1Url);
      }
    }),
    defer,
  );
}

/**
 * Resolves an active, non-archived Campaign ID by `alias` in a single prioritized SQL query.
 * Returns `null` for invalid aliases, `ct3.` tokens, or missing/inactive campaigns.
 */
export async function resolveCampaignIdByAlias(
  db: D1Database | undefined,
  rawAlias: string,
  host: string,
  options: { allowAnyDomainFallback?: boolean } = {},
): Promise<string | null> {
  if (!db) return null;
  const cleanAlias = normalizeEntityAlias(rawAlias);
  if (!cleanAlias || cleanAlias.startsWith("ct3.")) return null;
  const lowerAlias = cleanAlias.toLowerCase();
  const cleanHost = host.toLowerCase().trim();
  const allowAny = options.allowAnyDomainFallback ? 1 : 0;
  const session = typeof db.withSession === "function" ? hotPathSession(db, "replica") : db;

  const hit = await queryOne<CampaignAliasRow>(
    session,
    `SELECT c.id
       FROM campaigns c
       LEFT JOIN domains d
         ON CAST(d.id AS TEXT) = CAST(c.domain_id AS TEXT)
        AND d.archived_at IS NULL
      WHERE LOWER(TRIM(c.alias)) = ?
        AND c.state = 'active'
        AND c.archived_at IS NULL
        AND (
          (? <> '' AND LOWER(TRIM(COALESCE(d.hostname, ''))) = ?)
          OR c.domain_id IS NULL
          OR c.domain_id = ''
          OR ? = 1
        )
      ORDER BY CASE
        WHEN ? <> '' AND LOWER(TRIM(COALESCE(d.hostname, ''))) = ? THEN 0
        WHEN c.domain_id IS NULL OR c.domain_id = '' THEN 1
        ELSE 2
      END
      LIMIT 1`,
    [lowerAlias, cleanHost, cleanHost, allowAny, cleanHost, cleanHost],
  );
  return hit?.id != null ? String(hit.id) : null;
}

async function resolveAliasViaTieredR2(
  env: Env,
  cleanAlias: string,
  cleanHost: string,
  allowAny: boolean,
  stableKey: string,
  l1Url: string,
  options: { defer?: DeferTask; continent?: string; colo?: string },
): Promise<string | null> {
  const resolved = await aliasL0Cache.get(`r2:${stableKey}`, async () => {
    const snap = await readCacheJson(l1Url, isAliasL1Snapshot);
    if (snap) {
      if (options.defer) {
        scheduleAliasRevalidation(
          env,
          stableKey,
          l1Url,
          snap.version,
          options.defer,
          true,
          options.continent,
          options.colo,
        );
      }
      return snap.id;
    }
    const token = await liveConfigServeToken(env.CLICK_TOKEN_SECRET!.trim(), `alias:${stableKey}`);
    const objKey = aliasR2ObjectKey(stableKey, token);
    const tiered = await fetchTieredSharedBlockJson(
      env,
      objKey,
      isAliasL1Snapshot,
      options.continent,
      options.colo,
      ALIAS_LONG_TTL_SEC,
    );
    if (tiered) {
      scheduleTask(writeCacheJson(l1Url, tiered, ALIAS_LONG_TTL_SEC), options.defer);
      return tiered.id;
    }
    const [fresh, manifest] = await Promise.all([
      resolveCampaignIdByAlias(env.DB, cleanAlias, cleanHost, { allowAnyDomainFallback: allowAny }),
      fetchTieredLiveConfigManifest(env, options.continent, options.colo),
    ]);
    if (fresh) {
      const nextSnap: AliasL1Snapshot = { id: fresh, version: manifest?.version ?? "v1" };
      scheduleTask(writeCacheJson(l1Url, nextSnap, ALIAS_LONG_TTL_SEC), options.defer);
      scheduleTask(publishLiveConfigTieredJson(env, objKey, nextSnap, ALIAS_R2_CACHE_CONTROL), options.defer);
    }
    return fresh;
  });
  if (resolved === null) aliasL0Cache.invalidate(`r2:${stableKey}`);
  return resolved;
}

/**
 * Multi-tier cached campaign alias resolver.
 * Production (3-region R2 Smart Tiered Cache): `L0 10m -> L1 Cache API 7d -> R2 Tiered Cache (7d/30d SWR) -> D1` (0 KV).
 * Fallback (no R2 origin configured): `L0 -> L1 -> KV -> D1`.
 */
export async function resolveCampaignIdByAliasCached(
  env: Env,
  rawAlias: string,
  host: string,
  options: {
    allowAnyDomainFallback?: boolean;
    cacheBase?: string;
    defer?: DeferTask;
    continent?: string;
    colo?: string;
  } = {},
): Promise<string | null> {
  if (!env.DB) return null;
  const cleanAlias = normalizeEntityAlias(rawAlias);
  if (!cleanAlias || cleanAlias.startsWith("ct3.")) return null;
  const lowerAlias = cleanAlias.toLowerCase();
  const cleanHost = host.toLowerCase().trim();
  const allowAny = Boolean(options.allowAnyDomainFallback);
  const stableKey = `${cleanHost || "_"}:${allowAny ? "1" : "0"}:${lowerAlias}`;
  const l1Url = aliasLatestL1Url(cleanHost, allowAny, lowerAlias, options.cacheBase);

  if (canUseTieredR2(env, options.continent, options.colo)) {
    return resolveAliasViaTieredR2(env, cleanAlias, cleanHost, allowAny, stableKey, l1Url, options);
  }

  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    return resolveCampaignIdByAlias(env.DB, cleanAlias, cleanHost, { allowAnyDomainFallback: allowAny });
  }
  if (options.defer) {
    const fast = await aliasL0Cache.get(`latest:${stableKey}`, async () => {
      const snap = await readCacheJson(l1Url, isAliasL1Snapshot);
      if (!snap) return null;
      scheduleAliasRevalidation(env, stableKey, l1Url, snap.version, options.defer!, false);
      return snap.id;
    });
    if (fast !== null) return fast;
    aliasL0Cache.invalidate(`latest:${stableKey}`);
  }
  const version = await readLiveConfigVersion(env, options.defer);
  if (!version) {
    return resolveCampaignIdByAlias(env.DB, cleanAlias, cleanHost, { allowAnyDomainFallback: allowAny });
  }
  const cacheKey = `alias:v1:${version}:${stableKey}`;
  const resolved = await aliasL0Cache.get(cacheKey, async () => {
    const snap = await readCacheJson(l1Url, isAliasL1Snapshot);
    if (snap && snap.version === version) return snap.id;
    try {
      const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isCachedAliasEntry(parsed)) {
          scheduleTask(
            writeCacheJson(l1Url, { id: parsed.id, version } satisfies AliasL1Snapshot, ALIAS_LONG_TTL_SEC),
            options.defer,
          );
          return parsed.id;
        }
      }
    } catch {
      // KV read failure falls back to D1.
    }
    const fresh = await resolveCampaignIdByAlias(env.DB, cleanAlias, cleanHost, {
      allowAnyDomainFallback: allowAny,
    });
    if (fresh) {
      const entry: CachedAliasEntry = { id: fresh };
      scheduleTask(
        writeCacheJson(l1Url, { id: fresh, version } satisfies AliasL1Snapshot, ALIAS_LONG_TTL_SEC),
        options.defer,
      );
      scheduleTask(kv.put(cacheKey, JSON.stringify(entry), { expirationTtl: ALIAS_LONG_TTL_SEC }), options.defer);
    }
    return fresh;
  });
  if (resolved === null) aliasL0Cache.invalidate(cacheKey);
  return resolved;
}
