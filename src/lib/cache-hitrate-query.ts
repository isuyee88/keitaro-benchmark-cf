// cache-hitrate-query.ts —— #933 生产级持久化命中率聚合（跨 isolate/colo，读 CACHE_AE）。
// 列布局（对齐 AE SQL）：CACHE_AE datapoint 的 indexes=[__cache, layer]、doubles=[at]、blobs=[outcome, cohort]
//   → SQL index1="__cache"（命名空间隔离）、blob1=outcome（hit/miss/bypass）、timestamp=摄取时刻。
// 只读聚合，失败即降级返回 null，绝不阻断管理端读取。
import type { Env } from "../types";

export interface PersistedHitRate {
  hits: number;
  misses: number;
  hitRate: number | null;
  /** miss 来源拆解（cohort）：总 miss 中来自 d1/cache/kv 各多少，其余归 other（如 bypass）。 */
  missBySource: { d1: number; cache: number; kv: number; other: number };
  /** 查询窗口（毫秒）。 */
  windowMs: number;
  dataset: string;
}

const AE_QUERY_TIMEOUT_MS = 2500;

const CACHE_DATASET_FOR = (env: Env): string =>
  env.ENVIRONMENT === "preview" ? "keitaro_cache_events_preview" : "keitaro_cache_events";

/**
 * 按窗口查询持久化命中率（hit / (hit+miss)）。冷启动豁免：无 hit+miss 时 hitRate=null。
 * @returns null = AE 绑定缺失/查询失败/超时（调用方降级，不当作 0）。
 */
export async function queryCacheHitRatePersisted(
  env: Env,
  windowMs = 24 * 3600_000,
  now = Date.now(),
): Promise<PersistedHitRate | null> {
  if (typeof env.ANALYTICS_SQL?.query !== "function") return null;
  const dataset = CACHE_DATASET_FOR(env);
  const until = new Date(now).toISOString();
  const since = new Date(now - windowMs).toISOString();
  const query = `SELECT
        COUNT() AS total,
        SUM(CASE WHEN blob1 = 'hit' THEN 1 ELSE 0 END) AS hits,
        SUM(CASE WHEN blob1 = 'miss' THEN 1 ELSE 0 END) AS misses,
        SUM(CASE WHEN blob1 = 'miss' AND blob2 = 'd1' THEN 1 ELSE 0 END) AS missD1,
        SUM(CASE WHEN blob1 = 'miss' AND blob2 = 'cache' THEN 1 ELSE 0 END) AS missCache,
        SUM(CASE WHEN blob1 = 'miss' AND blob2 = 'kv' THEN 1 ELSE 0 END) AS missKv
      FROM events.analyticsEngine."${dataset}"
      WHERE index1 = '__cache' AND blob1 IN ('hit','miss')
        AND timestamp >= $since AND timestamp < $until
      LIMIT 1`;
  const params = { since, until };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw: unknown = await Promise.race([
      env.ANALYTICS_SQL.query({ query, params }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("cache-hitrate-query timeout")), AE_QUERY_TIMEOUT_MS);
      }),
    ]);
    const rows = Array.isArray(raw) ? raw : ((raw as { data?: unknown[] } | undefined)?.data ?? []);
    const row = (Array.isArray(rows) ? rows[0] : undefined) as Record<string, unknown> | undefined;
    const num = (k: string): number => Number(row?.[k] ?? 0);
    const hits = num("hits");
    const misses = num("misses");
    const missD1 = num("missD1");
    const missCache = num("missCache");
    const missKv = num("missKv");
    return {
      hits,
      misses,
      hitRate: hits + misses > 0 ? Number((hits / (hits + misses)).toFixed(4)) : null,
      missBySource: {
        d1: missD1,
        cache: missCache,
        kv: missKv,
        other: Math.max(0, misses - missD1 - missCache - missKv),
      },
      windowMs,
      dataset,
    };
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** #1091-AE：__d7zero 命名空间的 d7 判别聚合（跨 isolate/colo，读 CACHE_AE）。
 * datapoint 布局契约（与 click.ts writeClick 写端一致）：
 *   indexes=[\"__d7zero\"]、doubles=[absentFlag,cfgMemo,capMemo,httpStatus]、blobs=[clickId,campaignId]
 *   → AE SQL：index1、double1..double4、blob1..blob2。只读，失败降级返回 null。 */
export interface D7ZeroPersisted {
  total: number;
  absent: number; // absentFlag=1（bridgeTimeMs undefined，未设置）
  valueZero: number; // absentFlag=0（bridgeTimeMs 为 0）
  cfgMemo: number;
  capMemo: number;
  windowMs: number;
  dataset: string;
}

export async function queryD7ZeroPersisted(
  env: Env,
  windowMs = 24 * 3600_000,
  now = Date.now(),
): Promise<D7ZeroPersisted | null> {
  if (typeof env.ANALYTICS_SQL?.query !== "function") return null;
  const dataset = CACHE_DATASET_FOR(env);
  const until = new Date(now).toISOString();
  const since = new Date(now - windowMs).toISOString();
  const sql = `SELECT
        COUNT() AS total,
        SUM(CASE WHEN double1 = 1 THEN 1 ELSE 0 END) AS absent,
        SUM(CASE WHEN double2 = 1 THEN 1 ELSE 0 END) AS cfgMemo,
        SUM(CASE WHEN double3 = 1 THEN 1 ELSE 0 END) AS capMemo
      FROM events.analyticsEngine."${dataset}"
      WHERE index1 = '__d7zero'
        AND timestamp >= $since AND timestamp < $until
      LIMIT 1`;
  try {
    const raw: unknown = await Promise.race([
      env.ANALYTICS_SQL.query({ query: sql, params: { since, until } }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("d7zero query timeout")), AE_QUERY_TIMEOUT_MS);
      }),
    ]);
    const rows = Array.isArray(raw) ? raw : ((raw as { data?: unknown[] } | undefined)?.data ?? []);
    const row = (Array.isArray(rows) ? rows[0] : undefined) as Record<string, unknown> | undefined;
    const num = (k: string): number => Number(row?.[k] ?? 0);
    const total = num("total");
    const absent = num("absent");
    return {
      total,
      absent,
      valueZero: total - absent,
      cfgMemo: num("cfgMemo"),
      capMemo: num("capMemo"),
      windowMs,
      dataset,
    };
  } catch {
    return null;
  }
}
