// live-config-cache.ts —— #379 P1：点击热路径的「版本化」路由配置 + Landing HTML 边缘缓存。
//
// 目标：热点击对 live-config 与 landing HTML 都零 D1 读（现在 config ≈50ms、landing ≈47ms）。
//
// 全局配置版本：
// - KV key `livecfg:v1:version` 存随机 token（crypto.randomUUID()）。管理写路径成功后 bump
//   （覆写新 token）。版本变更 → 缓存 key 变化 → 旧 key 靠 TTL(300s) 自然过期，无需 purge。
// - 版本读取：isolate 内 memo ≥5s 后才回 KV；KV 不可用/缺失/抛错 → 视为 null，走「直接回源 D1
//   且不写缓存」的降级路径（绝不用常量版本冒充）。版本不随每次点击读 KV。
//
// 键与值：
// - config ：`livecfg:v2:<version>:<campaignId>` → loadLiveClickConfig 完整返回值的 JSON。
// - landing：`livecfg:v2:<version>:landing:<landingId>` → { html, available } 等价 loadLandingHtml。
// 两者 TTL 默认 300s（CLICK_CONFIG_CACHE_TTL 可覆盖）。
//
// Cache API L1：
// - KV 之前先查命名 Cache API（livecfg-v1）；key 用合成 URL `https://livecfg.internal/v2/...`
//   （landing 同理），`Cache-Control: max-age=60`。无 caches（node 单测）或读写失败 → 静默跳过。
// - 命中解析失败 → 删除该条目并回源。
//
// 热路径约束（配额）：
// - 读顺序：isolate memo（内容键已含 version/epoch → 长 TTL=CLICK_CONFIG_CACHE_TTL；选择器 memo ≤5s）
//   → Cache API → KV（仅 miss）→ D1。版本号独立 memo(≥5s)；
//   #630 另读 Campaign 失效代次（memo ≤30s，与 KV cacheTtl 最小 30s 对齐）并并入三级键。
// - 任何 KV/Cache 写都在点击响应路径上 fire-and-forget（不 await；内部 try/catch），绝无新增 KV 键
//   （#630 的失效代次键只在管理保存路径写，不在点击路径写）。
// - 不新增 D1 查询：cold fill 只复用 loadLiveClickConfig 的一次 batch 与 loadLandingHtml 的一次读。
// - 命中/回源类型经 onSource 回报（memo|cache|kv|d1），供线上统计命中率。
import { loadLiveClickConfig } from "./live-click-config";
import { compileBundleFromLiveConfig } from "./click-kernel-canary";
import { publishClickKernelBundle } from "./click-kernel-store";
import { hotPathSession, hotPathReadMode, prepareStmt, queryOne, type HotPathReadMode } from "../infra/db";
import { readKvText } from "../infra/cache";
import {
  configL1SnapshotEnabled,
  configL1SnapshotTtlSeconds,
  configSelectorMemoMs,
  configSelectorSwrSeconds,
  contentKvCacheTtlSeconds,
  selectorEdgeCacheTtlSeconds,
} from "./env-tuning";
import { landingConfigKey } from "./landing-config";
import { flowCampaignReferencesSql } from "./flow-visibility";
import { recordCacheOutcome } from "./cache-telemetry";
import { readCacheJson, resetLiveConfigApiCache, writeCacheJson } from "./livecfg-cache-store";
import { getRuntimeTunablesSync } from "./runtime-tunables";
import { scheduleSwrRefresh } from "./tiered-cache";
import { CachedReader } from "./read-cached";
import {
  deleteL1Snapshot,
  l1RevalidationDue,
  parseL1Snapshot,
  readL1Snapshot,
  writeL1Snapshot,
  type LiveConfigL1Snapshot,
} from "./live-config-l1";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";

/** loadLiveClickConfig 的完整返回形状（含 null=不可用）。 */
export type LiveConfig = Awaited<ReturnType<typeof loadLiveClickConfig>>;

/** loadLandingHtml 的返回形状（等价原 click.ts 私有实现）。 */
export interface LandingHtmlValue {
  available: boolean;
  html: string | null;
}

/** 缓存命中/回源来源：memo=进程内、l1=colo-local 快照、cache=Cache API、kv=KV、d1=回源 D1。 */
export type LiveConfigCacheSource = "memo" | "l1" | "cache" | "kv" | "d1";
type CacheReadState = "memo" | "stale" | "kv" | "in_flight" | "l1" | "hit" | "miss" | "error" | "unbound";
type ObserveSelector = (source: CacheReadState, token: string | null, ms?: number) => void;
export type ObserveConfigCache = (
  part: "version" | "epoch" | "epoch_recheck" | "memo" | "l1" | "cache_api" | "kv" | "d1",
  state: CacheReadState,
  token?: string | null,
  ms?: number,
) => void;

export type LiveConfigLoader = (
  database: D1Database,
  campaignId: string,
  readMode: HotPathReadMode,
) => Promise<LiveConfig>;

const defaultLoader: LiveConfigLoader = (database, campaignId, readMode) =>
  loadLiveClickConfig(database, campaignId, readMode);

export type LandingHtmlLoader = (env: Env, landingId: string) => Promise<LandingHtmlValue | null>;

const defaultLandingLoader: LandingHtmlLoader = (env, landingId) => loadLandingHtml(env, landingId);

interface LiveConfigCache {
  // KVNamespace.get 支持 { cacheTtl }（最小 30s）；接口必须如实声明可选第二参数。
  get(key: string, opts?: { cacheTtl?: number }): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const kv = (env: Env): LiveConfigCache | null =>
  (env.DOMAIN_CONFIG_CACHE as unknown as LiveConfigCache | undefined) ?? null;

export const liveConfigVersionKey = "livecfg:v1:version";
export const liveConfigCacheKey = (version: string, campaignId: string): string =>
  `livecfg:v2:${version}:${campaignId}`;
/** Phase 3 单键稳定快照 KV 键：冷 colo 1 次 KV 读直接拿到 {version, token, config}，省去 2 轮串行往返。 */
export const liveConfigLatestKey = (campaignId: string): string => `livecfg:v2:latest:${campaignId}`;
export const landingHtmlCacheKey = (version: string, landingId: string): string =>
  `livecfg:v2:${version}:landing:${landingId}`;
/**
 * #perf 容量判定缓存键（由 offer-capacity-cache 使用）。放在本模块是因为 `livecfg:v2:` 命名空间
 * 与失效逻辑都归这里；键类型显式分段，避免和 campaign id / `landing:` 前缀混淆。
 */
export const capacityCacheKey = (version: string, offerId: string): string => `livecfg:v2:${version}:cap:${offerId}`;
// Cache API 的 key URL 必须落在本 zone 内（Workers Cache API 的 put 限制），
// 因此由调用方传入请求 origin；测试/无 origin 时回退内部占位 host。
const DEFAULT_CACHE_BASE = "https://livecfg.internal";
const configApiUrl = (version: string, campaignId: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v2/${version}/${campaignId}`;
const landingApiUrl = (version: string, landingId: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v2/${version}/landing/${landingId}`;

const DEFAULT_TTL_SECONDS = 300;
const MAX_TTL_SECONDS = 86_400;

// 内容缓存（config / landing / 容量）TTL 统一来自 CLICK_CONFIG_CACHE_TTL（env），
// 这里不再硬编另一份内容缓存时长（用户 2026-12-04 定案）。
const MEMO_MAX_ENTRIES = 200;

// —— 失效选择器（version / epoch）的重读间隔（一致性守卫，非内容缓存 TTL）——
// 内容 memo 采用 epoch/version 分片键后，一次编辑会立即改变令牌 → 键变化 → memo miss → 重读，
// 因此内容 memo 可以安全地使用长 TTL（=CLICK_CONFIG_CACHE_TTL）。
// 失效选择器（version / epoch）默认重读间隔为 5s，可通过 Worker 环境变量 CONFIG_SELECTOR_MEMO_MS 覆盖。

/**
 * 单 isolate 内容 memo：键已含 version+epoch，命中即零 KV/D1 往返。
 * 有界（LRU）、按 env TTL 过期即抛；同 isolate 编辑后由 invalidate/bump 立即失效。
 */
const liveConfigMemo = new Map<string, { savedAt: number; config: LiveConfig }>();

/** 全局版本 memo：null = 无条目；value 可为 null（版本不可用/缺失）。 */
let versionMemo: { at: number; value: string | null } | null = null;

/** 单 isolate 的 campaign 代次 memo：本轮应使用哪个 epoch token（一致性守卫，秒级刷新）。 */
const epochMemo = new Map<string, { token: string | null; at: number }>();

/** 单 isolate 的 Landing HTML memo：统一 L0 读 port（TieredCache SWR + 单飞 + telemetry），键含 version(+epoch)。
 *  TTL/SWR 按读传参（env 驱动）；`set`/`invalidateAll` 服务写端失效。 */
const landingTier = new CachedReader<LandingHtmlValue>({
  ttlMs: 86_400_000,
  swrMs: 0,
  maxEntries: 200,
  layer: "live-config",
});

/** 单 isolate 的 Landing / Offer 代次 memo（一致性守卫，按 configSelectorMemoMs 刷新，默认 5s）。 */
const landingEpochMemo = new Map<string, { token: string | null; at: number }>();
const offerEpochMemo = new Map<string, { token: string | null; at: number }>();

export const landingEpochKey = (landingId: string): string => `livecfg:v1:landing-epoch:${landingId}`;
export const offerEpochKey = (offerId: string): string => `livecfg:v1:offer-epoch:${offerId}`;

/** 单 isolate 冷回源 singleflight：同 key 并发只回源一次（防击穿，削 900ms 尖峰）。 */
const inFlight = new Map<string, Promise<unknown>>();
/** 内容 memo SWR 后台刷新 singleflight（防惊群，一次过期只后台刷一次）。 */
const memoSwrRefreshInFlight = new Map<string, Promise<void>>();
/** 选择器 SWR 后台刷新 singleflight（防惊群）。 */
let versionRefreshInFlight: Promise<string | null> | null = null;
const epochRefreshInFlight = new Map<
  string,
  Promise<{ status: "known"; token: string | null } | { status: "unavailable" }>
>();

/** #630 按 Campaign 的失效代次（KV，**持久**：不设 TTL，标记不能因到期回退旧键）。
 *  定向失效只改受影响 Campaign 的代次，旧代键与迟到旧填从此不可见，无关键层级原样保留。
 *  代次写在管理保存路径（非点击）；读取层不本地缓存代次结果，避免把 KV 自身可见窗口再延长。 */
export const liveConfigEpochKey = (campaignId: string): string => `livecfg:v1:epoch:${campaignId}`;
/** 本 isolate 的代次写修订：保存后递增；读/填在 await 前后用它守住"保存后更新"（#630-B1）。 */
let epochRevision = 0;

/** 测试/运维用：清空全部进程内 memo（隔离单测，不改变写入语义）。 */
export function resetLiveConfigCacheMemos(): void {
  liveConfigMemo.clear();
  landingTier.invalidateAll();
  versionMemo = null;
  epochMemo.clear();
  landingEpochMemo.clear();
  offerEpochMemo.clear();
  l1RevalidatedAt.clear();
  l1RefreshedAt.clear();
  l1RevalidationInFlight.clear();
  versionRefreshInFlight = null;
  epochRefreshInFlight.clear();
  memoSwrRefreshInFlight.clear();
  epochRevision = 0;
  resetLiveConfigApiCache();
}

function memoGet(
  memoKey: string,
  ttlMs: number,
  swrMs: number,
  observe?: ObserveConfigCache,
): { status: "hit" | "stale"; config: LiveConfig } | null {
  const entry = liveConfigMemo.get(memoKey);
  if (!entry) {
    observe?.("memo", "miss");
    return null;
  }
  const age = Date.now() - entry.savedAt;
  if (age > ttlMs) {
    if (swrMs > 0 && age <= ttlMs + swrMs) {
      // SWR：过期但仍在宽限期内 → 返回旧值，由调用方后台刷新（memo 保留，下次命中）。
      observe?.("memo", "stale");
      return { status: "stale", config: entry.config };
    }
    observe?.("memo", "stale");
    liveConfigMemo.delete(memoKey);
    return null;
  }
  observe?.("memo", "hit");
  return { status: "hit", config: entry.config };
}

function memoSet(memoKey: string, config: LiveConfig): void {
  liveConfigMemo.set(memoKey, { savedAt: Date.now(), config });
  if (liveConfigMemo.size > MEMO_MAX_ENTRIES) {
    const oldest = liveConfigMemo.keys().next().value;
    if (oldest !== undefined) liveConfigMemo.delete(oldest);
  }
}

/** 无副作用的内容 memo 探测（不记录 observe / 不删除过期条目）；仅用于 0-I/O 快路径命中判定。
 *  stale=true 表示仍在 SWR 宽限期内——调用方须保持既有「0ms 旧值 + 后台刷新」语义，不经快照路径。 */
function memoPeek(memoKey: string, ttlMs: number, swrMs: number): { config: LiveConfig; stale: boolean } | null {
  const entry = liveConfigMemo.get(memoKey);
  if (!entry) return null;
  const age = Date.now() - entry.savedAt;
  if (age <= ttlMs) return { config: entry.config, stale: false };
  if (swrMs > 0 && age <= ttlMs + swrMs) return { config: entry.config, stale: true };
  return null;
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

function isLandingValue(value: unknown): value is LandingHtmlValue {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return typeof o.available === "boolean" && (typeof o.html === "string" || o.html === null);
}

function parseConfig(raw: string | null | undefined): LiveConfig | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isLiveConfig(parsed) ? parsed : null;
}

function parseLanding(raw: string | null | undefined): LandingHtmlValue | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isLandingValue(parsed) ? parsed : null;
}

/** TTL 秒数：可经 CLICK_CONFIG_CACHE_TTL 覆盖，非法/越界回落默认 300；Flagship 运行时调参优先。 */
export function liveConfigCacheTtlSeconds(env: Pick<Env, "CLICK_CONFIG_CACHE_TTL">): number {
  // 内容缓存层（config/landing/容量）唯一 TTL 名：Flagship runtime-tunables 覆盖 env，改值即验证。
  const tuned = getRuntimeTunablesSync()?.configCacheTtlSeconds;
  if (tuned !== undefined) return tuned;
  const raw = Number(env.CLICK_CONFIG_CACHE_TTL);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS);
  return DEFAULT_TTL_SECONDS;
}

