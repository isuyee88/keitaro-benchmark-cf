// live-config-cache.ts —— #379：点击热路径的路由配置边缘缓存。
//
// 目标：让「热」点击（同一 campaign 短时间密集）对 live-config 零 D1 读。
// 现状：生产每次热路径点击都跨区读 D1（DB running_in_region=WNAM）取完整路由图 ≈50ms。
// 方案：KV 缓存 + 短时进程内 memo 双重读缓存，命中即返回，不触 D1。
//
// 键：livecfg:v1:<campaignId>；值 JSON { savedAt, version:1, config }，
// config 即 loadLiveClickConfig 的完整返回值。TTL 默认 60s。
//
// 正确性边界：
// - 命中校验失败 / KV 读写抛错 / KV 绑定缺失 → 一律回源 D1，绝不抛（fail-open）。
// - KV 写失败不影响本次响应（下次回源重填）。
// - 管理写路径按 campaignId 主动失效；无法定位 campaign 的写（network/landing 等）
//   不删键，依赖 60s TTL 兜底收敛（与 host-policy 的「TTL 兜底」哲学一致）。
// - memo 仅限单 isolate，TTL ≤2s、容量有界，缓存内容与 KV 一致（先 KV 后 D1）。
// 本模块不新增 D1 查询：缓存填满只复用 loadLiveClickConfig 的一次 batch 结果。
import { loadLiveClickConfig } from "./live-click-config";
import type { HotPathReadMode } from "./hot-path-session";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";

/** loadLiveClickConfig 的完整返回形状（含 null=不可用）。 */
export type LiveConfig = Awaited<ReturnType<typeof loadLiveClickConfig>>;

export type LiveConfigLoader = (
  database: D1Database,
  campaignId: string,
  readMode: HotPathReadMode,
) => Promise<LiveConfig>;

const defaultLoader: LiveConfigLoader = (database, campaignId, readMode) =>
  loadLiveClickConfig(database, campaignId, readMode);

interface LiveConfigCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const CACHE_VERSION = 1;
const DEFAULT_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 86_400;

const MEMO_TTL_MS = 2_000;
const MEMO_MAX_ENTRIES = 200;

/** 单 isolate 短时 memo：跳过 KV 往返承接同 campaign 突发。有界、过期即弃。 */
const liveConfigMemo = new Map<string, { savedAt: number; config: LiveConfig }>();

function memoGet(campaignId: string): LiveConfig | null {
  const entry = liveConfigMemo.get(campaignId);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > MEMO_TTL_MS) {
    liveConfigMemo.delete(campaignId);
    return null;
  }
  return entry.config;
}

function memoSet(campaignId: string, config: LiveConfig): void {
  liveConfigMemo.set(campaignId, { savedAt: Date.now(), config });
  if (liveConfigMemo.size > MEMO_MAX_ENTRIES) {
    const oldest = liveConfigMemo.keys().next().value;
    if (oldest !== undefined) liveConfigMemo.delete(oldest);
  }
}

/** 形状校验：只认完整的路由图；半成品/空对象视为无效 → 回源 D1。 */
function isLiveConfig(value: unknown): value is LiveConfig {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    !!o.campaign &&
    typeof o.campaign === "object" &&
    !!o.campaignConfig &&
    typeof o.campaignConfig === "object" &&
    Array.isArray(o.flows) &&
    !!o.runtimeSettings &&
    typeof o.runtimeSettings === "object" &&
    !!o.sourceAliases &&
    typeof o.sourceAliases === "object"
  );
}

function parseEnvelope(raw: string | null | undefined): LiveConfig | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const envelope = parsed as { version?: unknown; config?: unknown };
  if (envelope.version !== CACHE_VERSION) return null;
  return isLiveConfig(envelope.config) ? envelope.config : null;
}

export const liveConfigCacheKey = (campaignId: string): string => `livecfg:v1:${campaignId}`;

/** TTL 秒数：可经 CLICK_CONFIG_CACHE_TTL 覆盖，非法/越界回落默认 60。 */
export function liveConfigCacheTtlSeconds(env: Env): number {
  const raw = Number(env.CLICK_CONFIG_CACHE_TTL);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS);
  return DEFAULT_TTL_SECONDS;
}

/**
 * 读 live-config：memo → KV → D1 三级。
 * 命中返回缓存的完整路由图（不触 D1）；未命中回源 D1 并尽力填 KV + memo。
 * 任何缓存故障都不影响正确性（回源 D1），只记不改返回值。
 */
export async function readLiveClickConfigCached(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
  loader: LiveConfigLoader = defaultLoader,
): Promise<LiveConfig> {
  if (!campaignId) return null;
  const memo = memoGet(campaignId);
  if (memo) return memo;

  const cache = (env.DOMAIN_CONFIG_CACHE as unknown as LiveConfigCache | undefined) ?? null;
  const key = liveConfigCacheKey(campaignId);
  if (cache && typeof cache.get === "function") {
    try {
      const hit = parseEnvelope(await cache.get(key));
      if (hit) {
        memoSet(campaignId, hit);
        return hit;
      }
    } catch {
      /* 缓存读故障不影响正确性：退化回 D1。 */
    }
  }

  const config = await loader(env.DB, campaignId, readMode);
  if (config) {
    memoSet(campaignId, config);
    if (cache && typeof cache.put === "function") {
      try {
        const envelope = { savedAt: Date.now(), version: CACHE_VERSION, config };
        await cache.put(key, JSON.stringify(envelope), { expirationTtl: liveConfigCacheTtlSeconds(env) });
      } catch {
        /* 缓存写失败不影响本次请求；下次回源 D1 重填。 */
      }
    }
  }
  return config;
}

/**
 * 主动失效单个 campaign 的 live-config 缓存（写库成功后调用）。失败不抛。
 * campaignId 缺失（无法定位受影响 campaign）时 no-op —— 由 60s TTL 兜底收敛。
 */
export async function invalidateLiveClickConfig(env: Env, campaignId?: string): Promise<void> {
  if (!campaignId) return;
  liveConfigMemo.delete(campaignId);
  const cache = (env.DOMAIN_CONFIG_CACHE as unknown as LiveConfigCache | undefined) ?? null;
  if (!cache || typeof cache.delete !== "function") return;
  try {
    await cache.delete(liveConfigCacheKey(campaignId));
  } catch {
    console.warn({ event: "livecfg_cache_invalidate_failed", campaignId });
  }
}
