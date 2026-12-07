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
// - 读顺序：isolate memo(≤2s) → Cache API → KV（仅 miss）→ D1。版本号独立 memo(≥5s)；
//   #630 另读 Campaign 失效代次（memo ≤30s，与 KV cacheTtl 最小 30s 对齐）并并入三级键。
// - 任何 KV/Cache 写都在点击响应路径上 fire-and-forget（不 await；内部 try/catch），绝无新增 KV 键
//   （#630 的失效代次键只在管理保存路径写，不在点击路径写）。
// - 不新增 D1 查询：cold fill 只复用 loadLiveClickConfig 的一次 batch 与 loadLandingHtml 的一次读。
// - 命中/回源类型经 onSource 回报（memo|cache|kv|d1），供线上统计命中率。
import { loadLiveClickConfig } from "./live-click-config";
import { hotPathSession, hotPathReadMode, prepareStmt, queryOne, type HotPathReadMode } from "../infra/db";
import { readKvText } from "../infra/cache";
import { landingConfigKey } from "./landing-config";
import { flowCampaignReferencesSql } from "./flow-visibility";
import { recordCacheOutcome } from "./cache-telemetry";
import { liveConfigApiCache, resetLiveConfigApiCache, type LiveConfigApiCache } from "./livecfg-cache-store";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";

/** loadLiveClickConfig 的完整返回形状（含 null=不可用）。 */
export type LiveConfig = Awaited<ReturnType<typeof loadLiveClickConfig>>;

/** loadLandingHtml 的返回形状（等价原 click.ts 私有实现）。 */
export interface LandingHtmlValue {
  available: boolean;
  html: string | null;
}

/** 缓存命中/回源来源：memo=进程内、cache=Cache API、kv=KV、d1=回源 D1。 */
export type LiveConfigCacheSource = "memo" | "cache" | "kv" | "d1";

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
// 为满足「DB 更新后 ≤10 秒刷新到边缘缓存」同时将 KV 重读频率降低 3.3×，选择器重读间隔定为 5s。
const VERSION_MEMO_TTL_MS = 5_000;
const EPOCH_MEMO_TTL_MS = 5_000;

/**
 * 单 isolate 内容 memo：键已含 version+epoch，命中即零 KV/D1 往返。
 * 有界（LRU）、按 env TTL 过期即抛；同 isolate 编辑后由 invalidate/bump 立即失效。
 */
const liveConfigMemo = new Map<string, { savedAt: number; config: LiveConfig }>();

/** SWR（#976）：单 isolate 保存的「该 campaign 最近一份配置」（不按 epoch 分键）。新代次 miss 时
 *  先回这份旧值（stale-while-revalidate，读不阻塞），后台异步回填当前代次。仅当全层级都无值时才是真冷读。 */
const lastConfigMemo = new Map<string, { at: number; config: LiveConfig }>();

/** 全局版本 memo：null = 无条目；value 可为 null（版本不可用/缺失）。 */
let versionMemo: { at: number; value: string | null } | null = null;

/** 单 isolate 的 campaign 代次 memo：本轮应使用哪个 epoch token（一致性守卫，秒级刷新）。 */
const epochMemo = new Map<string, { token: string | null; at: number }>();

/** 单 isolate 的 Landing HTML memo：键含 version(+epoch)（编辑或版本变更即换键失效），TTL 用 env。 */
const landingMemo = new Map<string, { savedAt: number; value: LandingHtmlValue }>();

/** 单 isolate 的 Landing / Offer 代次 memo（一致性守卫，≤2s 刷新）。 */
const landingEpochMemo = new Map<string, { token: string | null; at: number }>();
const offerEpochMemo = new Map<string, { token: string | null; at: number }>();

export const landingEpochKey = (landingId: string): string => `livecfg:v1:landing-epoch:${landingId}`;
export const offerEpochKey = (offerId: string): string => `livecfg:v1:offer-epoch:${offerId}`;

/** 单 isolate 冷回源 singleflight：同 key 并发只回源一次（防击穿，削 900ms 尖峰）。 */
const inFlight = new Map<string, Promise<unknown>>();