/**
 * 版本化内容键（key 含 version/epoch）的写入过期 TTL（秒）。
 * 读侧始终用 contentKvCacheTtlSeconds(env)（未显式配置时默认 3600s）作为 cacheTtl，
 * 写侧过期必须不短于它——否则「读侧按 24h 缓存、写侧 5 分钟就过期」，低流量 colo 仍会回中心 KV。
 * 只用于版本化键（换版本/代次即换 key，延长旧键过期不增加可见陈旧）；**不得用于无版本键**
 * （`livecfg:v2:latest:<campaignId>` 必须保持基础 config TTL）。同时夹住 KV expirationTtl 平台下限 60s。
 */
export function contentWriteTtlSeconds(
  env: Pick<Env, "CLICK_CONFIG_CACHE_TTL"> & Partial<Pick<Env, "CLICK_CONFIG_KV_CACHE_TTL_SEC">>,
): number {
  return Math.max(60, liveConfigCacheTtlSeconds(env), contentKvCacheTtlSeconds(env));
}

/**
 * 全局配置版本：isolate memo → KV。
 * #976 SWR（Stale-While-Revalidate）：当热 isolate 已有旧值且调用方提供 `defer`（302 热路径）时，
 * 超过 selector TTL 也立刻 0ms 返回旧值，同时把 KV 刷新放进 `waitUntil` 后台执行，彻底消灭 302 主路径每 5s 的 KV 尖峰。
 */
export async function readLiveConfigVersion(
  env: Env,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  const now = Date.now();
  const selectorMs = configSelectorMemoMs(env);
  if (versionMemo && now - versionMemo.at <= selectorMs) {
    observe?.("memo", versionMemo.value, 0);
    return versionMemo.value;
  }
  let state: CacheReadState = "unbound";
  const refresh = (): Promise<string | null> => {
    if (!versionRefreshInFlight) {
      const p = (async () => {
        const cache = kv(env);
        let value: string | null = null;
        if (cache && typeof cache.get === "function") {
          state = "kv";
          try {
            // #P-C2：可选 selector 边缘缓存——把冷 colo 的 selector 中心往返降为边缘命中（默认 0=不启用）。
            const edgeTtl = selectorEdgeCacheTtlSeconds(env);
            const raw =
              edgeTtl > 0
                ? await cache.get(liveConfigVersionKey, { cacheTtl: edgeTtl })
                : await cache.get(liveConfigVersionKey);
            value = raw && raw.trim() ? raw.trim() : null;
          } catch {
            state = "error";
            value = null;
          }
        }
        versionMemo = { at: Date.now(), value };
        return value;
      })().finally(() => {
        if (versionRefreshInFlight === p) versionRefreshInFlight = null;
      });
      versionRefreshInFlight = p;
    }
    return versionRefreshInFlight;
  };
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  if (versionMemo && versionMemo.value !== null && defer && swrMs > 0 && now - versionMemo.at <= selectorMs + swrMs) {
    // SWR 宽限期内：0ms 返回旧值，后台 waitUntil 异步刷新（in-flight 去重防惊群）
    observe?.("stale", versionMemo.value, 0);
    if (!versionRefreshInFlight) defer(refresh().catch(() => null));
    return versionMemo.value;
  }
  if (!observe) return refresh();
  const started = performance.now();
  if (versionRefreshInFlight) state = "in_flight";
  const value = await refresh();
  observe(state, value, performance.now() - started);
  return value;
}

/** 全局版本 bump 的稳定调用方枚举（结构化日志用；禁止原始错误/token/参数）。 */
export type LiveConfigBumpCaller =
  | "admin"
  | "archive"
  | "dev_fixture"
  | "flow_drafts"
  | "flow_favourites"
  | "invalidation"
  | "offer_sync"
  | "settings"
  | "v1"
  | "unknown";

/** bumpLiveConfigVersion 可选日志上下文：caller 为调用方稳定枚举，reason 为稳定阶段/原因枚举。 */
export interface BumpLiveConfigVersionOptions {
  caller?: string;
  reason?: string;
}

const BUMP_CALLERS: ReadonlySet<string> = new Set<LiveConfigBumpCaller>([
  "admin",
  "archive",
  "dev_fixture",
  "flow_drafts",
  "flow_favourites",
  "invalidation",
  "offer_sync",
  "settings",
  "v1",
  "unknown",
]);

const BUMP_REASONS: ReadonlySet<string> = new Set([
  "clear",
  "db-unavailable",
  "default-offer-refs-failed",
  "default-source-refs-failed",
  "delete",
  "entity-epoch-bump-failed",
  "entity-unsupported",
  "epoch-bump-failed",
  "fixture_reset",
  "flow-campaign-refs-failed",
  "global_switch",
  "landing-refs-union-failed",
  "network-offers-read-failed",
  "network-offers-truncated",
  "offer-in-refs-failed",
  "offer-refs-union-failed",
  "restore",
  "retention_purge",
  "settings_bots",
  "targeted-overflow",
  "unexpected-classification",
  "unknown",
]);

/** 日志字段只允许白名单稳定枚举；任何未登记/调用方误传的原始值一律记 unknown（不泄露 error/token/参数）。 */
function stableBumpLogField(value: string | undefined, allowed: ReadonlySet<string>): string {
  return value !== undefined && allowed.has(value) ? value : "unknown";
}

/**
 * 管理写路径成功后的全局版本 bump：覆写新随机 token（best-effort，失败 TTL 兜底）。
 * 结构化日志带 caller/reason（仅白名单稳定枚举）：用于核实生产是否存在 Cron/offer-sync 等
 * 隐性全局 bump；不记录 token、原始错误或请求参数。
 */
