/**
 * src/infra/cache/bundle-cache.ts —— #1947 Phase 1 单行编译快照读取与写入器。
 *
 * 架构红线对齐：
 *   1. D1 读严格走 `src/infra/db` 门面 + `dbSession(db, "first-unconstrained")` 命中 D1 全球读副本；
 *   2. 边缘缓存 TTL 严格复用单一配置 `CLICK_CONFIG_CACHE_TTL`（via `liveConfigCacheTtlSeconds`，禁平行硬编码）；
 *   3. 灰度开关 `BUNDLE_READ_SOURCE=kv|d1_replica`（默认 `kv`，可一键无损回退）。
 */
import { dbSession, executeSql, queryOneWithMeta, type DbLike, type HotPathReadMode } from "../db";
import type { Env } from "../../types";
import { recordCacheOutcome } from "../../lib/cache-telemetry";
import { liveConfigCacheTtlSeconds } from "../../lib/live-config-cache/ttl-and-codecs";
import type {
  DeferTask,
  LiveConfig,
  LiveConfigCacheSource,
  LiveConfigLoader,
  ObserveConfigCache,
} from "../../lib/live-config-cache/types";

export type BundleReadSource = "kv" | "d1_replica";

interface CampaignBundleRow {
  version: number;
  bundle_json: string;
}

const DEFAULT_CACHE_ORIGIN = "https://internal.cache";

/** 解析灰度开关 `BUNDLE_READ_SOURCE`（默认 `kv`，仅显式 `d1_replica` 开启新路径）。 */
export function bundleReadSource(env: Pick<Env, "BUNDLE_READ_SOURCE"> | undefined | null): BundleReadSource {
  const raw = env?.BUNDLE_READ_SOURCE?.trim().toLowerCase();
  return raw === "d1_replica" ? "d1_replica" : "kv";
}

/** 构造单行编译快照在 Workers Cache API 中的规范 URL 键。 */
export function campaignBundleCacheUrl(campaignId: string, cacheBase?: string): string {
  const origin = (cacheBase || DEFAULT_CACHE_ORIGIN).replace(/\/$/, "");
  return `${origin}/__internal/bundle/v1/${encodeURIComponent(campaignId)}`;
}

function defaultCacheStorage(): Cache | null {
  try {
    const storage = (globalThis as { caches?: { default?: Cache } }).caches;
    return storage?.default ?? null;
  } catch {
    return null;
  }
}

function scheduleWork(task: Promise<unknown>, defer?: DeferTask): void {
  const safe = task.catch(() => undefined);
  if (defer) defer(safe);
  else void safe;
}

/** 将编译后的单 Campaign `LiveConfig` 写入或递增更新至 D1 `campaign_bundles` 表。 */
export async function upsertCampaignBundle(
  db: DbLike | undefined | null,
  campaignId: string,
  config: NonNullable<LiveConfig>,
  nowIso: string = new Date().toISOString(),
): Promise<boolean> {
  if (!db || !campaignId) return false;
  const payload = JSON.stringify(config);
  const res = await executeSql(
    dbSession(db, "first-primary"),
    `INSERT INTO campaign_bundles (campaign_id, version, bundle_json, updated_at)
     VALUES (?, 1, ?, ?)
     ON CONFLICT(campaign_id) DO UPDATE SET
       version = version + 1,
       bundle_json = excluded.bundle_json,
       updated_at = excluded.updated_at`,
    [campaignId, payload, nowIso],
  );
  return res.success;
}

/** 删除本机房 Cache API 中的单 Campaign 快照（管理端更新后主动清理）。 */
export async function deleteCampaignBundleCache(
  campaignId: string,
  cacheBase?: string,
  cache: Cache | null = defaultCacheStorage(),
): Promise<boolean> {
  if (!campaignId || !cache || typeof cache.delete !== "function") return false;
  try {
    return await cache.delete(campaignBundleCacheUrl(campaignId, cacheBase));
  } catch {
    return false;
  }
}

