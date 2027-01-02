/**
 * src/infra/cache/bundle-cache.ts —— #1947 Phase 1 单行编译快照读取与写入器（L0 Memo + L1 Cache API SWR + L2 D1 读副本）。
 *
 * 架构红线对齐：
 *   1. D1 读严格走 `src/infra/db` 门面 + `dbSession(db, "first-unconstrained")` 命中 D1 全球读副本；
 *   2. 新鲜度 TTL 复用单一配置 `CLICK_CONFIG_CACHE_TTL`（via `liveConfigCacheTtlSeconds`），
 *      边缘保活 max-age 复用 `CLICK_CONFIG_L1_TTL_SEC`（via `configL1SnapshotTtlSeconds`），禁平行硬编码；
 *   3. 灰度开关 `BUNDLE_READ_SOURCE=kv|d1_replica`（默认 `kv`，可一键无损回退）。
 */
import { dbSession, executeSql, queryOneWithMeta, type DbLike, type HotPathReadMode } from "../db";
import type { Env } from "../../types";
import { recordCacheOutcome } from "../../lib/cache-telemetry";
import { configL1SnapshotTtlSeconds } from "../../lib/env-tuning";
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

interface BundleCacheEnvelope {
  at: number;
  version: number;
  config: NonNullable<LiveConfig>;
}

const DEFAULT_CACHE_ORIGIN = "https://internal.cache";
const BUNDLE_MEMO_MAX_ENTRIES = 200;

const bundleMemo = new Map<string, BundleCacheEnvelope>();
const bundleSwrInFlight = new Map<string, Promise<void>>();

/** 测试/运维：清空 isolate 进程内单行快照 memo 与 SWR 单飞表。 */
export function resetBundleCacheMemo(): void {
  bundleMemo.clear();
  bundleSwrInFlight.clear();
}

function memoSet(campaignId: string, entry: BundleCacheEnvelope): void {
  bundleMemo.delete(campaignId);
  bundleMemo.set(campaignId, entry);
  if (bundleMemo.size > BUNDLE_MEMO_MAX_ENTRIES) {
    const oldest = bundleMemo.keys().next().value;
    if (oldest !== undefined) bundleMemo.delete(oldest);
  }
}

function isEnvelopeFresh(entry: BundleCacheEnvelope, nowMs: number, ttlMs: number): boolean {
  const age = nowMs - entry.at;
  return age >= 0 && age <= ttlMs;
}

function bundleCacheApiMaxAgeSeconds(env: Env): number {
  return Math.max(liveConfigCacheTtlSeconds(env), configL1SnapshotTtlSeconds(env));
}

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

function scheduleBundleSwrRefresh(campaignId: string, refreshTask: () => Promise<unknown>, defer?: DeferTask): void {
  if (!defer || bundleSwrInFlight.has(campaignId)) return;
  const task = Promise.resolve()
    .then(refreshTask)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      bundleSwrInFlight.delete(campaignId);
    });
  bundleSwrInFlight.set(campaignId, task);
  defer(task);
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

/** 删除本机房 Cache API 与 isolate memo 中的单 Campaign 快照（管理端更新后主动清理）。 */
export async function deleteCampaignBundleCache(
  campaignId: string,
  cacheBase?: string,
  cache: Cache | null = defaultCacheStorage(),
): Promise<boolean> {
  if (!campaignId) return false;
  bundleMemo.delete(campaignId);
  if (!cache || typeof cache.delete !== "function") return false;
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

function parseBundleCacheEnvelope(raw: string): BundleCacheEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.at === "number" && Number.isFinite(obj.at) && obj.config && typeof obj.config === "object") {
      return {
        at: obj.at,
        version: typeof obj.version === "number" && Number.isFinite(obj.version) ? obj.version : 0,
        config: obj.config as NonNullable<LiveConfig>,
      };
    }
    // 兼容旧版未包时间戳的 Cache API 条目：按 at=0 视为 stale，立即 SWR 放行并在后台升级格式。
    return { at: 0, version: 0, config: parsed as NonNullable<LiveConfig> };
  } catch {
    return null;
  }
}