export async function bumpLiveConfigVersion(env: Env, options: BumpLiveConfigVersionOptions = {}): Promise<void> {
  const caller = stableBumpLogField(options.caller, BUMP_CALLERS);
  const reason = stableBumpLogField(options.reason, BUMP_REASONS);
  // 全局换代也推进本 isolate 修订：在途重验/回填不得用旧代次覆盖换代后的 memo/L1。
  epochRevision += 1;
  const cache = kv(env);
  const token = crypto.randomUUID();
  if (!cache || typeof cache.put !== "function") {
    console.warn({ event: "livecfg_cache_version_bump_failed", caller, reason });
    versionMemo = { at: Date.now(), value: null };
    liveConfigMemo.clear();
    landingTier.invalidateAll();
    epochMemo.clear();
    landingEpochMemo.clear();
    offerEpochMemo.clear();
    return;
  }
  let bumped = false;
  try {
    await cache.put(liveConfigVersionKey, token);
    bumped = true;
    console.log({ event: "livecfg_cache_version_bump", caller, reason });
    versionMemo = { at: Date.now(), value: token };
    liveConfigMemo.clear();
    landingTier.invalidateAll();
    epochMemo.clear();
    landingEpochMemo.clear();
    offerEpochMemo.clear();
  } catch {
    console.warn({ event: "livecfg_cache_version_bump_failed", caller, reason });
    versionMemo = { at: Date.now(), value: null };
    liveConfigMemo.clear();
    landingTier.invalidateAll();
    epochMemo.clear();
    landingEpochMemo.clear();
    offerEpochMemo.clear();
  }
  if (bumped && env.DB) {
    // 方案 2 兜底（2026-12-09）：全局/fallback bump 出现在「影响面无法确定」的路径（conservative fallback、
    // CLICK_CACHE_INVALIDATION=global、archive/settings 等），此时**没有**定向路径的即时预热；
    // 这里 fire-and-forget 预热全部 active campaign 到 KV，把「等 cron（≤5min）的空窗」缩到管理请求内，
    // 避免全局换代后其它 campaign 的新键首击回 D1（PH→WNAM 双 D1 可达 1.7s）。
    // 动态 import 以断开 live-config-prewarm → 本模块的循环依赖。
    void import("./live-config-prewarm").then((m) => m.prewarmActiveCampaignConfigs(env)).catch(() => {});
  }
}

/** Cache API：命名缓存 `livecfg-v1`（非 caches.default，避免污染对外命中率报表/暴露合成路径）。 */
async function readApiJson<T>(url: string, validate: (value: unknown) => value is T): Promise<T | undefined> {
  return readCacheJson(url, validate);
}

async function writeApiJson(url: string, value: unknown, ttlSeconds: number): Promise<void> {
  await writeCacheJson(url, value, ttlSeconds);
}

/** 本 isolate 的 L1 快照后台重验节流表：campaignId → 上次重验时刻（ms）。 */
const l1RevalidatedAt = new Map<string, number>();
/** 本 isolate 正在进行的 L1 后台重验（同 campaign 并发点击共享同一任务，避免旧快照回写竞态）。 */
const l1RevalidationInFlight = new Map<string, Promise<L1RevalidationOutcome>>();

/** 后台重验结果：unchanged/unavailable 才允许调用方续期/补写旧快照；changed 由重验自己完成替换或保留删除。 */
type L1RevalidationOutcome = "unchanged" | "unavailable" | "changed";

/**
 * 快照命中后的后台选择器重验（waitUntil）：读权威 version+epoch，与快照对比；
 * 未变化/选择器不可用 → 什么都不做（调用方可续期旧快照）；
 * 变化 → 立即切换 memos、删除旧 L1/latest，并拉取新配置原地写回 L1 + liveConfigMemo；
 * 回填失败则保留删除，让下一击走权威路径。
 * 按 CONFIG_SELECTOR_MEMO_MS 节流，避免每击都付一次 KV 读。
 */
function scheduleL1Revalidation(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
  defer: DeferTask | undefined,
): Promise<L1RevalidationOutcome> | null {
  if (!defer) return null;
  const existing = l1RevalidationInFlight.get(campaignId);
  if (existing) return existing;
  const now = Date.now();
  if (!l1RevalidationDue(l1RevalidatedAt, campaignId, now, configSelectorMemoMs(env))) return null;
  l1RevalidatedAt.set(campaignId, now);
  const task = revalidateL1Selector(env, campaignId, cacheBase, snapshot)
    .catch((): L1RevalidationOutcome => "changed")
    .finally(() => {
      if (l1RevalidationInFlight.get(campaignId) === task) l1RevalidationInFlight.delete(campaignId);
    });
  l1RevalidationInFlight.set(campaignId, task);
  defer(task);
  return task;
}

/**
 * 重验换代后拉取新配置：latest（仅匹配新选择器才复用）→ 本 colo Cache API 内容键 → KV 内容键
 * → D1 primary 权威回源。内容键含 version+epoch（不可变），任一层命中即可安全回填。
 */
async function fetchConfigForRevalidation(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
): Promise<{ config: LiveConfig; latestFresh: boolean } | null> {
  const cache = kv(env);
  // 1) 单键 latest：保存/预热可能已写入新选择器快照；匹配则复用并保留（避免误删 fresh latest）。
  //    此处是权威重验而非热路径：裸读（不带 cacheTtl），避免长边缘缓存返回旧 latest 而误删新 latest。
  if (cache && typeof cache.get === "function") {
    try {
      const raw = await cache.get(liveConfigLatestKey(campaignId));
      const latest = raw ? parseL1Snapshot<LiveConfig>(JSON.parse(raw), isLiveConfig) : null;
      if (latest && latest.version === version && latest.token === token) {
        return { config: latest.config, latestFresh: true };
      }
    } catch {
      /* 读失败按未命中继续 */
    }
  }
  // 2) 本 colo Cache API 新选择器内容键 → 3) KV 内容键 → 4) D1 primary 权威回源。
  try {
    const api = await readApiJson(epochScopedApiUrl(version, token, campaignId, cacheBase), isLiveConfig);
    if (api) return { config: api, latestFresh: false };
  } catch {
    /* 继续下一层 */
  }
  if (cache && typeof cache.get === "function") {
    try {
      const { kvKey } = epochScopedNames(version, token, campaignId);
      const hit = parseConfig(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
      if (hit) return { config: hit, latestFresh: false };
    } catch {
      /* 继续下一层 */
    }
  }
  if (env.DB) {
    try {
      const loaded = await loadLiveClickConfig(env.DB, campaignId, "primary");
      if (loaded) return { config: loaded, latestFresh: false };
    } catch {
      /* 回填失败 → 保留删除 */
    }
  }
  return null;
}

async function revalidateL1Selector(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
): Promise<L1RevalidationOutcome> {
  const revisionAtStart = epochRevision;
  // 必须绕过 isolate memo 直读权威 KV——serveL1Snapshot 刚把快照里的（可能陈旧的）选择器播种进 memo，
  // 若走 readLiveConfigVersion/readCampaignEpoch 会在 5s 窗口内自证「未变化」，重验形同虚设。
  const version = await readVersionForInvalidation(env);
  if (version === null) return "unavailable"; // KV 不可用 → 无法核实，保留快照（TTL 兜底）
  const token = await readCampaignEpochAuthoritative(env, campaignId);
  if (token === undefined) return "unavailable"; // KV 读失败 → 同上
  if (version === snapshot.version && token === snapshot.token) return "unchanged";
  // 同一 isolate 在重验期间又完成保存：memo 已由保存路径更新，放弃回写避免旧代次覆盖新代次。
  if (epochRevision !== revisionAtStart) return "changed";

  // 选择器已变：先把本 isolate 的 memo 切到权威值（后续点击不再服务旧快照/旧 memo），并删旧 L1；
  // 随后拉取新配置原地写回 L1 + liveConfigMemo（原子替换）；回填失败则保留删除让下一击走权威路径。
  const changedAt = Date.now();
  versionMemo = { at: changedAt, value: version };
  epochMemo.set(campaignId, { token, at: changedAt });
  await deleteL1Snapshot(campaignId, cacheBase);

  const fetched = await fetchConfigForRevalidation(env, campaignId, cacheBase, version, token);
  // 旧 latest 不再可服务：未复用新 latest 时删除单键（回填成功/失败都执行），避免冷 colo 首击吃旧快照。
  if (!fetched?.latestFresh) {
    const cache = kv(env);
    if (cache && typeof cache.delete === "function") {
      await cache.delete(liveConfigLatestKey(campaignId)).catch(() => {});
    }
  }
  if (!fetched) return "changed";
  // 重验期间本 isolate 又保存过：不覆盖更新的 memo/L1。
  if (epochRevision !== revisionAtStart) return "changed";

  const doneAt = Date.now();
  versionMemo = { at: doneAt, value: version };
  epochMemo.set(campaignId, { token, at: doneAt });
  memoSet(epochScopedNames(version, token, campaignId).memoKey, fetched.config);
  await writeL1Snapshot<LiveConfig>(
    campaignId,
    cacheBase,
    { version, token, config: fetched.config },
    configL1SnapshotTtlSeconds(env),
  );
  return "changed";
}

/**
 * 绕过 memo 直读 Campaign 代次 token（**有意不携带** `CONFIG_SELECTOR_EDGE_TTL_SEC` 边缘缓存）：
 * 仅供后台选择器重验（revalidateL1Selector）读取**权威**代次与快照对比——若吃 KV 边缘缓存，
 * 会把「换代」延迟到边缘 TTL，重验形同虚设。非 302 热路径，无 F1 每击成本，
 * 与 readVersionForInvalidation 同守「权威直读不缓存」不变量。
 * undefined=KV 不可用/读失败，null=无代次标记，string=当前代次。 */
async function readCampaignEpochAuthoritative(env: Env, campaignId: string): Promise<string | null | undefined> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return undefined;
  try {
    const raw = await cache.get(liveConfigEpochKey(campaignId));
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return undefined;
  }
}

/** 读 Campaign 代次：known（token 可为 null=未失效过，沿用旧键格式）或 unavailable（KV 故障）。
 *  unavailable 时调用方必须回源 D1 且不写缓存——不能用旧代次或空代次冒充。
 *  isolate 内先查 epochMemo（≤5s 一致性守卫），命中即零 KV；未命中读 KV（cacheTtl 30）并回填。
 *  该 5s 快照只决定「跨 isolate 多久看到一次编辑」，内容 memo 的 TTL 由 CLICK_CONFIG_CACHE_TTL 独立决定。 */