/** #630 按 Campaign 的失效代次（KV，**持久**：不设 TTL，标记不能因到期回退旧键）。
 *  定向失效只改受影响 Campaign 的代次，旧代键与迟到旧填从此不可见，无关键层级原样保留。
 *  代次写在管理保存路径（非点击）；读取层不本地缓存代次结果，避免把 KV 自身可见窗口再延长。 */
export const liveConfigEpochKey = (campaignId: string): string => `livecfg:v1:epoch:${campaignId}`;
/** 本 isolate 的代次写修订：保存后递增；读/填在 await 前后用它守住"保存后更新"（#630-B1）。 */
let epochRevision = 0;

/** 测试/运维用：清空全部进程内 memo（隔离单测，不改变写入语义）。 */
export function resetLiveConfigCacheMemos(): void {
  liveConfigMemo.clear();
  lastConfigMemo.clear();
  landingMemo.clear();
  versionMemo = null;
  epochMemo.clear();
  landingEpochMemo.clear();
  offerEpochMemo.clear();
  epochRevision = 0;
  resetLiveConfigApiCache();
}

function memoGet(memoKey: string, ttlMs: number): LiveConfig | null {
  const entry = liveConfigMemo.get(memoKey);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > ttlMs) {
    liveConfigMemo.delete(memoKey);
    return null;
  }
  return entry.config;
}

function memoSet(memoKey: string, config: LiveConfig): void {
  liveConfigMemo.set(memoKey, { savedAt: Date.now(), config });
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

/** TTL 秒数：可经 CLICK_CONFIG_CACHE_TTL 覆盖，非法/越界回落默认 300。 */
export function liveConfigCacheTtlSeconds(env: Pick<Env, "CLICK_CONFIG_CACHE_TTL">): number {
  const raw = Number(env.CLICK_CONFIG_CACHE_TTL);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS);
  return DEFAULT_TTL_SECONDS;
}

/** Cache API(L1) 的 max-age 秒数：可经 CLICK_CACHE_MAX_AGE 覆盖，默认 60。L1 条目到期后下一次读会回
 *  KV/D1 重校验（编辑经 L1 更快传播）。用户可自主调：更小=更积极回校验/更快新鲜（更多 L1→KV 读），更大=L1 命中率高。 */
export function configCacheApiMaxAgeSeconds(env: Pick<Env, "CLICK_CACHE_MAX_AGE">): number {
  const raw = Number(env.CLICK_CACHE_MAX_AGE);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS);
  return 60;
}

/** SWR stale 上限（ms）：可经 CLICK_SWR_TTL 覆盖，默认 600s。超过该值的「最近配置」不再 serve-stale，
 *  改走阻塞回源以保证不把过旧的值喂给点击。 */
export function configSwrTtlMs(env: Pick<Env, "CLICK_SWR_TTL">): number {
  const raw = Number(env.CLICK_SWR_TTL);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS) * 1000;
  return 600_000;
}

/** 全局配置版本：isolate memo(≥5s) → KV。不可用（缺失/抛错/无 KV）→ null。绝不随点击读 KV。 */
export async function readLiveConfigVersion(env: Env): Promise<string | null> {
  if (versionMemo && Date.now() - versionMemo.at <= VERSION_MEMO_TTL_MS) return versionMemo.value;
  const cache = kv(env);
  let value: string | null = null;
  if (cache && typeof cache.get === "function") {
    try {
      // #976 revision-probe：版本 token 用 KV 边缘缓存（cacheTtl=30），把每几秒一次的选择器重读变成
      // 边缘快读（~ms）而非跨区慢读，消除「周期性 200-700ms 慢点」；编辑传播被 cacheTtl 上界到 ~30s。
      const raw = await cache.get(liveConfigVersionKey, { cacheTtl: 30 });
      value = raw && raw.trim() ? raw.trim() : null;
    } catch {
      value = null;
    }
  }
  versionMemo = { at: Date.now(), value };
  return value;
}

