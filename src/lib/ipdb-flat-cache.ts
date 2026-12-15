// ipdb-flat-cache.ts —— 扁平 IP 快照的读取/分层缓存/L0 SWR（方案 C）。
//
// 分层（目标态）：
//   L0 isolate memo（本文件；SWR：过期先返回旧快照，后台刷新）
//   → Workers Caching lower-tier（本 colo，自动）
//   → Workers Caching upper-tier（全局共享，自动；冷 colo 不再直接回 KV 中心）
//   → origin：IpdbSnapshot entrypoint（仅全层 miss 时运行，读 KV `ipdb:flat:v3`）
//   → KV 兜底（ctx.exports 不可用/本地测试/entrypoint 失败时直读）
//
// SWR 由两处共同完成：
//   - Workers Caching：entrypoint 返回 `Cache-Control: public, max-age=1d, stale-while-revalidate=7d`，
//     过期后 Cloudflare 先回旧值并在后台向 entrypoint 重验证（Cf-Cache-Status: UPDATING/STALE）；
//   - L0：memo 超过 l0Ttl 但在 swr 窗口内时立即返回旧快照，后台（executionCtx.waitUntil）刷新。
// 周更（IPDB 更新频率=周，可接受陈旧窗口=周）：重建闸门默认 168h；快照 max-age 24h + SWR 7d；
// 即更新后最多约 1 天自然可见（或重建后主动 purge），origin 故障时最多再陈旧 7 天。
import type { Env } from "../types";
import { readKvText, readKvTextStatus } from "../infra/cache";
import { clickIpdbReadMode, contentKvCacheTtlSeconds } from "./env-tuning";
import {
  IPDB_FLAT_KEY,
  IPDB_FLAT_META_KEY,
  decodeFlatSnapshot,
  type FlatIpSnapshot,
  type FlatSnapshotMeta,
} from "./ip-reputation-flat";

export const IPDB_FLAT_L0_TTL_DEFAULT_SEC = 3_600;
export const IPDB_FLAT_L0_SWR_DEFAULT_SEC = 7 * 86_400;
export const IPDB_FLAT_CACHE_MAX_AGE_DEFAULT_SEC = 86_400;
export const IPDB_FLAT_CACHE_SWR_DEFAULT_SEC = 7 * 86_400;
export const IPDB_REBUILD_INTERVAL_DEFAULT_HOURS = 168;

export type FlatSnapshotSource = "memo" | "memo_swr" | "cache" | "kv" | "miss";

export interface FlatSnapshotExports {
  IpdbSnapshot?: {
    fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  };
}

type FlatEnv = Pick<Env, "IP_DB_CACHE" | "CLICK_CONFIG_KV_CACHE_TTL_SEC"> & {
  CLICK_IPDB_READ_MODE?: string;
  IPDB_REBUILD_INTERVAL_HOURS?: string;
  IPDB_FLAT_L0_TTL_SEC?: string;
  IPDB_FLAT_L0_SWR_SEC?: string;
  IPDB_FLAT_CACHE_MAX_AGE_SEC?: string;
  IPDB_FLAT_CACHE_SWR_SEC?: string;
};

function intFrom(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || raw === undefined || raw === null || raw === "") return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** 当前是否走扁平快照主路：默认 flat；`d1`/`kv` 走分桶路径（回退/对比）。 */
export function ipdbFlatReadEnabled(env: Pick<FlatEnv, "CLICK_IPDB_READ_MODE">): boolean {
  return clickIpdbReadMode(env) === "flat";
}

export function ipdbFlatL0TtlMs(env: Partial<Pick<FlatEnv, "IPDB_FLAT_L0_TTL_SEC">> = {}): number {
  return intFrom(env.IPDB_FLAT_L0_TTL_SEC, IPDB_FLAT_L0_TTL_DEFAULT_SEC, 60, 7 * 86_400) * 1000;
}

export function ipdbFlatL0SwrMs(env: Partial<Pick<FlatEnv, "IPDB_FLAT_L0_SWR_SEC">> = {}): number {
  return intFrom(env.IPDB_FLAT_L0_SWR_SEC, IPDB_FLAT_L0_SWR_DEFAULT_SEC, 0, 30 * 86_400) * 1000;
}