export async function readCampaignEpoch(
  env: Env,
  campaignId: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> {
  const now = Date.now();
  const selectorMs = configSelectorMemoMs(env);
  const cached = epochMemo.get(campaignId);
  if (cached && now - cached.at <= selectorMs) {
    observe?.("memo", cached.token, 0);
    return { status: "known", token: cached.token };
  }
  const refresh = (): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> => {
    let existing = epochRefreshInFlight.get(campaignId);
    if (!existing) {
      const p = (async (): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> => {
        const cache = kv(env);
        if (!cache || typeof cache.get !== "function") {
          epochMemo.set(campaignId, { token: null, at: Date.now() });
          return { status: "known", token: null };
        }
        try {
          // #P-C2：可选 selector 边缘缓存（默认 0=不启用，保持编辑后 5s 传播）。
          const edgeTtl = selectorEdgeCacheTtlSeconds(env);
          const raw =
            edgeTtl > 0
              ? await cache.get(liveConfigEpochKey(campaignId), { cacheTtl: edgeTtl })
              : await cache.get(liveConfigEpochKey(campaignId));
          const token = raw && raw.trim() ? raw.trim() : null;
          epochMemo.set(campaignId, { token, at: Date.now() });
          return { status: "known", token };
        } catch {
          console.warn({ event: "livecfg_epoch_read_failed" });
          return { status: "unavailable" };
        }
      })().finally(() => {
        if (epochRefreshInFlight.get(campaignId) === p) epochRefreshInFlight.delete(campaignId);
      });
      epochRefreshInFlight.set(campaignId, p);
      existing = p;
    }
    return existing;
  };
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  if (cached && defer && swrMs > 0 && now - cached.at <= selectorMs + swrMs) {
    // #976 SWR：热 isolate 已有旧 epoch 且在 SWR 宽限期内（有 defer）时 0ms 放行，后台 waitUntil 刷新（in-flight 去重防惊群）。
    observe?.("stale", cached.token, 0);
    if (!epochRefreshInFlight.has(campaignId)) defer(refresh().catch(() => null));
    return { status: "known", token: cached.token };
  }
  if (!observe) return refresh();
  const started = performance.now();
  const state = epochRefreshInFlight.has(campaignId)
    ? "in_flight"
    : typeof kv(env)?.get === "function"
      ? "kv"
      : "unbound";
  const result = await refresh();
  observe(
    result.status === "known" || state === "in_flight" ? state : "error",
    result.status === "known" ? result.token : null,
    performance.now() - started,
  );
  return result;
}

/** 代次化键：有代次时使用新命名空间；无代次沿用旧键（兼容已预热条目）。 */
function epochScopedNames(
  version: string,
  token: string | null,
  campaignId: string,
): { memoKey: string; kvKey: string } {
  return token
    ? { memoKey: `${version}:${token}:${campaignId}`, kvKey: `livecfg:v2:${version}:${token}:${campaignId}` }
    : { memoKey: `${version}:${campaignId}`, kvKey: liveConfigCacheKey(version, campaignId) };
}

function epochScopedApiUrl(version: string, token: string | null, campaignId: string, base?: string): string {
  return token
    ? `${base ?? DEFAULT_CACHE_BASE}/__livecfg/v2/${version}/${token}/${campaignId}`
    : configApiUrl(version, campaignId, base);
}

/** #719 P1：把后台写回绑定到响应生命周期（路由的 executionCtx.waitUntil），避免响应返回后被取消。 */
type DeferTask = (task: Promise<unknown>) => void;

/** fire-and-forget 填缓存：memo 同步落地（下次点击可命中）；KV + Cache API 走 defer(waitUntil) 或 float。
 *  memoKey 由调用方按请求开始时捕获的代次构造，迟到旧填只写旧代键，不会成为当前读值。
 *  同时写 colo-local L1 快照（配置 + 选择器），使冷 isolate 下次只付 1 次 Cache API 读。 */
interface FillConfigArgs {
  env: Env;
  version: string;
  token: string | null;
  campaignId: string;
  memoKey: string;
  apiUrl: string;
  kvKey: string;
  cacheBase?: string;
  config: LiveConfig;
  revisionAtFill: number;
  defer?: DeferTask;
}

function fillConfigCache(a: FillConfigArgs) {
  // #630-B1：保存已在本 isolate 完成（代次修订前进）→ 迟到旧填不得写任何当前可见层。
  if (epochRevision !== a.revisionAtFill) return;
  memoSet(a.memoKey, a.config);
  const cache = kv(a.env);

  const ttlSeconds = liveConfigCacheTtlSeconds(a.env);
  const kvTtlSeconds = contentWriteTtlSeconds(a.env);
  // #719 P1：写回缓存必须绑 waitUntil，否则响应返回后 fire-and-forget 写可能被取消 → 缓存落不下（命中率掉）。
  const tasks: Promise<unknown>[] = [writeApiJson(a.apiUrl, a.config, ttlSeconds).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(
      cache.put(a.kvKey, JSON.stringify(a.config), { expirationTtl: kvTtlSeconds }).catch(() => {
        /* 缓存写失败不影响本次请求；下次回源 D1 重填。 */
      }),
    );
  }
  if (configL1SnapshotEnabled(a.env)) {
    const snap: LiveConfigL1Snapshot<LiveConfig> = { version: a.version, token: a.token, config: a.config };
    tasks.push(
      writeL1Snapshot<LiveConfig>(a.campaignId, a.cacheBase, snap, configL1SnapshotTtlSeconds(a.env)).catch(() => {}),
    );
    if (cache && typeof cache.put === "function") {
      tasks.push(
        // latest 快照 key 不含 version/epoch：保持基础 config TTL（不可套用 contentWriteTtlSeconds）。
        cache
          .put(liveConfigLatestKey(a.campaignId), JSON.stringify(snap), { expirationTtl: ttlSeconds })
          .catch(() => {}),
      );
    }
  }
  if (a.defer) for (const task of tasks) a.defer(task);
  else for (const task of tasks) void task;
}

/** fire-and-forget 填 landing 缓存：写入绑 defer(waitUntil) 或 float（无 executionCtx 时）。 */
function fillLandingCache(
  env: Env,
  version: string,
  landingId: string,
  apiUrl: string,
  key: string,
  value: LandingHtmlValue,
  defer?: DeferTask,
) {
  const cache = kv(env);

  const ttlSeconds = liveConfigCacheTtlSeconds(env);
  const kvTtlSeconds = contentWriteTtlSeconds(env);
  const tasks: Promise<unknown>[] = [writeApiJson(apiUrl, value, ttlSeconds).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(
      cache.put(key, JSON.stringify(value), { expirationTtl: kvTtlSeconds }).catch(() => {
        /* 写失败忽略（HTML 可能较大，KV 25MB 上限内；失败下次回源重填）。 */
      }),
    );
  }
  if (defer) for (const task of tasks) defer(task);
  else for (const task of tasks) void task;
}

/**
 * L1 快照命中：把快照选择器与内容同时播种进本 isolate 的 memo（后续点击 0 I/O），并按节流触发后台权威重验。
 * 重验未变/选择器不可用 → 续期或补写旧快照；重验发现变化 → 由 revalidateL1Selector 原地替换 L1/memo
 * （回填失败保留删除），此处不再回写旧快照，避免回填与续期竞态覆盖新配置。
 * 仅在有 defer（302 热路径）时启用——无 executionCtx 的调用方仍走权威路径，避免无界陈旧。
 */
function serveL1Snapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
  onSource: ((source: LiveConfigCacheSource) => void) | undefined,
  defer: DeferTask,
  source: "l1" | "kv" = "l1",
): LiveConfig {
  const now = Date.now();
  versionMemo = { at: now, value: snapshot.version };
  epochMemo.set(campaignId, { token: snapshot.token, at: now });
  memoSet(epochScopedNames(snapshot.version, snapshot.token, campaignId).memoKey, snapshot.config);
  const revalidation = scheduleL1Revalidation(env, campaignId, cacheBase, snapshot, defer);
  const commitSnapshot = (): Promise<void> | null =>
    source === "kv"
      ? l1SeedTask(env, campaignId, cacheBase, snapshot.version, snapshot.token, snapshot.config)
      : refreshL1SnapshotTtl(env, campaignId, cacheBase, snapshot);
  if (revalidation) {
    // 等重验有结论再续期/补写旧快照：若重验已换代，新版 L1 由重验写回，旧快照不得再覆盖它。
    defer(
      revalidation
        .then(async (outcome) => {
          if (outcome === "changed") return;
          await commitSnapshot();
        })
        .catch(() => {}),
    );
  } else {
    const task = commitSnapshot();
    if (task) defer(task);
  }
  onSource?.(source);
  recordCacheOutcome("live-config", "hit", source);
  return snapshot.config;
}

/** 本 isolate 的 L1 续期节流表：campaignId → 上次续期时刻（ms）。 */
const l1RefreshedAt = new Map<string, number>();

/**
 * L1 命中后按「半个 TTL」节流续期（返回待写任务，由调用方决定何时绑 waitUntil）。
 *
 * 为什么需要：L1 条目 TTL 默认 3600s，命中时不会重写。若不续期，活跃 colo 也会每小时过期一次，
 * 每次过期都要重新付「2 次 KV 选择器 + 1 次 KV 内容」的冷读成本（实测 392ms）。
 * 按半个 TTL 节流后，活跃 colo 的快照始终有效；无流量 colo 仍按 TTL 自然过期（那里也没有点击）。
 */
function refreshL1SnapshotTtl(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
): Promise<void> | null {
  const intervalMs = (configL1SnapshotTtlSeconds(env) * 1000) / 2;
  const now = Date.now();
  const last = l1RefreshedAt.get(campaignId);
  if (last !== undefined && now - last < intervalMs) return null;
  l1RefreshedAt.set(campaignId, now);
  return writeL1Snapshot<LiveConfig>(campaignId, cacheBase, snapshot, configL1SnapshotTtlSeconds(env)).catch(() => {});
}

/** 构造 L1 快照写入任务（开关关闭 → null）；调用方负责绑 waitUntil。 */
function l1SeedTask(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  config: LiveConfig,
): Promise<void> | null {
  if (!configL1SnapshotEnabled(env)) return null;
  return writeL1Snapshot<LiveConfig>(
    campaignId,
    cacheBase,
    { version, token, config },
    configL1SnapshotTtlSeconds(env),
  ).catch(() => {});
}

/**
 * 在 Cache API / KV 命中路径上补写 colo-local L1 快照（fire-and-forget，不阻塞 302）。
 *
 * 为什么必须补：L1 快照是 **colo-local** 的，Cron 预热只暖得到 Cron 所在 colo。
 * 若只在 D1 回源与预热路径写快照，其他 colo 的冷 isolate 命中 KV 内容后会一直停在
 * 「2 次 KV 选择器 + 1 次 KV 内容」的路径上，永远拿不到 L1（实测上线后 3 条点击全是 cfg=kv）。
 * 补写后，本 colo 第一次冷点击之后，后续冷 isolate 只需 1 次 Cache API 读。
 */