/** 管理写路径成功后的全局版本 bump：覆写新随机 token（best-effort，失败 TTL 兜底）。 */
export async function bumpLiveConfigVersion(env: Env): Promise<void> {
  const cache = kv(env);
  const token = crypto.randomUUID();
  if (!cache || typeof cache.put !== "function") {
    versionMemo = { at: Date.now(), value: null };
    liveConfigMemo.clear();
    landingMemo.clear();
    epochMemo.clear();
    landingEpochMemo.clear();
    offerEpochMemo.clear();
    return;
  }
  try {
    await cache.put(liveConfigVersionKey, token);
    versionMemo = { at: Date.now(), value: token };
    liveConfigMemo.clear();
    landingMemo.clear();
    epochMemo.clear();
    landingEpochMemo.clear();
    offerEpochMemo.clear();
  } catch {
    console.warn({ event: "livecfg_cache_version_bump_failed" });
    versionMemo = { at: Date.now(), value: null };
    liveConfigMemo.clear();
    landingMemo.clear();
    epochMemo.clear();
    landingEpochMemo.clear();
    offerEpochMemo.clear();
  }
}

/** Cache API：命名缓存 `livecfg-v1`（非 caches.default，避免污染对外命中率报表/暴露合成路径）。 */
function apiCache(): Promise<LiveConfigApiCache> | null {
  return liveConfigApiCache();
}

async function readApiJson<T>(url: string, validate: (value: unknown) => value is T): Promise<T | undefined> {
  const cache = apiCache();
  if (!cache) return undefined;
  let res: Response | undefined;
  try {
    res = await (await cache).match(url);
  } catch {
    return undefined;
  }
  if (!res) return undefined;
  try {
    const text = await res.text();
    const parsed = JSON.parse(text) as unknown;
    if (validate(parsed)) return parsed;
  } catch {
    /* 落到删除 + 回源 */
  }
  try {
    await (await cache).delete(url);
  } catch {
    /* 删除失败不影响回源 */
  }
  return undefined;
}

async function writeApiJson(url: string, value: unknown, ttlSeconds: number): Promise<void> {
  const cache = apiCache();
  if (!cache) return;
  try {
    await (
      await cache
    ).put(url, new Response(JSON.stringify(value), { headers: { "cache-control": `max-age=${ttlSeconds}` } }));
  } catch {
    /* 写失败不影响本次响应 */
  }
}

/** 读 Campaign 代次：known（token 可为 null=未失效过，沿用旧键格式）或 unavailable（KV 故障）。
 *  unavailable 时调用方必须回源 D1 且不写缓存——不能用旧代次或空代次冒充。
 *  isolate 内先查 epochMemo（≤5s 一致性守卫），命中即零 KV；未命中读 KV（cacheTtl 30）并回填。
 *  该 5s 快照只决定「跨 isolate 多久看到一次编辑」，内容 memo 的 TTL 由 CLICK_CONFIG_CACHE_TTL 独立决定。 */
export async function readCampaignEpoch(
  env: Env,
  campaignId: string,
): Promise<{ status: "known"; token: string | null } | { status: "unavailable" }> {
  const now = Date.now();
  const cached = epochMemo.get(campaignId);
  if (cached && now - cached.at <= EPOCH_MEMO_TTL_MS) {
    return { status: "known", token: cached.token };
  }
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") {
    epochMemo.set(campaignId, { token: null, at: now });
    return { status: "known", token: null };
  }
  try {
    // #976 revision-probe：campaign 代次 token 用 KV 边缘缓存（cacheTtl=30），替换旧「不传 cacheTtl」——
    // 那样每次选择器重读都是跨区慢读 → 周期性慢点；cacheTtl 把读变快，编辑传播上界 ~30s（定向失效由
    // bump + rekey 负责，本层只决定跨 isolate 发现新代次的上界）。
    const raw = await cache.get(liveConfigEpochKey(campaignId), { cacheTtl: 30 });
    const token = raw && raw.trim() ? raw.trim() : null;
    epochMemo.set(campaignId, { token, at: now });
    return { status: "known", token };
  } catch {
    console.warn({ event: "livecfg_epoch_read_failed" });
    return { status: "unavailable" };
  }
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
 *  memoKey 由调用方按请求开始时捕获的代次构造，迟到旧填只写旧代键，不会成为当前读值。 */