export function ipdbRebuildIntervalHours(env: Partial<Pick<FlatEnv, "IPDB_REBUILD_INTERVAL_HOURS">> = {}): number {
  return intFrom(env.IPDB_REBUILD_INTERVAL_HOURS, IPDB_REBUILD_INTERVAL_DEFAULT_HOURS, 1, 24 * 31);
}

/** 快照响应头（Workers Caching / CDN 用）：Cache-Control + 可选 cdn-cache-control 同值。 */
export function ipdbFlatCacheHeaders(
  env: Partial<Pick<FlatEnv, "IPDB_FLAT_CACHE_MAX_AGE_SEC" | "IPDB_FLAT_CACHE_SWR_SEC">> = {},
): Record<string, string> {
  const maxAge = intFrom(env.IPDB_FLAT_CACHE_MAX_AGE_SEC, IPDB_FLAT_CACHE_MAX_AGE_DEFAULT_SEC, 60, 30 * 86_400);
  const swr = intFrom(env.IPDB_FLAT_CACHE_SWR_SEC, IPDB_FLAT_CACHE_SWR_DEFAULT_SEC, 0, 30 * 86_400);
  const value = `public, max-age=${maxAge}${swr > 0 ? `, stale-while-revalidate=${swr}` : ""}`;
  return { "cache-control": value };
}

/** 直读 KV 当前快照（entrypoint origin / 兜底路径共用）。 */
export async function readFlatSnapshotRaw(
  env: Pick<FlatEnv, "IP_DB_CACHE" | "CLICK_CONFIG_KV_CACHE_TTL_SEC">,
): Promise<string | null> {
  if (!env.IP_DB_CACHE || typeof env.IP_DB_CACHE.get !== "function") return null;
  try {
    const cacheTtl = Math.min(86_400, Math.max(60, contentKvCacheTtlSeconds(env as never)));
    const res = await readKvTextStatus(env.IP_DB_CACHE, IPDB_FLAT_KEY, { cacheTtl });
    return res.status === "hit" ? res.value : null;
  } catch {
    return null;
  }
}

let snapshotMemo: { snapshot: FlatIpSnapshot; at: number } | null = null;
let snapshotInFlight: Promise<FlatSnapshotLoadResult | null> | null = null;
let lastSnapshotSource: FlatSnapshotSource = "miss";
let metaMemo: { meta: FlatSnapshotMeta | null; at: number } | null = null;
const META_MEMO_MS = 60_000;

export function resetFlatSnapshotMemo(): void {
  snapshotMemo = null;
  snapshotInFlight = null;
  lastSnapshotSource = "miss";
  metaMemo = null;
}

async function fetchFlatSnapshot(
  env: FlatEnv,
  exports: FlatSnapshotExports | null | undefined,
): Promise<FlatSnapshotLoadResult | null> {
  // 1) Workers Caching 入口（tiered lower→upper→origin；入口自身读 KV 并带 SWR 头）。
  // 保留 receiver（ctx.exports.IpdbSnapshot）调用，不裸取函数引用，避免原生代理方法丢失 this。
  const entrypoint = exports?.IpdbSnapshot;
  if (entrypoint && typeof entrypoint.fetch === "function") {
    try {
      const response = await entrypoint.fetch(new Request("https://ipdb.internal/__ipdb/flat", { method: "GET" }));
      if (response.ok) {
        const snapshot = decodeFlatSnapshot(await response.text());
        if (snapshot) {
          const cacheStatus = response.headers.get("cf-cache-status") ?? undefined;
          return { snapshot, source: "cache", ...(cacheStatus ? { cacheStatus } : {}) };
        }
      }
    } catch {
      /* Workers Caching/loopback 不可用 → 直读 KV 兜底。 */
    }
  }
  // 2) KV 兜底（本地/单测/入口失败）。
  const raw = await readFlatSnapshotRaw(env);
  const snapshot = decodeFlatSnapshot(raw);
  if (snapshot) return { snapshot, source: "kv" };
  return null;
}