function seedL1Snapshot(
  env: Env,
  campaignId: string,
  cacheBase: string | undefined,
  version: string,
  token: string | null,
  config: LiveConfig,
  defer: DeferTask | undefined,
): void {
  if (!defer) return;
  const task = l1SeedTask(env, campaignId, cacheBase, version, token, config);
  if (task) defer(task);
}

/**
 * 读 live-config：L1 快照（冷 isolate 快路径）→ 单键 KV latest（L1 miss）→ 版本/代次选择器 → config memo
 * → Cache API → KV(仅 miss) → D1。版本不可用（null）→ 直接回源 D1 且不写任何缓存（不冒充常量版本）。
 * onSource 回报本次来源（memo|l1|cache|kv|d1），供线上统计命中率/回源率；不新增 KV 写。
 *
 * #1511：L1/latest 快路径不再以 `!memoVersionValid` 为前提。同一 isolate 里任意点击（常是另一 Campaign
 * 的 L1 命中）都会播种全局 versionMemo；旧逻辑据此跳过本 Campaign 的 L1 与单键 latest，退回权威路径
 * 先串行读 epoch KV（TPE/PHX 实测 118–328ms），再读 Cache API/内容 KV（2–305ms）——既让本可 L1 命中的
 * 点击付 1–2 轮跨区 KV（cfg-src 记成 kv），也让内容 memo 已有效的点击仍付 epoch KV（cfg-src=memo 但
 * configMs 74–208ms）。现在只要没有「与快照冲突的新鲜选择器」，就先吃 colo-local 快照 / 单键 latest；
 * 陈旧窗口仍由快照内选择器 + 节流后台重验（CONFIG_SELECTOR_MEMO_MS）兜底，不新增额外陈旧窗口。
 */
export async function readLiveClickConfigCached(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
  loader: LiveConfigLoader = defaultLoader,
  onSource?: (source: LiveConfigCacheSource) => void,
  cacheBase?: string,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
): Promise<LiveConfig> {
  if (!campaignId) return null;
  const revisionAtRead = epochRevision;
  const selectorMs = configSelectorMemoMs(env);
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const now = Date.now();
  const memoVersionValid = versionMemo !== null && now - versionMemo.at <= selectorMs;
  const cachedEpoch = epochMemo.get(campaignId);
  const epochFresh = cachedEpoch !== undefined && now - cachedEpoch.at <= selectorMs;
  // 0-I/O 判定：epoch memo 在 SWR 窗口内且调用方有 defer 时，readCampaignEpoch 0ms 返回旧值并后台刷新。
  const epochUsableWithoutKv =
    cachedEpoch !== undefined && (epochFresh || (defer !== undefined && now - cachedEpoch.at <= selectorMs + swrMs));
  const observeVersion: ObserveSelector | undefined = observe && ((...args) => observe("version", ...args));
  const observeEpoch: ObserveSelector | undefined = observe && ((...args) => observe("epoch", ...args));
  /**
   * 快照可选条件：仅当 isolate 内仍有「新鲜」选择器且与快照冲突时拒绝（回权威路径纠正），
   * 避免拿旧快照覆盖刚读到的权威选择器；无新鲜选择器信息时按 L1 契约服务并触发后台重验。
   * versionMemo.value === null 表示最近一次权威版本读取失败：不吃旧快照，回权威路径（D1 兜底）。
   */
  const snapshotSelectorAllows = (snap: LiveConfigL1Snapshot<LiveConfig>): boolean => {
    if (memoVersionValid) {
      if (versionMemo!.value === null) return false;
      if (snap.version !== versionMemo!.value) return false;
    }
    if (epochFresh && cachedEpoch!.token !== snap.token) return false;
    return true;
  };

  // 0) 0-I/O 内容 memo 命中：version memo 新鲜且 epoch memo 无需 await KV 即可解析时直接查内容 memo。
  //    旧实现在 version memo 命中、epoch memo 过期后会先 await 一次跨区 epoch KV 才查 memo
  //    （生产实测 74–208ms，cfg-src 仍是 memo）；该场景现在改由下方 L1/latest 快路径先兜底。
  let skipSnapshotFastPath = false;
  if (memoVersionValid && versionMemo!.value !== null && epochUsableWithoutKv) {
    const epochResult = await readCampaignEpoch(env, campaignId, defer, observeEpoch);
    if (epochResult.status === "known" && epochRevision === revisionAtRead) {
      observeVersion?.("memo", versionMemo!.value, 0);
      const { memoKey } = epochScopedNames(versionMemo!.value, epochResult.token, campaignId);
      const memo = memoPeek(memoKey, ttlMs, swrMs);
      if (memo && !memo.stale) {
        observe?.("memo", "hit");
        onSource?.("memo");
        recordCacheOutcome("live-config", "hit", "memo");
        return memo.config;
      }
      // 内容 memo 已过期但仍在 SWR 宽限期内：保持既有「0ms 旧值 + 后台刷新」语义（由权威路径的
      // memoGet 处理），不要为 L1/latest 快路径多付一次跨区 KV 或改变 SWR 行为。
      if (memo?.stale) skipSnapshotFastPath = true;
    }
  }

  // 1)/2) 冷 colo / 冷 Campaign 快路径：不依赖全局 version memo 是否已被其他 Campaign 播种。
  //       L1（1 次 Cache API 读，命中 0 KV）→ 单键 latest KV（1 次 KV 读）→ 权威路径。
  //       L1 命中即后台重验（serveL1Snapshot → scheduleL1Revalidation）；latest 命中会补写本 colo L1。
  //       注意：若本 isolate 刚做过权威 version 读取且拿到 null（KV 不可用/缺失，versionMemo.value===null），
  //       L1 读仍会记录 stale 观测但不使用，且不再白读单键 latest KV（后续仍走权威/D1 路径）。
  const versionUnavailableFresh = memoVersionValid && versionMemo!.value === null;
  if (!skipSnapshotFastPath && defer && configL1SnapshotEnabled(env)) {
    const started = observe ? performance.now() : 0;
    const snapshot = await readL1Snapshot<LiveConfig>(campaignId, cacheBase, isLiveConfig);
    const snapshotUsable = snapshot !== null && epochRevision === revisionAtRead && snapshotSelectorAllows(snapshot);
    observe?.("l1", snapshotUsable ? "hit" : snapshot ? "stale" : "miss", undefined, performance.now() - started);
    if (snapshotUsable && snapshot) {
      observe?.("version", "l1", snapshot.version);
      observe?.("epoch", "l1", snapshot.token);
      return serveL1Snapshot(env, campaignId, cacheBase, snapshot, onSource, defer, "l1");
    }
    // Phase 3 单键冷读：L1 Cache API miss 时先用 1 次 KV 读稳定单键 livecfg:v2:latest:<campaignId>，
    // 跳过「2 次选择器 KV + 1 次内容 KV」的两轮串行跨洋往返；命中即后台重验并补写本 colo L1。
    const cache = kv(env);
    if (!versionUnavailableFresh && cache && typeof cache.get === "function") {
      const kvStarted = observe ? performance.now() : 0;
      try {
        const raw = await cache.get(liveConfigLatestKey(campaignId), { cacheTtl: contentKvCacheTtlSeconds(env) });
        const kvSnap = raw ? parseL1Snapshot<LiveConfig>(JSON.parse(raw), isLiveConfig) : null;
        const kvUsable = kvSnap !== null && epochRevision === revisionAtRead && snapshotSelectorAllows(kvSnap);
        observe?.("kv", kvUsable ? "hit" : kvSnap ? "stale" : "miss", undefined, performance.now() - kvStarted);
        if (kvUsable && kvSnap) {
          observe?.("version", "kv", kvSnap.version);
          observe?.("epoch", "kv", kvSnap.token);
          return serveL1Snapshot(env, campaignId, cacheBase, kvSnap, onSource, defer, "kv");
        }
      } catch {
        observe?.("kv", "error", undefined, performance.now() - kvStarted);
      }
    }
  }

  // 3) 权威路径：选择器（memo / SWR / KV）→ 内容 memo → Cache API → KV → D1。
  let version: string | null;
  let prefetchedEpoch: { status: "known"; token: string | null } | { status: "unavailable" } | null = null;
  if (memoVersionValid) {
    version = versionMemo!.value;
    observeVersion?.("memo", version, 0);
  } else {
    const [v, ep] = await Promise.all([
      readLiveConfigVersion(env, defer, observeVersion),
      readCampaignEpoch(env, campaignId, defer, observeEpoch),
    ]);
    version = v;
    prefetchedEpoch = ep;
  }
  if (version === null) {
    onSource?.("d1");
    recordCacheOutcome("live-config", "bypass", "d1");
    return loader(env.DB, campaignId, readMode);
  }

  // #630-B1：await 前捕获本 isolate 的代次修订；保存后修订前进时以保存后状态为准（不回写旧代次）。
  // 内容 memo 采用 epoch 分片键 + env TTL：命中即零 KV/D1；编辑会改 epoch → 键变 → miss → 重读。
  let epoch = prefetchedEpoch ?? (await readCampaignEpoch(env, campaignId, defer, observeEpoch));
  if (epoch.status === "unavailable") {
    onSource?.("d1");
    recordCacheOutcome("live-config", "bypass", "d1");
    return loader(env.DB, campaignId, readMode);
  }
  if (epochRevision !== revisionAtRead) {
    epoch = await readCampaignEpoch(
      env,
      campaignId,
      undefined,
      observe && ((...args) => observe("epoch_recheck", ...args)),
    );
    if (epoch.status === "unavailable") {
      onSource?.("d1");
      recordCacheOutcome("live-config", "bypass", "d1");
      return loader(env.DB, campaignId, readMode);
    }
  }
  const revisionAtFill = epochRevision;
  const { memoKey, kvKey } = epochScopedNames(version, epoch.token, campaignId);
  // 冷回源（含 SWR 后台刷新共用同一实现）= Cache API → KV → singleflight D1，杜绝两份回源路径。
  const fillFresh = async (): Promise<LiveConfig> => {
    const cache = kv(env);
    const apiUrl = epochScopedApiUrl(version, epoch.token, campaignId, cacheBase);
    const apiStarted = observe ? performance.now() : 0;
    const api = await readApiJson(apiUrl, isLiveConfig);
    observe?.("cache_api", api ? "hit" : "miss", undefined, performance.now() - apiStarted);
    if (api) {
      memoSet(memoKey, api);
      seedL1Snapshot(env, campaignId, cacheBase, version, epoch.token, api, defer);
      onSource?.("cache");
      recordCacheOutcome("live-config", "hit", "cache");
      return api;
    }

    if (cache && typeof cache.get === "function") {
      const kvStarted = observe ? performance.now() : 0;
      try {
        const hit = parseConfig(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
        observe?.("kv", hit ? "hit" : "miss", undefined, performance.now() - kvStarted);
        if (hit) {
          memoSet(memoKey, hit);
          seedL1Snapshot(env, campaignId, cacheBase, version, epoch.token, hit, defer);
          onSource?.("kv");
          recordCacheOutcome("live-config", "hit", "kv");
          return hit;
        }
      } catch {
        observe?.("kv", "error", undefined, performance.now() - kvStarted);
        /* 缓存读故障不影响正确性：退化回 D1。 */
      }
    }

    // 冷回源 singleflight：同 isolate 并发穿透同 campaign 时只回源一次（防击穿，削 900ms 尖峰）。
    let fillPromise = inFlight.get(memoKey) as Promise<LiveConfig> | undefined;
    if (fillPromise) observe?.("d1", "in_flight");
    if (!fillPromise) {
      const p = loader(env.DB, campaignId, readMode).then((config) => {
        if (config)
          fillConfigCache({
            env,
            version,
            token: epoch.token,
            campaignId,
            memoKey,
            apiUrl,
            kvKey,
            cacheBase,
            config,
            revisionAtFill,
            defer,
          });
        return config;
      });
      inFlight.set(memoKey, p);
      // #1187 F6：.finally() 会派生新 Promise；不接 catch 时 loader 失败会产生 unhandled rejection。
      void p.finally(() => inFlight.delete(memoKey)).catch(() => undefined);
      fillPromise = p;
    }
    const config = await fillPromise;
    onSource?.("d1");
    recordCacheOutcome("live-config", "miss", "d1");
    return config;
  };
  const memo = memoGet(memoKey, ttlMs, swrMs, observe);
  if (memo) {
    // onSource 契约保持既有枚举（memo|cache|kv|d1）；SWR 分支用 telemetry source 区分。
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", memo.status === "hit" ? "memo" : "memo_swr");
    // 真 SWR：过期但窗口内 → 同步返回旧值 + 单飞后台刷新（不改键、不阻塞 302）。
    if (memo.status === "stale") scheduleSwrRefresh(memoSwrRefreshInFlight, memoKey, fillFresh, defer);
    return memo.config;
  }
  return fillFresh();
}

async function readEntityEpoch(
  env: Env,
  memoMap: Map<string, { token: string | null; at: number }>,
  keyFn: (id: string) => string,
  id: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  const now = Date.now();
  const cached = memoMap.get(id);
  if (cached && now - cached.at <= configSelectorMemoMs(env)) {
    observe?.("memo", cached.token, 0);
    return cached.token;
  }
  const started = observe ? performance.now() : 0;
  let state: CacheReadState = "unbound";
  const refresh = async (): Promise<string | null> => {
    const cache = kv(env);
    if (!cache || typeof cache.get !== "function") {
      memoMap.set(id, { token: null, at: Date.now() });
      return null;
    }
    try {
      state = "kv";
      // #1187（2026-12-10）：与 readLiveConfigVersion / readCampaignEpoch 保持一致——
      // 实体 epoch 键同样遵守 CONFIG_SELECTOR_EDGE_TTL_SEC（默认 0=关闭，保持编辑后 5s 传播）。
      // 此前这里是裸 `cache.get()`，只能吃 KV 默认 60s 边缘缓存；低流量 colo（点击间隔常 >60s）
      // 每一击都会回中心存储，实测 US colo 比 AMS 多付 ~300ms。
      const edgeTtl = selectorEdgeCacheTtlSeconds(env);
      const raw = edgeTtl > 0 ? await cache.get(keyFn(id), { cacheTtl: edgeTtl }) : await cache.get(keyFn(id));
      const token = raw && raw.trim() ? raw.trim() : null;
      memoMap.set(id, { token, at: Date.now() });
      return token;
    } catch {
      state = "error";
      return null;
    }
  };
  // SWR：热 isolate 已有旧 offer/landing epoch 且具备 defer 时 0ms 返回，后台异步刷新 KV。
  if (cached && defer) {
    observe?.("stale", cached.token, 0);
    memoMap.set(id, { token: cached.token, at: now });
    defer(refresh());
    return cached.token;
  }
  if (!observe) return refresh();
  const token = await refresh();
  observe(state, token, performance.now() - started);
  return token;
}

export function readOfferEpoch(
  env: Env,
  offerId: string,
  defer?: DeferTask,
  observe?: ObserveSelector,
): Promise<string | null> {
  return readEntityEpoch(env, offerEpochMemo, offerEpochKey, offerId, defer, observe);
}

/** #932：容量触顶/恢复跃迁时由 writeCapacityCache 直接写入指定 epoch token（先写新键再切换 epoch，避免回源 D1 惊群）。 */
export async function commitOfferEpoch(env: Env, offerId: string, token: string): Promise<boolean> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function" || !offerId || !token) return false;
  try {
    await cache.put(offerEpochKey(offerId), token);
    offerEpochMemo.set(offerId, { token, at: Date.now() });
    return true;
  } catch {
    return false;
  }
}