function fillConfigCache(
  env: Env,
  version: string,
  campaignId: string,
  memoKey: string,
  apiUrl: string,
  key: string,
  config: LiveConfig,
  revisionAtFill: number,
  defer?: DeferTask,
) {
  // #630-B1：保存已在本 isolate 完成（代次修订前进）→ 迟到旧填不得写任何当前可见层。
  if (epochRevision !== revisionAtFill) return;
  memoSet(memoKey, config);
  lastConfigMemo.set(campaignId, { at: Date.now(), config });
  const cache = kv(env);

  const ttlSeconds = liveConfigCacheTtlSeconds(env);
  // #719 P1：写回缓存必须绑 waitUntil，否则响应返回后 fire-and-forget 写可能被取消 → 缓存落不下（命中率掉）。
  const tasks: Promise<unknown>[] = [writeApiJson(apiUrl, config, configCacheApiMaxAgeSeconds(env)).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(
      cache.put(key, JSON.stringify(config), { expirationTtl: ttlSeconds }).catch(() => {
        /* 缓存写失败不影响本次请求；下次回源 D1 重填。 */
      }),
    );
  }
  if (defer) for (const task of tasks) defer(task);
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
  const tasks: Promise<unknown>[] = [writeApiJson(apiUrl, value, configCacheApiMaxAgeSeconds(env)).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(
      cache.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds }).catch(() => {
        /* 写失败忽略（HTML 可能较大，KV 25MB 上限内；失败下次回源重填）。 */
      }),
    );
  }
  if (defer) for (const task of tasks) defer(task);
  else for (const task of tasks) void task;
}

/**
 * 读 live-config：版本 memo → config memo → Cache API → KV(仅 miss) → D1。
 * 版本不可用（null）→ 直接回源 D1 且不写任何缓存（不冒充常量版本）。
 * onSource 回报本次来源（memo|cache|kv|d1），供线上统计命中率/回源率；不新增 KV 写。
 */
