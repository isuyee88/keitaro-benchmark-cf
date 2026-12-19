/**
 * @module web/src/lib/dashboard-cache
 * Session-scoped SWR snapshot cache for Dashboard bootstrap responses.
 * Isolated by `sessionIdentity()` so account switches never leak cached data.
 */
import type { DashboardBootstrapResult } from "./dashboard-bootstrap";

const DASHBOARD_SWR_PREFIX = "tc.dash.bootstrap.v1:";
const DASHBOARD_SWR_TTL_MS = 5 * 60_000;
const DASHBOARD_SWR_MAX_ENTRIES = 6;

interface StoredDashboardEntry {
  savedAt: number;
  data: Extract<DashboardBootstrapResult, { supported: true }>;
}

function cacheStorageKey(identity: string, scopeHash: string): string {
  return `${DASHBOARD_SWR_PREFIX}${identity}:${scopeHash}`;
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Reads a cached Dashboard bootstrap snapshot for the given session identity and scope key.
 */
export function readDashboardSessionCache(
  identity: string,
  scopeHash: string,
  now = Date.now(),
): Extract<DashboardBootstrapResult, { supported: true }> | undefined {
  if (!identity) return undefined;
  const storage = safeSessionStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(cacheStorageKey(identity, scopeHash));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as StoredDashboardEntry | null;
    if (!parsed || typeof parsed.savedAt !== "number" || !parsed.data?.supported) return undefined;
    if (now - parsed.savedAt > DASHBOARD_SWR_TTL_MS) {
      storage.removeItem(cacheStorageKey(identity, scopeHash));
      return undefined;
    }
    return parsed.data;
  } catch {
    return undefined;
  }
}

/**
 * Persists a successful Dashboard bootstrap payload into sessionStorage for instant reload/route-back SWR.
 */
export function writeDashboardSessionCache(
  identity: string,
  scopeHash: string,
  data: DashboardBootstrapResult,
  now = Date.now(),
): void {
  if (!identity || !data.supported) return;
  const storage = safeSessionStorage();
  if (!storage) return;
  try {
    const targetKey = cacheStorageKey(identity, scopeHash);
    const payload: StoredDashboardEntry = { savedAt: now, data };
    storage.setItem(targetKey, JSON.stringify(payload));
    pruneOldEntries(storage, identity);
  } catch {
    /* sessionStorage quota or private mode: fail silently */
  }
}

/**
 * Clears cached Dashboard snapshots for the specified identity (or all identities when omitted).
 */
export function clearDashboardSessionCache(identity?: string): void {
  const storage = safeSessionStorage();
  if (!storage) return;
  const prefix = identity ? `${DASHBOARD_SWR_PREFIX}${identity}:` : DASHBOARD_SWR_PREFIX;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    /* ignore storage errors */
  }
}

function pruneOldEntries(storage: Storage, identity: string): void {
  const prefix = `${DASHBOARD_SWR_PREFIX}${identity}:`;
  const entries: Array<{ key: string; savedAt: number }> = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    try {
      const parsed = JSON.parse(storage.getItem(key) ?? "") as { savedAt?: number } | null;
      entries.push({ key, savedAt: typeof parsed?.savedAt === "number" ? parsed.savedAt : 0 });
    } catch {
      entries.push({ key, savedAt: 0 });
    }
  }
  if (entries.length <= DASHBOARD_SWR_MAX_ENTRIES) return;
  entries.sort((a, b) => a.savedAt - b.savedAt);
  for (const stale of entries.slice(0, entries.length - DASHBOARD_SWR_MAX_ENTRIES)) {
    storage.removeItem(stale.key);
  }
}