async function bumpEntityEpoch(
  env: Env,
  memoMap: Map<string, { token: string | null; at: number }>,
  keyFn: (id: string) => string,
  id: string,
): Promise<boolean> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return false;
  const token = crypto.randomUUID();
  try {
    await cache.put(keyFn(id), token);
    memoMap.set(id, { token, at: Date.now() });
    return true;
  } catch {
    return false;
  }
}

/** 读 Landing HTML：isolate memo → 版本 → Cache API → KV → DB。命中零 I/O；未命中回源一次并写缓存。 */
export async function readLandingHtmlCached(
  env: Env,
  landingId: string,
  loader: LandingHtmlLoader = defaultLandingLoader,
  cacheBase?: string,
  defer?: DeferTask,
  onSource?: (source: "memo" | "cache" | "kv" | "d1" | "in_flight" | "none") => void,
  observe?: ObserveConfigCache,
): Promise<LandingHtmlValue | null> {
  if (!landingId) {
    onSource?.("none");
    return null;
  }
  const [version, landingEpoch] = await Promise.all([
    readLiveConfigVersion(env, undefined, observe && ((...args) => observe("version", ...args))),
    readEntityEpoch(
      env,
      landingEpochMemo,
      landingEpochKey,
      landingId,
      undefined,
      observe && ((...args) => observe("epoch", ...args)),
    ),
  ]);
  if (version === null) {
    onSource?.(env.DB ? "d1" : "kv");
    return loader(env, landingId); // 降级：直接回源，不写缓存
  }

  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const memoKey = landingEpoch ? `${version}:${landingEpoch}:${landingId}` : `${version}:${landingId}`;
  const cache = kv(env);
  const kvKey = landingEpoch
    ? `livecfg:v2:${version}:landing:${landingEpoch}:${landingId}`
    : landingHtmlCacheKey(version, landingId);
  const apiUrl = landingEpoch
    ? `${cacheBase ?? DEFAULT_CACHE_BASE}/__livecfg/v2/${version}/landing/${landingEpoch}/${landingId}`
    : landingApiUrl(version, landingId, cacheBase);
  // 冷回源（含 SWR 后台刷新共用同一实现）= Cache API → KV → singleflight loader，杜绝两份回源路径。
  const fillLandingFresh = async (): Promise<LandingHtmlValue | null> => {
    const apiStarted = observe ? performance.now() : 0;
    const api = await readApiJson(apiUrl, isLandingValue);
    observe?.("cache_api", api ? "hit" : "miss", undefined, performance.now() - apiStarted);
    if (api) {
      onSource?.("cache");
      landingTier.set(memoKey, api, { ttlMs });
      return api;
    }

    if (cache && typeof cache.get === "function") {
      const kvStarted = observe ? performance.now() : 0;
      try {
        const hit = parseLanding(await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) }));
        observe?.("kv", hit ? "hit" : "miss", undefined, performance.now() - kvStarted);
        if (hit) {
          onSource?.("kv");
          landingTier.set(memoKey, hit, { ttlMs });
          return hit;
        }
      } catch {
        observe?.("kv", "error", undefined, performance.now() - kvStarted);
        /* 退化回源 */
      }
    }

    let fillPromise = inFlight.get(memoKey) as Promise<LandingHtmlValue | null> | undefined;
    onSource?.(fillPromise ? "in_flight" : env.DB ? "d1" : "kv");
    if (!fillPromise) {
      const p = loader(env, landingId).then((value) => {
        if (value) {
          fillLandingCache(env, version, landingId, apiUrl, kvKey, value, defer);
          landingTier.set(memoKey, value, { ttlMs });
        }
        return value;
      });
      inFlight.set(memoKey, p);
      // #1187 F6：同上，清理派生 Promise 的 rejection（调用方仍通过 p 收到原错误）。
      void p.finally(() => inFlight.delete(memoKey)).catch(() => undefined);
      fillPromise = p as Promise<LandingHtmlValue | null>;
    }
    return fillPromise;
  };
  const swrMs = configSelectorSwrSeconds(env) * 1000;
  return landingTier.read({
    key: memoKey,
    ttlMs,
    swrMs,
    loader: () => fillLandingFresh(),
    defer,
    onRead: (state) => observe?.("memo", state === "hit" ? "hit" : state === "swr" ? "stale" : "miss"),
    onSource: () => {
      onSource?.("memo");
    },
  });
}

/** 回源读当前 active Landing HTML（原 click.ts 私有实现迁移至此，供缓存 miss 回源）。 */
export async function loadLandingHtml(env: Env, landingId: string): Promise<LandingHtmlValue | null> {
  if (!landingId) return null;
  if (env.DB) {
    const db = hotPathSession(env.DB, hotPathReadMode(env.CLICK_READ_MODE));
    const row = await queryOne<{ html: string | null }>(
      db,
      "SELECT html FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
      [landingId],
    );
    return { available: !!row, html: row?.html?.trim() ? row.html : null };
  }
  return { available: true, html: await readKvText(env.DOMAIN_CONFIG_CACHE, landingConfigKey(landingId)) };
}

/**
 * 直读全局版本（绕过 memo，**有意不携带** `CONFIG_SELECTOR_EDGE_TTL_SEC` 边缘缓存）：
 * 仅用于失效/重验/预热等「必须立即看到最新代次」的路径——选错版本会拿陈旧代次去
 * 构造/校验旧键，导致换代后仍服务旧配置。
 * 这不是 302 点击热路径（均为后台 waitUntil / 管理端），无 F1 每击成本，因此不应像
 * readLiveConfigVersion 那样加 `{ cacheTtl }`（KV 边缘命中会把失效窗口重新拉回边缘 TTL）。
 * 若将来改造，须保持此「权威直读不缓存」不变量（见 readCampaignEpochAuthoritative）。
 */