async function refreshFlatSnapshot(
  env: FlatEnv,
  exports: FlatSnapshotExports | null | undefined,
  now: number,
): Promise<FlatSnapshotLoadResult | null> {
  if (snapshotInFlight) return snapshotInFlight;
  const task = fetchFlatSnapshot(env, exports)
    .then((result) => {
      if (result) {
        snapshotMemo = { snapshot: result.snapshot, at: now };
        lastSnapshotSource = result.source;
      }
      return result;
    })
    .catch(() => null)
    .finally(() => {
      snapshotInFlight = null;
    });
  snapshotInFlight = task;
  return task;
}

export interface FlatSnapshotLoadResult {
  snapshot: FlatIpSnapshot;
  source: FlatSnapshotSource;
  /** Workers Caching 的 `Cf-Cache-Status`（HIT/MISS/STALE/UPDATING…；仅 source=cache 时有）。 */
  cacheStatus?: string;
}

/**
 * 读取当前扁平快照（L0 SWR → Workers Caching → KV）。
 * 返回 null 表示不可用（调用方回退 D1/KV 分桶索引；绝不把缺失当 clean）。
 */
export async function loadFlatIpSnapshot(
  env: FlatEnv,
  exports: FlatSnapshotExports | null | undefined,
  defer?: (task: Promise<unknown>) => void,
  now = Date.now(),
): Promise<FlatSnapshotLoadResult | null> {
  if (!env.IP_DB_CACHE) return null;
  const ttlMs = ipdbFlatL0TtlMs(env);
  const swrMs = ipdbFlatL0SwrMs(env);
  if (snapshotMemo) {
    const age = now - snapshotMemo.at;
    if (age <= ttlMs) {
      lastSnapshotSource = "memo";
      return { snapshot: snapshotMemo.snapshot, source: "memo" };
    }
    if (age <= ttlMs + swrMs) {
      const task = refreshFlatSnapshot(env, exports, now);
      if (defer) defer(task.catch(() => null));
      lastSnapshotSource = "memo_swr";
      return { snapshot: snapshotMemo.snapshot, source: "memo_swr" };
    }
  }
  const fresh = await refreshFlatSnapshot(env, exports, now);
  if (fresh) return fresh;
  // stale-if-error：刷新失败但有旧快照时继续用旧的（周级数据，陈旧可接受）。
  if (snapshotMemo) {
    lastSnapshotSource = "memo_swr";
    return { snapshot: snapshotMemo.snapshot, source: "memo_swr" };
  }
  return null;
}

/** 当前 isolate 最近一次快照加载来源（观测/测试用）。 */
export function lastFlatSnapshotSource(): FlatSnapshotSource {
  return lastSnapshotSource;
}

/** 读小 meta（周更闸门/管理端用；不读整份快照）。 */
export async function readFlatSnapshotMeta(
  env: Pick<FlatEnv, "IP_DB_CACHE">,
  now = Date.now(),
): Promise<FlatSnapshotMeta | null> {
  if (metaMemo && now - metaMemo.at <= META_MEMO_MS) return metaMemo.meta;
  if (!env.IP_DB_CACHE || typeof env.IP_DB_CACHE.get !== "function") return null;
  let meta: FlatSnapshotMeta | null = null;
  try {
    const raw = await readKvText(env.IP_DB_CACHE, IPDB_FLAT_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FlatSnapshotMeta>;
      if (parsed && parsed.v === 3 && typeof parsed.generation === "string" && typeof parsed.builtAt === "string") {
        meta = parsed as FlatSnapshotMeta;
      }
    }
  } catch {
    meta = null;
  }
  metaMemo = { meta, at: now };
  return meta;
}

/** 周更重建闸门：meta 缺失或距上次 builtAt 超过 intervalHours 才 due。 */
export async function isFlatReindexDue(
  env: Pick<FlatEnv, "IP_DB_CACHE" | "IPDB_REBUILD_INTERVAL_HOURS">,
  nowMs = Date.now(),
): Promise<boolean> {
  const meta = await readFlatSnapshotMeta(env, nowMs);
  if (!meta) return true;
  const builtAt = Date.parse(meta.builtAt);
  if (!Number.isFinite(builtAt)) return true;
  return nowMs - builtAt >= ipdbRebuildIntervalHours(env) * 3_600_000;
}