export async function readLiveClickConfigCached(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
  loader: LiveConfigLoader = defaultLoader,
  onSource?: (source: LiveConfigCacheSource) => void,
  cacheBase?: string,
  defer?: DeferTask,
): Promise<LiveConfig> {
  if (!campaignId) return null;
  // #perf：若全局 version memo 仍有效，先查进程内 config memo（0 KV 往返）；
  // 若 version memo 也未命中（冷 isolate），并发读取 version 与 campaign epoch，省去一次串行 KV 往返（~40-50ms）。
  const revisionAtRead = epochRevision;
  const memoVersionValid = versionMemo !== null && Date.now() - versionMemo.at <= VERSION_MEMO_TTL_MS;
  let version: string | null;
  let prefetchedEpoch: { status: "known"; token: string | null } | { status: "unavailable" } | null = null;
  if (memoVersionValid) {
    version = versionMemo!.value;
  } else {
    const [v, ep] = await Promise.all([readLiveConfigVersion(env), readCampaignEpoch(env, campaignId)]);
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
  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  let epoch = prefetchedEpoch ?? (await readCampaignEpoch(env, campaignId));
  if (epoch.status === "unavailable") {
    onSource?.("d1");
    recordCacheOutcome("live-config", "bypass", "d1");
    return loader(env.DB, campaignId, readMode);
  }
  if (epochRevision !== revisionAtRead) {
    epoch = await readCampaignEpoch(env, campaignId);
    if (epoch.status === "unavailable") {
      onSource?.("d1");
      recordCacheOutcome("live-config", "bypass", "d1");
      return loader(env.DB, campaignId, readMode);
    }
  }
  const revisionAtFill = epochRevision;
  const { memoKey, kvKey } = epochScopedNames(version, epoch.token, campaignId);
  const memo = memoGet(memoKey, ttlMs);
  if (memo !== null) {
    onSource?.("memo");
    recordCacheOutcome("live-config", "hit", "memo");
    return memo;
  }
  const cache = kv(env);
  const apiUrl = epochScopedApiUrl(version, epoch.token, campaignId, cacheBase);
  const api = await readApiJson(apiUrl, isLiveConfig);
  if (api) {
    memoSet(memoKey, api);
    lastConfigMemo.set(campaignId, { at: Date.now(), config: api });
    onSource?.("cache");
    recordCacheOutcome("live-config", "hit", "cache");
    return api;
  }

  if (cache && typeof cache.get === "function") {
    try {
      const hit = parseConfig(await cache.get(kvKey));
      if (hit) {
        memoSet(memoKey, hit);
        lastConfigMemo.set(campaignId, { at: Date.now(), config: hit });
        // #753：KV(L2) 命中 → 异步回填 L1 Cache API，避免同 PoP 其他 isolate 反复读 KV（cfg-src:kv 长尾）。
        const warmApi = () => writeApiJson(apiUrl, hit, configCacheApiMaxAgeSeconds(env)).catch(() => {});
        if (defer) defer(warmApi());
        else void warmApi();
        onSource?.("kv");
        recordCacheOutcome("live-config", "hit", "kv");
        return hit;
      }
    } catch {
      /* 缓存读故障不影响正确性：退化回 D1。 */
    }
  }

  // 回源 singleflight：同 isolate 并发穿透同 campaign 时只回源一次（防击穿，削 900ms 尖峰）。
  const refill = (): Promise<LiveConfig> => {
    let p = inFlight.get(memoKey) as Promise<LiveConfig> | undefined;
    if (!p) {
      p = loader(env.DB, campaignId, readMode).then((config) => {
        if (config) fillConfigCache(env, version, campaignId, memoKey, apiUrl, kvKey, config, revisionAtFill, defer);
        return config;
      });
      inFlight.set(memoKey, p);
      p.finally(() => inFlight.delete(memoKey));
    }
    return p;
  };

  // SWR（#753/#976）：当前代次 config 在 memo/Cache/KV 全 miss、且本 isolate 已缓存过该 campaign 的最近一份
  // 配置时，立即返回旧值（stale-while-revalidate）并异步后台回填当前代次（读不阻塞在回源上）。
  // 仅当有 waitUntil 上下文（defer，即真实点击热路径）才启用 SWR；无 defer 的调用方（单测/非热路径）
  // 走原阻塞回源，保证「编辑后立即读到新值」的既有语义。仅当全层级都无值（真冷读）才在临界路径回源。
  const stale = lastConfigMemo.get(campaignId);
  if (stale && defer && Date.now() - stale.at <= configSwrTtlMs(env)) {
    defer(refill());
    onSource?.("memo"); // 内存命中（旧值）；cfgSrc!=="d1" 保持「非冷读」语义。
    recordCacheOutcome("live-config", "hit", "memo");
    return stale.config;
  }

  const config = await refill();
  onSource?.("d1");
  recordCacheOutcome("live-config", "miss", "d1");
  return config;
}

async function readEntityEpoch(
  env: Env,
  memoMap: Map<string, { token: string | null; at: number }>,
  keyFn: (id: string) => string,
  id: string,
): Promise<string | null> {
  const now = Date.now();
  const cached = memoMap.get(id);
  if (cached && now - cached.at <= EPOCH_MEMO_TTL_MS) return cached.token;
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") {
    memoMap.set(id, { token: null, at: now });
    return null;
  }
  try {
    const raw = await cache.get(keyFn(id), { cacheTtl: 30 });
    const token = raw && raw.trim() ? raw.trim() : null;
    memoMap.set(id, { token, at: now });
    return token;
  } catch {
    return null;
  }
}

export function readOfferEpoch(env: Env, offerId: string): Promise<string | null> {
  return readEntityEpoch(env, offerEpochMemo, offerEpochKey, offerId);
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
): Promise<void> {
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return;
  const token = crypto.randomUUID();
  try {
    await cache.put(keyFn(id), token);
    memoMap.set(id, { token, at: Date.now() });
  } catch {
    /* best-effort：失败仍由后续 TTL/version 兜底 */
  }
}