async function readVersionForInvalidation(env: Env): Promise<string | null> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  try {
    const raw = await cache.get(liveConfigVersionKey);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

/** 给单个 Campaign 写入新代次 token；null=KV 写失败（调用方必须保守回退，不得静默保留旧代）。
 *  #630-B3：代次标记**持久**（不设 expirationTtl）——标记不能因到期而回退到可能尚存的旧键。
 *  合法 config TTL 可达 86400s；固定延长标记 TTL 只是在赌迟到填充的时间，持久标记才是正确语义。 */
async function bumpCampaignEpochWithToken(env: Env, campaignId: string): Promise<string | null> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return null;
  const token = crypto.randomUUID();
  try {
    await cache.put(liveConfigEpochKey(campaignId), token);
  } catch {
    return null;
  }
  epochRevision += 1; // 本 isolate 内保存后的新状态
  epochMemo.set(campaignId, { token, at: Date.now() }); // 本 isolate 立即用新代次 → 内容 memo 键变 → 失效
  return token;
}

/** 预热结果三态：written=已写入全部缓存层；unavailable=选择器/存储不可用或无配置；failed=回源或写入抛错。 */
export type PrewarmOutcome = "written" | "unavailable" | "failed";

/** #perf 措施 3（Push-on-Write 主动推缓存）：保存换新代次后，立刻从 D1 primary 读出最新配置并预写进新代次 KV 键，
 *  避免保存后真实用户的第一次点击还要经历跨洲回源 D1 的冷启动耗时。best-effort，失败静默（不抛错）。
 *  返回三态供调用方如实计数（保存路径忽略返回值）。 */
async function prewarmCampaignConfig(
  env: Env,
  version: string,
  token: string | null,
  campaignId: string,
): Promise<PrewarmOutcome> {
  if (!env.DB) return "unavailable";
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return "unavailable";
  try {
    const config = await loadLiveClickConfig(env.DB, campaignId, "primary");
    if (!config) return "unavailable";
    const { memoKey, kvKey } = epochScopedNames(version, token, campaignId);
    memoSet(memoKey, config);
    const ttlSeconds = liveConfigCacheTtlSeconds(env);
    const kvTtlSeconds = contentWriteTtlSeconds(env);
    await cache.put(kvKey, JSON.stringify(config), { expirationTtl: kvTtlSeconds });
    const cacheBase = env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : undefined;
    const apiUrl = epochScopedApiUrl(version, token, campaignId, cacheBase);
    await writeApiJson(apiUrl, config, ttlSeconds);
    // 本 colo 的 L1 快照同步换成新代次配置：保存方 colo 立即零陈旧；其余 colo 由点击侧后台重验纠正。
    if (configL1SnapshotEnabled(env)) {
      const snap: LiveConfigL1Snapshot<LiveConfig> = { version, token, config };
      await writeL1Snapshot<LiveConfig>(campaignId, cacheBase, snap, configL1SnapshotTtlSeconds(env));
      // latest 快照 key 不含 version/epoch：保持基础 config TTL（不可套用 contentWriteTtlSeconds）。
      await cache.put(liveConfigLatestKey(campaignId), JSON.stringify(snap), { expirationTtl: ttlSeconds });
    }
    const bundleEpoch = token ? `${version}:${token}` : version;
    await publishClickKernelBundle(
      cache,
      compileBundleFromLiveConfig(campaignId, bundleEpoch, config),
      kvTtlSeconds,
    ).catch(() => false);
    return "written";
  } catch {
    /* 预热失败不影响保存或后续点击（点击侧仍会按 miss 回源兜底）。 */
    return "failed";
  }
}

/**
 * 预热单个 Campaign 的 live config（保存路径与 Cron 定时预热共用）：
 * 读权威选择器（version + 当前代次）→ 从 D1 primary 读最新配置 → 写 KV + Cache API + L1 快照。
 * **不**改代次、不触发失效。返回三态，调用方据此计数（永不抛错）。
 */
export async function prewarmCampaignLiveConfig(env: Env, campaignId: string): Promise<PrewarmOutcome> {
  if (!campaignId || !env.DB) return "unavailable";
  const version = await readVersionForInvalidation(env);
  if (!version) return "unavailable";
  const epoch = await readCampaignEpoch(env, campaignId);
  if (epoch.status !== "known") return "unavailable";
  return prewarmCampaignConfig(env, version, epoch.token, campaignId);
}

/** 批量定向失效：一次版本直读；每个受影响 Campaign 换新代次并清理旧键；若数量可控则主动推新配置到 KV。 */
async function invalidateCampaigns(env: Env, campaignIds: string[], caller: string = "invalidation"): Promise<void> {
  const version = await readVersionForInvalidation(env);
  versionMemo = { at: Date.now(), value: version };
  const cache = kv(env);
  const prewarmTargets: Array<{ campaignId: string; token: string }> = [];
  for (const campaignId of campaignIds) {
    const token = await bumpCampaignEpochWithToken(env, campaignId);
    if (!token) {
      console.warn({ event: "livecfg_invalidation_epoch_bump_failed" });
      await conservativeInvalidationFallback(env, "epoch-bump-failed", caller);
      return;
    }
    // 本 isolate 的 memo 定向删除（vid+tid 分片键：旧代自此不可达；迭代删除同 campaign 所有分片条目）。
    if (version) {
      const prefix = `${version}:`;
      for (const key of [...liveConfigMemo.keys()]) {
        if (key.startsWith(prefix) && key.endsWith(`:${campaignId}`)) liveConfigMemo.delete(key);
      }
    }
    if (version && cache && typeof cache.delete === "function") {
      try {
        await cache.delete(liveConfigCacheKey(version, campaignId));
      } catch {
        console.warn({ event: "livecfg_cache_invalidate_failed", campaignId });
      }
    }
    prewarmTargets.push({ campaignId, token });
  }
  const willPrewarm = version !== null && Boolean(env.DB) && prewarmTargets.length > 0 && prewarmTargets.length <= 5;
  if (willPrewarm && version !== null) {
    await Promise.all(
      prewarmTargets.map(({ campaignId, token }) => prewarmCampaignConfig(env, version, token, campaignId)),
    );
  } else {
    // 不预热（>5 个 Campaign / 无 version / 无 DB）时必须删本 colo 的 L1 快照：
    // 否则它仍指向旧代次并继续服务旧配置（快照与 epoch 分片键不同，不会因换代自动失效）。
    // 其余 colo 由点击侧后台重验发现换代后删除（见 revalidateL1Selector）。
    const cacheBase = env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : undefined;
    await Promise.all(prewarmTargets.map(({ campaignId }) => deleteL1Snapshot(campaignId, cacheBase)));
  }
}

/**
 * 主动失效（单 campaign）：为受影响 Campaign 写入新代次（旧代 memo/KV/Cache 键立即不可达）。
 * 代次写失败 → 保守全局 bump（服务降级为全量失效，绝不静默保留旧值）。
 * 保留本函数供精确清理与旧调用兼容；批量入口见 invalidateConfigForEntity。
 */
export async function invalidateLiveClickConfig(
  env: Env,
  campaignId?: string,
  caller: string = "invalidation",
): Promise<void> {
  if (!campaignId) return;
  await invalidateCampaigns(env, [campaignId], caller);
}

/** #445：受影响 Campaign 集合。取所有引用路径，宁可多清也不能漏清（漏清=陈旧路由）。
 *  #622 三态：complete=全部引用路径成功（ids 可为空=完整空）；incomplete=任一路径异常/畸形/截断/溢出，
 *  调用方必须保守回退，不得把已知子集当精准成功。 */
type AffectedSet = { status: "complete"; ids: string[] } | { status: "incomplete"; stage: string };
type ReadRows = { ok: true; rows: string[] } | { ok: false };

/** 定向失效上限：唯一 Campaign 达到该值即视为溢出（保守回退），与 invalidateConfigForEntity 守卫一致。 */
const MAX_TARGETED = 200;
/** Network 候选语义上限（LIMIT 51 sentinel 的完好边界）。 */
const NETWORK_OFFER_BATCH = 50;

/** 有界去重累积：唯一 Campaign 达到 MAX_TARGETED 即返回 true（溢出），不 spread/物化超大结果集（防 RangeError）。 */
function accumulateCampaigns(target: Set<string>, rows: string[]): boolean {
  for (const cid of rows) {
    if (target.has(cid)) continue;
    if (target.size >= MAX_TARGETED) return true;
    target.add(cid);
  }
  return false;
}

/** 所选字段必须存在且为 string|number（D1 关联 ID 型别）；缺失/错误类型 = 畸形行，不算真实空。 */
function isRowField(row: unknown, field: string): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const value = (row as Record<string, unknown>)[field];
  return typeof value === "string" || typeof value === "number";
}