function writeCacheApiEnvelope(
  cache: Cache | null,
  cacheUrl: string,
  envelope: BundleCacheEnvelope,
  maxAgeSeconds: number,
  defer?: DeferTask,
): void {
  if (!cache || typeof cache.put !== "function") return;
  const response = new Response(JSON.stringify(envelope), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${maxAgeSeconds}`,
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
  nowMs?: number;
}

function readBundleFromMemo(args: {
  campaignId: string;
  nowMs: number;
  ttlMs: number;
  defer?: DeferTask;
  refreshFromOrigin: () => Promise<unknown>;
  observe?: ObserveConfigCache;
  onSource?: (source: LiveConfigCacheSource) => void;
}): LiveConfig {
  const { campaignId, nowMs, ttlMs, defer, refreshFromOrigin, observe, onSource } = args;
  const hit = bundleMemo.get(campaignId);
  if (!hit) return null;
  if (isEnvelopeFresh(hit, nowMs, ttlMs)) {
    observe?.("memo", "hit", "memo-hit", 0);
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", "memo");
    return hit.config;
  }
  if (defer) {
    observe?.("memo", "stale", "memo-swr", 0);
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", "memo_swr");
    scheduleBundleSwrRefresh(campaignId, refreshFromOrigin, defer);
    return hit.config;
  }
  return null;
}

async function readBundleFromCacheApi(args: {
  campaignId: string;
  cache: Cache | null;
  cacheUrl: string;
  nowMs: number;
  ttlMs: number;
  defer?: DeferTask;
  refreshFromOrigin: () => Promise<unknown>;
  observe?: ObserveConfigCache;
  onSource?: (source: LiveConfigCacheSource) => void;
}): Promise<LiveConfig> {
  const { campaignId, cache, cacheUrl, nowMs, ttlMs, defer, refreshFromOrigin, observe, onSource } = args;
  if (!cache || typeof cache.match !== "function") return null;
  const started = observe ? performance.now() : 0;
  try {
    const hit = await cache.match(cacheUrl);
    const entry = hit ? parseBundleCacheEnvelope(await hit.text()) : null;
    if (entry) {
      memoSet(campaignId, entry);
      if (isEnvelopeFresh(entry, nowMs, ttlMs)) {
        observe?.("cache_api", "hit", "cache-hit", performance.now() - started);
        onSource?.("cache");
        recordCacheOutcome("live-config", "hit", "cache");
        return entry.config;
      }
      if (defer) {
        observe?.("cache_api", "stale", "cache-swr", performance.now() - started);
        onSource?.("cache");
        recordCacheOutcome("live-config", "hit", "cache_swr");
        scheduleBundleSwrRefresh(campaignId, refreshFromOrigin, defer);
        return entry.config;
      }
      observe?.("cache_api", "stale", undefined, performance.now() - started);
      return null;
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
  cacheMaxAgeSec: number;
  nowMs: number;
  defer?: DeferTask;
  observe?: ObserveConfigCache;
  onSource?: (source: LiveConfigCacheSource) => void;
}): Promise<LiveConfig> {
  const { env, campaignId, cache, cacheUrl, cacheMaxAgeSec, nowMs, defer, observe, onSource } = args;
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
    if (parsed) {
      const envelope: BundleCacheEnvelope = { at: nowMs, version: row?.version ?? 1, config: parsed };
      memoSet(campaignId, envelope);
      writeCacheApiEnvelope(cache, cacheUrl, envelope, cacheMaxAgeSec, defer);
      const detail = servedByRegion ? `d1-replica:${servedByRegion}` : "d1-replica";
      observe?.("d1", "hit", detail, performance.now() - started);
      onSource?.("d1");
      recordCacheOutcome("live-config", "hit", "d1_replica");
      return parsed;
    }
    observe?.("d1", "miss", undefined, performance.now() - started);
  } catch {
    observe?.("d1", "error", undefined, performance.now() - started);
  }
  return null;
}

/**
 * #1947 Phase 1 三级读取器（L0 Memo → L1 Cache API 长驻+SWR → L2 D1 全球读副本）：
 *   L0: isolate 进程内有界 memo（0ms，0 I/O）
 *   L1: Workers 内置 `caches.default`（本机房 < 3ms，超新鲜度窗口时 SWR 立即放行并后台单飞刷新）
 *   L2: D1 全球读副本 `withSession("first-unconstrained")` 单行查询 `campaign_bundles`
 *   兜底: 若快照表尚未预热，回源 `loader()` 并异步懒回填 `campaign_bundles` + L0/L1。
 */
export async function readCampaignBundleCached(args: ReadCampaignBundleArgs): Promise<LiveConfig> {
  const { env, campaignId, readMode = "replica", cacheBase, loader, defer, observe, onSource } = args;
  if (!campaignId) return null;
  const cache = args.cache !== undefined ? args.cache : defaultCacheStorage();
  const cacheUrl = campaignBundleCacheUrl(campaignId, cacheBase);
  const nowMs = args.nowMs ?? Date.now();
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const cacheMaxAgeSec = bundleCacheApiMaxAgeSeconds(env);
  const refreshFromOrigin = () =>
    readBundleFromReplica({
      env,
      campaignId,
      cache,
      cacheUrl,
      cacheMaxAgeSec,
      nowMs: Date.now(),
      defer,
    });

  const l0Hit = readBundleFromMemo({ campaignId, nowMs, ttlMs, defer, refreshFromOrigin, observe, onSource });
  if (l0Hit) return l0Hit;

  const l1Hit = await readBundleFromCacheApi({
    campaignId,
    cache,
    cacheUrl,
    nowMs,
    ttlMs,
    defer,
    refreshFromOrigin,
    observe,
    onSource,
  });
  if (l1Hit) return l1Hit;

  const l2Hit = await readBundleFromReplica({
    env,
    campaignId,
    cache,
    cacheUrl,
    cacheMaxAgeSec,
    nowMs,
    defer,
    observe,
    onSource,
  });
  if (l2Hit) return l2Hit;

  const fresh = await loader(env.DB, campaignId, readMode);
  onSource?.("d1");
  recordCacheOutcome("live-config", "miss", "d1");
  if (fresh) {
    const envelope: BundleCacheEnvelope = { at: nowMs, version: 1, config: fresh };
    memoSet(campaignId, envelope);
    writeCacheApiEnvelope(cache, cacheUrl, envelope, cacheMaxAgeSec, defer);
    scheduleWork(upsertCampaignBundle(env.DB, campaignId, fresh), defer);
  }
  return fresh;
}