function parseLiveConfigJson(raw: string): LiveConfig {
  try {
    const parsed = JSON.parse(raw) as LiveConfig;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeCacheApiEntry(
  cache: Cache | null,
  cacheUrl: string,
  rawJson: string,
  ttlSeconds: number,
  defer?: DeferTask,
): void {
  if (!cache || typeof cache.put !== "function") return;
  const response = new Response(rawJson, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${ttlSeconds}`,
    },
  });
  scheduleWork(
    Promise.resolve().then(() => cache.put(cacheUrl, response)),
    defer,
  );
}

export interface ReadCampaignBundleArgs {
  env: Env;
  campaignId: string;
  readMode?: HotPathReadMode;
  cacheBase?: string;
  loader: LiveConfigLoader;
  defer?: DeferTask;
  observe?: ObserveConfigCache;
  onSource?: (source: LiveConfigCacheSource) => void;
  cache?: Cache | null;
}

async function readBundleFromCacheApi(
  cache: Cache | null,
  cacheUrl: string,
  observe?: ObserveConfigCache,
  onSource?: (source: LiveConfigCacheSource) => void,
): Promise<LiveConfig> {
  if (!cache || typeof cache.match !== "function") return null;
  const started = observe ? performance.now() : 0;
  try {
    const hit = await cache.match(cacheUrl);
    if (hit) {
      const parsed = parseLiveConfigJson(await hit.text());
      if (parsed) {
        observe?.("cache_api", "hit", "cache-hit", performance.now() - started);
        onSource?.("cache");
        recordCacheOutcome("live-config", "hit", "cache");
        return parsed;
      }
    }
  } catch {
    // Cache API 异常降级到 D1 读副本，不中断主链路。
  }
  observe?.("cache_api", "miss", undefined, performance.now() - started);
  return null;
}

async function readBundleFromReplica(args: {
  env: Env;
  campaignId: string;
  cache: Cache | null;
  cacheUrl: string;
  ttlSeconds: number;
  defer?: DeferTask;
  observe?: ObserveConfigCache;
  onSource?: (source: LiveConfigCacheSource) => void;
}): Promise<LiveConfig> {
  const { env, campaignId, cache, cacheUrl, ttlSeconds, defer, observe, onSource } = args;
  if (!env.DB) return null;
  const started = observe ? performance.now() : 0;
  try {
    const replica = dbSession(env.DB, "first-unconstrained");
    const { row, servedByRegion } = await queryOneWithMeta<CampaignBundleRow>(
      replica,
      "SELECT version, bundle_json FROM campaign_bundles WHERE campaign_id = ? LIMIT 1",
      [campaignId],
    );
    const parsed = row?.bundle_json ? parseLiveConfigJson(row.bundle_json) : null;
    if (parsed && row?.bundle_json) {
      const detail = servedByRegion ? `d1-replica:${servedByRegion}` : "d1-replica";
      observe?.("d1", "hit", detail, performance.now() - started);
      onSource?.("d1");
      recordCacheOutcome("live-config", "hit", "d1_replica");
      writeCacheApiEntry(cache, cacheUrl, row.bundle_json, ttlSeconds, defer);
      return parsed;
    }
    observe?.("d1", "miss", undefined, performance.now() - started);
  } catch {
    observe?.("d1", "error", undefined, performance.now() - started);
  }
  return null;
}

/**
 * #1947 Phase 1 两级读取器：
 *   L1: Workers 内置 `caches.default`（本机房 < 2ms，0 D1 读行）
 *   L2: D1 全球读副本 `withSession("first-unconstrained")` 单行查询 `campaign_bundles`
 *   兜底: 若快照表尚未预热，回源 `loader()` 并异步懒回填 `campaign_bundles` + Cache API。
 */
export async function readCampaignBundleCached(args: ReadCampaignBundleArgs): Promise<LiveConfig> {
  const { env, campaignId, readMode = "replica", cacheBase, loader, defer, observe, onSource } = args;
  if (!campaignId) return null;
  const cache = args.cache !== undefined ? args.cache : defaultCacheStorage();
  const cacheUrl = campaignBundleCacheUrl(campaignId, cacheBase);
  const ttlSeconds = liveConfigCacheTtlSeconds(env);

  const l1Hit = await readBundleFromCacheApi(cache, cacheUrl, observe, onSource);
  if (l1Hit) return l1Hit;

  const l2Hit = await readBundleFromReplica({ env, campaignId, cache, cacheUrl, ttlSeconds, defer, observe, onSource });
  if (l2Hit) return l2Hit;

  const fresh = await loader(env.DB, campaignId, readMode);
  onSource?.("d1");
  recordCacheOutcome("live-config", "miss", "d1");
  if (fresh) {
    writeCacheApiEntry(cache, cacheUrl, JSON.stringify(fresh), ttlSeconds, defer);
    scheduleWork(upsertCampaignBundle(env.DB, campaignId, fresh), defer);
  }
  return fresh;
}