async function affectedCampaignIds(env: Env, entity: string, id: string): Promise<AffectedSet> {
  if (!env.DB || !id) return { status: "incomplete", stage: "db-unavailable" };
  const db = env.DB;
  /** 异常 / success!==true / results 非数组 / 畸形行一律 { ok:false }，与「真实空」分开，绝不吞成空。 */
  const collect = async (sql: string, ...params: unknown[]): Promise<ReadRows> => {
    try {
      const res = await prepareStmt(db, sql, params).all<{ campaign_id: string | number }>();
      if (!res || res.success !== true || !Array.isArray(res.results)) return { ok: false };
      const rows: string[] = [];
      for (const row of res.results) {
        if (!isRowField(row, "campaign_id")) return { ok: false };
        const value = String(row.campaign_id);
        if (value) rows.push(value);
      }
      return { ok: true, rows };
    } catch {
      return { ok: false };
    }
  };
  // D1 caps bound parameters at 100 per statement. An unbounded `IN (...)` throws once a shared
  // Flow is referenced widely, and every reader here swallows that error as empty → invalidation
  // silently misses Campaigns → stale routing. Each statement is chunked by how many times its
  // placeholder list repeats, so the binds stay under the cap instead of hoping the fan-out is small.
  // flowCampaignReferencesSql and the offer-reference UNION both repeat their list → 49 and 33.
  const chunkBy = <T>(values: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
    return out;
  };
  if (entity === "campaigns") return { status: "complete", ids: [id] };
  const flowCampaigns = async (
    flowIds: string[],
  ): Promise<{ status: "ok"; ids: string[] } | { status: "overflow" } | { status: "failed" }> => {
    const unique = [...new Set(flowIds.filter(Boolean))];
    const campaigns = new Set<string>();
    for (const chunk of chunkBy(unique, 49)) {
      const placeholders = chunk.map(() => "?").join(",");
      const got = await collect(flowCampaignReferencesSql(placeholders), ...chunk, ...chunk);
      if (!got.ok) return { status: "failed" };
      if (accumulateCampaigns(campaigns, got.rows)) return { status: "overflow" };
    }
    return { status: "ok", ids: [...campaigns] };
  };
  const flowIds = async (sql: string, ...params: unknown[]): Promise<ReadRows> => {
    try {
      const res = await prepareStmt(db, sql, params).all<{ id: string | number }>();
      if (!res || res.success !== true || !Array.isArray(res.results)) return { ok: false };
      const rows: string[] = [];
      for (const row of res.results) {
        if (!isRowField(row, "id")) return { ok: false };
        const value = String(row.id);
        if (value) rows.push(value);
      }
      return { ok: true, rows };
    } catch {
      return { ok: false };
    }
  };
  if (entity === "flows") {
    const fc = await flowCampaigns([id]);
    if (fc.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (fc.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    return { status: "complete", ids: fc.ids };
  }
  if (entity === "offers") {
    const referencing = await flowIds(
      `SELECT id FROM flows WHERE offer_id = ?
       UNION SELECT flow_id AS id FROM flow_offer_pool WHERE offer_id = ?
       UNION SELECT flow_id AS id FROM flow_schema_rows WHERE offer_id = ?`,
      id,
      id,
      id,
    );
    if (!referencing.ok) return { status: "incomplete", stage: "offer-refs-union-failed" };
    const [flowCams, defaults] = await Promise.all([
      flowCampaigns(referencing.rows),
      collect("SELECT id AS campaign_id FROM campaigns WHERE default_offer_id=?", id),
    ]);
    if (flowCams.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (flowCams.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    if (!defaults.ok) return { status: "incomplete", stage: "default-offer-refs-failed" };
    const merged = new Set<string>();
    if (accumulateCampaigns(merged, flowCams.ids)) return { status: "incomplete", stage: "targeted-overflow" };
    if (accumulateCampaigns(merged, defaults.rows)) return { status: "incomplete", stage: "targeted-overflow" };
    return { status: "complete", ids: [...merged] };
  }
  if (entity === "landings") {
    const referencing = await flowIds(
      `SELECT id FROM flows WHERE landing_id = ?
       UNION SELECT flow_id AS id FROM flow_landing_pool WHERE landing_id = ?
       UNION SELECT flow_id AS id FROM flow_schema_rows WHERE landing_id = ?`,
      id,
      id,
      id,
    );
    if (!referencing.ok) return { status: "incomplete", stage: "landing-refs-union-failed" };
    const fc = await flowCampaigns(referencing.rows);
    if (fc.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (fc.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    return { status: "complete", ids: fc.ids };
  }
  if (entity === "networks" || entity === "sources") {
    // 网络/来源经 Offer 影响路由：先取该网络下的 Offer，再取其引用 Campaign。
    if (entity === "sources") {
      const rows = await collect("SELECT id AS campaign_id FROM campaigns WHERE default_source_id=?", id);
      if (!rows.ok) return { status: "incomplete", stage: "default-source-refs-failed" };
      const merged = new Set<string>();
      if (accumulateCampaigns(merged, rows.rows)) return { status: "incomplete", stage: "targeted-overflow" };
      return { status: "complete", ids: [...merged] };
    }
    // #622 有界 sentinel：LIMIT 50 的截断不能被当作完整。基线实测 51 个 Offer 才溢出，
    // 故以 LIMIT 51 探测：51 行 = 候选被截断 → 保守回退；≤50 保持既有 33 分块（≤99 binds）。
    const offers = await flowIds("SELECT id FROM offers WHERE network_id = ? LIMIT 51", id);
    if (!offers.ok) return { status: "incomplete", stage: "network-offers-read-failed" };
    if (offers.rows.length > NETWORK_OFFER_BATCH) return { status: "incomplete", stage: "network-offers-truncated" };
    if (offers.rows.length === 0) return { status: "complete", ids: [] };
    const merged = new Set<string>();
    const referencing: string[] = [];
    // This UNION repeats the placeholder list three times → 33 ids = 99 binds, just under the cap.
    for (const chunk of chunkBy(offers.rows, 33)) {
      const placeholders = chunk.map(() => "?").join(",");
      const got = await flowIds(
        `SELECT id FROM flows WHERE offer_id IN (${placeholders})
         UNION SELECT flow_id AS id FROM flow_offer_pool WHERE offer_id IN (${placeholders})
         UNION SELECT flow_id AS id FROM flow_schema_rows WHERE offer_id IN (${placeholders})`,
        ...chunk,
        ...chunk,
        ...chunk,
      );
      if (!got.ok) return { status: "incomplete", stage: "offer-in-refs-failed" };
      // 逐项 push：避免 spread 超大结果集（RangeError）；最终按去重后 Campaign 数由 flowCampaigns 有界化。
      for (const flowId of got.rows) referencing.push(flowId);
    }
    const fc = await flowCampaigns(referencing);
    if (fc.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (fc.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    if (accumulateCampaigns(merged, fc.ids)) return { status: "incomplete", stage: "targeted-overflow" };
    // #622 补充：Network Offer 仅作 Campaign 默认引用（不经任何 Flow）也必须失效——
    // default_offer_id IN 批取（≤50 个网络 Offer，binds ≤50），并入同一去重/200 阈值。
    const offerPlaceholders = offers.rows.map(() => "?").join(",");
    const defaults = await collect(
      `SELECT id AS campaign_id FROM campaigns WHERE default_offer_id IN (${offerPlaceholders})`,
      ...offers.rows,
    );
    if (!defaults.ok) return { status: "incomplete", stage: "default-offer-refs-failed" };
    if (accumulateCampaigns(merged, defaults.rows)) return { status: "incomplete", stage: "targeted-overflow" };
    return { status: "complete", ids: [...merged] };
  }
  return { status: "incomplete", stage: "entity-unsupported" };
}

/**
 * #445/#630 定向失效：只换受影响 Campaign 的失效代次（KV token），旧代 memo/KV/Cache 键立即不可达，
 * 无关键层级原样保留；不需要跨 PoP delete（Cache API delete 仅当前 colo，也不可靠）。
 * 影响面无法确定、引用过多、KV 写失败或开关要求时回退全局 bump（保守，绝不放行陈旧路由）。
 *
 * #622 三态：complete 空 → 零版本/代次读写、零 delete、零 memo 清理；complete 非空 → 只定向唯一去重后的
 * Campaign 代次（不误伤无关键）；incomplete（异常/无 DB/畸形/有界截断/引用溢出 >200）→ 保守全局 bump 一次 +
 * 稳定原因事件（不含原始错误、参数、token/ID），已知子集绝不当作精准成功。
 * 显式 `CLICK_CACHE_INVALIDATION=global` 仍是 rollback 开关。
 *
 * 注意：容量判定缓存（`<version>:cap:<offerEpoch>:<offerId>`）与路由配置/Landing HTML 共用
 * `CLICK_CONFIG_CACHE_TTL`（默认 3600s，上限 86400s），不再是旧的 2s TTL。
 * 定向失效在 `offers` 编辑/停用时会同步 bump `offerEpoch`，并在 `offerEpoch`/`landingEpoch`
 * 写失败时回退 `conservativeInvalidationFallback`（全局 version bump），绝不静默放行陈旧条目。
 */
export async function invalidateConfigForEntity(
  env: Env,
  entity: string,
  id: string,
  caller: string = "invalidation",
): Promise<void> {
  return invalidateConfigForEntities(env, entity, [id], caller);
}

/**
 * #665 P3：批量定向失效——把批量编辑/改状态涉及的多条实体合并为一次去重 Campaign 失效（最多 1 次全局 bump），
 * 避免循环逐条触发全局 `livecfg:v1:version` 写冲击 KV 单键 1/s 限制。
 * caller 仅用于保守全局回退的结构化日志（稳定枚举，缺省 invalidation）。
 */
export async function invalidateConfigForEntities(
  env: Env,
  entity: string,
  rawIds: readonly string[],
  caller: string = "invalidation",
): Promise<void> {
  const ids = [...new Set(rawIds.filter(Boolean))];
  if (ids.length === 0) return;
  if (env.CLICK_CACHE_INVALIDATION === "global") {
    return bumpLiveConfigVersion(env, { caller, reason: "global_switch" });
  }
  const mergedCampaigns = new Set<string>();
  for (const id of ids) {
    let affected: AffectedSet;
    try {
      affected = await affectedCampaignIds(env, entity, id);
    } catch {
      return conservativeInvalidationFallback(env, "unexpected-classification", caller);
    }
    if (affected.status !== "complete") return conservativeInvalidationFallback(env, affected.stage, caller);
    for (const cid of affected.ids) {
      mergedCampaigns.add(cid);
      if (mergedCampaigns.size > MAX_TARGETED)
        return conservativeInvalidationFallback(env, "targeted-overflow", caller);
    }
  }
  if (mergedCampaigns.size === 0) return;
  if (entity === "offers") {
    const ok = await Promise.all(ids.map((id) => bumpEntityEpoch(env, offerEpochMemo, offerEpochKey, id)));
    if (ok.some((v) => !v)) return conservativeInvalidationFallback(env, "entity-epoch-bump-failed", caller);
  } else if (entity === "landings") {
    const ok = await Promise.all(ids.map((id) => bumpEntityEpoch(env, landingEpochMemo, landingEpochKey, id)));
    if (ok.some((v) => !v)) return conservativeInvalidationFallback(env, "entity-epoch-bump-failed", caller);
  }
  await invalidateCampaigns(env, [...mergedCampaigns], caller);
}

/** 保守回退：部分失败不得把已知子集计为成功；事件只含稳定枚举 stage，不带原始错误/参数/token/ID。 */
function conservativeInvalidationFallback(env: Env, stage: string, caller: string = "invalidation"): Promise<void> {
  console.warn({ event: "livecfg_invalidation_incomplete", stage });
  return bumpLiveConfigVersion(env, { caller, reason: stage });
}