/** 读 Landing HTML：isolate memo → 版本 → Cache API → KV → DB。命中零 I/O；未命中回源一次并写缓存。 */
export async function readLandingHtmlCached(
  env: Env,
  landingId: string,
  loader: LandingHtmlLoader = defaultLandingLoader,
  cacheBase?: string,
  defer?: DeferTask,
): Promise<LandingHtmlValue | null> {
  if (!landingId) return null;
  const [version, landingEpoch] = await Promise.all([
    readLiveConfigVersion(env),
    readEntityEpoch(env, landingEpochMemo, landingEpochKey, landingId),
  ]);
  if (version === null) return loader(env, landingId); // 降级：直接回源，不写缓存

  const ttlMs = liveConfigCacheTtlSeconds(env) * 1000;
  const memoKey = landingEpoch ? `${version}:${landingEpoch}:${landingId}` : `${version}:${landingId}`;
  const cached = landingMemo.get(memoKey);
  if (cached && Date.now() - cached.savedAt <= ttlMs) return cached.value;

  const cache = kv(env);
  const kvKey = landingEpoch
    ? `livecfg:v2:${version}:landing:${landingEpoch}:${landingId}`
    : landingHtmlCacheKey(version, landingId);
  const apiUrl = landingEpoch
    ? `${cacheBase ?? DEFAULT_CACHE_BASE}/__livecfg/v2/${version}/landing/${landingEpoch}/${landingId}`
    : landingApiUrl(version, landingId, cacheBase);
  const api = await readApiJson(apiUrl, isLandingValue);
  if (api) {
    landingMemo.set(memoKey, { savedAt: Date.now(), value: api });
    return api;
  }

  if (cache && typeof cache.get === "function") {
    try {
      const hit = parseLanding(await cache.get(kvKey));
      if (hit) {
        landingMemo.set(memoKey, { savedAt: Date.now(), value: hit });
        return hit;
      }
    } catch {
      /* 退化回源 */
    }
  }

  let fillPromise = inFlight.get(memoKey) as Promise<LandingHtmlValue | null> | undefined;
  if (!fillPromise) {
    const p = loader(env, landingId).then((value) => {
      if (value) {
        fillLandingCache(env, version, landingId, apiUrl, kvKey, value, defer);
        landingMemo.set(memoKey, { savedAt: Date.now(), value });
      }
      return value;
    });
    inFlight.set(memoKey, p);
    p.finally(() => inFlight.delete(memoKey));
    fillPromise = p as Promise<LandingHtmlValue | null>;
  }
  return fillPromise;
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

/** 直读版本（绕过 memo）：失效时不得用陈旧版本构造旧键。 */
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

/** #perf 措施 3（Push-on-Write 主动推缓存）：保存换新代次后，立刻从 D1 primary 读出最新配置并预写进新代次 KV 键，
 *  避免保存后真实用户的第一次点击还要经历跨洲回源 D1 的冷启动耗时。best-effort，失败静默。 */
async function prewarmCampaignConfig(env: Env, version: string, token: string, campaignId: string): Promise<void> {
  if (!env.DB) return;
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return;
  try {
    const config = await loadLiveClickConfig(env.DB, campaignId, "primary");
    if (!config) return;
    const { memoKey, kvKey } = epochScopedNames(version, token, campaignId);
    memoSet(memoKey, config);
    const ttlSeconds = liveConfigCacheTtlSeconds(env);
    await cache.put(kvKey, JSON.stringify(config), { expirationTtl: ttlSeconds });
    const apiUrl = epochScopedApiUrl(
      version,
      token,
      campaignId,
      env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : undefined,
    );
    await writeApiJson(apiUrl, config, ttlSeconds);
  } catch {
    /* 预热失败不影响保存或后续点击（点击侧仍会按 miss 回源兜底）。 */
  }
}

/** 批量定向失效：一次版本直读；每个受影响 Campaign 换新代次并清理旧键；若数量可控则主动推新配置到 KV。 */
async function invalidateCampaigns(env: Env, campaignIds: string[]): Promise<void> {
  const version = await readVersionForInvalidation(env);
  versionMemo = { at: Date.now(), value: version };
  const cache = kv(env);
  const prewarmTargets: Array<{ campaignId: string; token: string }> = [];
  for (const campaignId of campaignIds) {
    const token = await bumpCampaignEpochWithToken(env, campaignId);
    if (!token) {
      console.warn({ event: "livecfg_invalidation_epoch_bump_failed" });
      await conservativeInvalidationFallback(env, "epoch-bump-failed");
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
  if (version && env.DB && prewarmTargets.length > 0 && prewarmTargets.length <= 5) {
    await Promise.all(
      prewarmTargets.map(({ campaignId, token }) => prewarmCampaignConfig(env, version, token, campaignId)),
    );
  }
}

/**
 * 主动失效（单 campaign）：为受影响 Campaign 写入新代次（旧代 memo/KV/Cache 键立即不可达）。
 * 代次写失败 → 保守全局 bump（服务降级为全量失效，绝不静默保留旧值）。
 * 保留本函数供精确清理与旧调用兼容；批量入口见 invalidateConfigForEntity。
 */
export async function invalidateLiveClickConfig(env: Env, campaignId?: string): Promise<void> {
  if (!campaignId) return;
  await invalidateCampaigns(env, [campaignId]);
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
 * 注意：定向失效**不**覆盖容量判定缓存（`<version>:cap:<offerId>`）。那是有意的——
 * 容量条目自带回源时间戳，陈旧上限严格等于自身 TTL（默认 2s），不需要跨 PoP purge；
 * 而在此处 `delete` 单个 cap 键既清不掉别的 PoP 的 Cache API/isolate memo，又会造成
 * 「改完立即生效」的错觉。要即时生效只能是全局 bump（`CLICK_CACHE_INVALIDATION=global`）。
 */
export async function invalidateConfigForEntity(env: Env, entity: string, id: string): Promise<void> {
  return invalidateConfigForEntities(env, entity, [id]);
}

/**
 * #665 P3：批量定向失效——把批量编辑/改状态涉及的多条实体合并为一次去重 Campaign 失效（最多 1 次全局 bump），
 * 避免循环逐条触发全局 `livecfg:v1:version` 写冲击 KV 单键 1/s 限制。
 */
export async function invalidateConfigForEntities(env: Env, entity: string, rawIds: readonly string[]): Promise<void> {
  const ids = [...new Set(rawIds.filter(Boolean))];
  if (ids.length === 0) return;
  if (env.CLICK_CACHE_INVALIDATION === "global") return bumpLiveConfigVersion(env);
  const mergedCampaigns = new Set<string>();
  for (const id of ids) {
    let affected: AffectedSet;
    try {
      affected = await affectedCampaignIds(env, entity, id);
    } catch {
      return conservativeInvalidationFallback(env, "unexpected-classification");
    }
    if (affected.status !== "complete") return conservativeInvalidationFallback(env, affected.stage);
    for (const cid of affected.ids) {
      mergedCampaigns.add(cid);
      if (mergedCampaigns.size > MAX_TARGETED) return conservativeInvalidationFallback(env, "targeted-overflow");
    }
  }
  if (mergedCampaigns.size === 0) return;
  if (entity === "offers") {
    await Promise.all(ids.map((id) => bumpEntityEpoch(env, offerEpochMemo, offerEpochKey, id)));
  } else if (entity === "landings") {
    await Promise.all(ids.map((id) => bumpEntityEpoch(env, landingEpochMemo, landingEpochKey, id)));
  }
  await invalidateCampaigns(env, [...mergedCampaigns]);
}

/** 保守回退：部分失败不得把已知子集计为成功；事件只含稳定枚举 stage，不带原始错误/参数/token/ID。 */
function conservativeInvalidationFallback(env: Env, stage: string): Promise<void> {
  console.warn({ event: "livecfg_invalidation_incomplete", stage });
  return bumpLiveConfigVersion(env);
}
