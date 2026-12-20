// offer-capacity-cache.ts —— #perf 容量判定的版本化边缘缓存（点击热路径第二杠杆）。
//
// 问题（2026-11-26 实测）：一次 D1 往返 ≈160ms（主库 WNAM，副本不活跃时读回落主库）。点击热路径
// 即便已合并成单次往返仍要付这 160ms，P95 无法稳定压在 300ms 内。
//
// 做法：把「Offer 容量判定」的结果（含 exhausted）按 Offer 维度缓存到本 zone 边缘：
//   读顺序 Cache API(L1, ~0ms) → KV(L2, ~5ms) → D1(回源)；回源命中后 fire-and-forget 回填。
//   键挂在 livecfg 全局版本下，管理端全局 bump 时旧键整体失效（默认定向失效不 bump，见下）。
//
// 一致性代价（显式记录）：容量计数器随转化实时递增，而缓存窗口内用量是旧的。因此**打满后才察觉
// 的延迟 = TTL**，该窗口内允许多余点击。
//
// #719 配置单一化（2026-12-03 用户决策，明确接受下述风险）：TTL 不再有独立的
// CLICK_CAP_CACHE_TTL_MS / 60s 硬顶，改为与路由配置缓存（live-config-cache.ts）共用同一个
// CLICK_CONFIG_CACHE_TTL（秒），上限随之变为 86400s（24h）。这是用户显式要求、并已告知风险后
// 做出的决策：容量缓存没有主动失效路径（不像路由配置有管理端写路径的 bumpLiveConfigVersion），
// 调大 TTL 意味着 Offer 打满后最长 TTL 时长内仍可能继续放行流量——该风险由用户承担，不是本次
// 改动引入的新缺陷。若后续要收紧，直接调小共享的 CLICK_CONFIG_CACHE_TTL 即可，无需改代码。
//
// 关键实现约束（2026-11-26 评审修正）：条目**自带回源时间戳** `at`，任何一层命中都按
// `now - at <= TTL` 判活，而不是按「取到条目的时刻」计时。原因：KV 的 expirationTtl 最小值是
// 60s（Cloudflare 官方），Cache API 的 max-age 也无法降到 TTL 以下——若用存储层的过期时间当
// 新鲜度，实际陈旧上限会变成 KV 的 60s / Cache 的 max-age。带内嵌时间戳后，存储层只需「活得比
// TTL 久」，陈旧上限严格等于 TTL，与被哪一层命中无关。
//
// 反向陈旧（同为 TTL 有界，显式记录）：
// - 跨零点：23:59:59 缓存的 exhausted=true 会在窗口内继续拦截，即便新的一天 day_used 已归零。
// - 停用/归档：窗口内仍会 302 到已停用 Offer 的 URL（版本 bump 立即生效，定向失效不 bump）。
// 两个方向都 ≤ TTL，且 `CLICK_CAP_CACHE=off` 可立即消除。
// 只缓存「服务型判定」，永远不在读失败时伪造 exhausted=true（见 fail-safe 说明）。
//
// fail-safe（宁可多花 160ms 也不误杀流量）：
// - 版本不可用（无 KV/读失败）→ 直接回源 D1，不写缓存（与 live-config-cache 同一降级口径）。
// - 缓存解析失败/形状不符 → 删条目并回源。
// - 关闭开关 CLICK_CAP_CACHE=off → 完全退回逐击 D1（保留一键回滚）。
import type { D1Database } from "@cloudflare/workers-types";
import { offerCapacityDay, resolveCapacityOffer, type OfferCapacity } from "./offer-capacity";
import {
  readLiveConfigVersion,
  readOfferEpoch,
  capacityCacheKey,
  liveConfigCacheTtlSeconds,
  type ObserveConfigCache,
} from "./live-config-cache";
import { capacityHighWatermarkTtlMs, offerCapacityCacheTtlSeconds } from "./env-tuning";
import { liveConfigApiCache, type LiveConfigApiCache } from "./livecfg-cache-store";
import type { OfferRedirectType } from "./click-response";
import type { NetworkOfferParameter } from "./network-offer-parameters";
import type { OfferLandingMetadata } from "./offer-landing-metadata";
import { recordCacheOutcome, type CacheOutcome } from "./cache-telemetry";
import { writeCacheOutcomePoint } from "./cache-telemetry-ae";
import { scheduleSwrRefresh } from "./tiered-cache";
import type { Env } from "../types";

/** resolveCapacityOffer 的返回形状（null = 无可服务 Offer）。 */
export type CapacityOffer =
  | (OfferLandingMetadata & {
      offerId: string;
      url: string;
      status?: string;
      redirectType: OfferRedirectType;
      networkOfferParameters?: NetworkOfferParameter[];
      capacity: OfferCapacity;
    })
  | null;

/** 本击容量判定的实际来源。`none` = 无 D1 且未查缓存（无 DB 绑定时），不是缓存命中。 */
export type CapacitySource = "memo" | "cache" | "kv" | "d1" | "none";

/**
 * KV 的 expirationTtl 下限是 60s（Cloudflare 官方文档：The minimum value is 60）。
 * 低于该值写入会失败或被拒，故一律钳到 60。陈旧上限不因此放大——仍由内嵌 `at` 判定。
 */
const KV_MIN_EXPIRATION_SECONDS = 60;
const MEMO_MAX_ENTRIES = 200;

/** 缓存里的条目：`at` = 回源 D1 的时刻，用于跨层统一的新鲜度判定。 */
interface Entry {
  at: number;
  value: CapacityOffer;
}

interface CacheLike {
  get(key: string, opts?: { cacheTtl?: number }): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

/** 单 isolate 窗口内 memo：同一 offer 的突发点击不再打 KV。 */
const memo = new Map<string, Entry>();

/** 测试/运维：清空进程内 memo（不影响缓存语义）。 */
export function resetCapacityMemo(): void {
  memo.clear();
  memoSwrRefreshInFlight.clear();
}

/** #932：写回路径直接把新 epoch 的完整 CapacityOffer 写入本 isolate memo（避免同 isolate 再读 KV/Cache）。 */
export function primeCapacityMemo(version: string, offerEpoch: string | null, offerId: string, entry: Entry): void {
  const memoKey = offerEpoch ? `${version}:${offerEpoch}:${offerId}` : `${version}:${offerId}`;
  memo.set(memoKey, entry);
  if (memo.size > MEMO_MAX_ENTRIES) {
    const oldest = memo.keys().next().value;
    if (oldest !== undefined) memo.delete(oldest);
  }
}

const kvCache = (env: Env): CacheLike | null => (env.DOMAIN_CONFIG_CACHE as unknown as CacheLike | undefined) ?? null;

/** 记录缓存判定到内存快照，并 #933 非阻塞写一条 AE 点（供按时段聚合命中率曲线）。
 *  遥测绝不得破坏热路径：任何异常（含 AE 写失败）都被吞掉。 */
function recordCap(env: Env, outcome: CacheOutcome, cohort: string): void {
  try {
    recordCacheOutcome("offer-capacity", outcome, cohort);
    writeCacheOutcomePoint(env.CACHE_AE, { layer: "offer-capacity", outcome, cohort, at: Date.now() });
  } catch {
    /* 遥测失败不抛：绝不因命中率统计打翻一次点击。 */
  }
}

/** 冷回源 singleflight：同 isolate 并发判定同 Offer 时只回源一次（防击穿，削 900ms 尖峰）。 */
const inFlight = new Map<string, Promise<CapacityOffer>>();
/** memo SWR 后台刷新 singleflight（防惊群，一次过期只后台刷一次）。 */
const memoSwrRefreshInFlight = new Map<string, Promise<void>>();

function apiCache(): Promise<LiveConfigApiCache> | null {
  return liveConfigApiCache();
}

const DEFAULT_CACHE_BASE = "https://livecfg.internal";
const scopedCapacityKeys = (version: string, offerEpoch: string | null, offerId: string, base: string) => ({
  memoKey: offerEpoch ? `${version}:${offerEpoch}:${offerId}` : `${version}:${offerId}`,
  kvKey: offerEpoch ? `livecfg:v2:${version}:cap:${offerEpoch}:${offerId}` : capacityCacheKey(version, offerId),
  apiUrl: offerEpoch
    ? `${base}/__livecfg/v2/${version}/cap/${offerEpoch}/${offerId}`
    : `${base}/__livecfg/v2/${version}/cap/${offerId}`,
});
export { capacityCacheKey };

/** 关闭开关：CLICK_CAP_CACHE=off / 0 / false → 逐击 D1（立即回退旧行为）。 */
export function capacityCacheEnabled(env: Env): boolean {
  const raw = String((env as { CLICK_CAP_CACHE?: string }).CLICK_CAP_CACHE ?? "")
    .trim()
    .toLowerCase();
  return !(raw === "off" || raw === "0" || raw === "false");
}

/**
 * TTL：优先使用独立开关 OFFER_CAPACITY_CACHE_TTL_SEC（秒，5..300），未设时回退
 * CLICK_CONFIG_CACHE_TTL（#719 兼容口径，默认 300s，上限 86400s）。
 */
export function capacityCacheTtlMs(env: Env): number {
  const overrideSec = offerCapacityCacheTtlSeconds(env);
  return (overrideSec ?? liveConfigCacheTtlSeconds(env)) * 1000;
}

/** Cache API 的 max-age：与 TTL 同步放大（不能比 TTL 短，否则条目会在判定新鲜前被存储层淘汰）。 */
function cacheApiMaxAgeSeconds(env: Env): number {
  const overrideSec = offerCapacityCacheTtlSeconds(env);
  return Math.max(60, overrideSec ?? liveConfigCacheTtlSeconds(env));
}

/** 形状校验：只认完整可服务的判定；半成品/缺 url 视为无效 → 回源 D1（绝不缓存不可服务值）。 */
function isCapacityOffer(value: unknown): value is CapacityOffer {
  if (value === null) return true; // 明确「不可服务」也要缓存（否则每击回源）
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  if (o.status !== undefined && typeof o.status !== "string") return false;
  return typeof o.offerId === "string" && typeof o.url === "string" && !!o.capacity && typeof o.capacity === "object";
}

function normalizeCapacityOffer(value: CapacityOffer): CapacityOffer {
  if (!value) return value;
  return value.status === undefined ? { ...value, status: "active" } : value;
}

/**
 * 解析缓存条目。形状不符/无 `at` 一律视为 miss（旧版无时间戳的条目自然作废，不需要清 KV）。
 * `at` 必须来自回源时刻，缺了就无法判定新鲜度，绝不能按「刚读到就是新」处理。
 */
function parse(raw: string | null | undefined): { hit: true; entry: Entry } | { hit: false } {
  if (raw === null || raw === undefined || raw === "") return { hit: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return { hit: false };
    const o = parsed as Record<string, unknown>;
    if (typeof o.at !== "number" || !Number.isFinite(o.at)) return { hit: false };
    if (!isCapacityOffer(o.value)) return { hit: false };
    return { hit: true, entry: { at: o.at, value: normalizeCapacityOffer(o.value as CapacityOffer) } };
  } catch {
    return { hit: false };
  }
}

/** 跨层统一的新鲜度：从「回源时刻」起算，而不是从「本次读到」起算。
 *  #932 跨日重置守卫：若条目带 daily cap（含 exhausted=true 的旧日快照），一旦进入该 Offer 时区的
 *  新民事日（localDate 变化），即使仍在 TTL 内也视为 stale，立即回源重建（消除跨日「该放没放」陈旧）。 */
function isSameCapacityDay(entry: Entry, businessNowMs: number): boolean {
  const cap = entry.value?.capacity;
  if (!cap || !cap.enabled || cap.day.limit === null) return true;
  if (!cap.timezone || !cap.day?.localDate) return true;
  try {
    return offerCapacityDay(cap.timezone, businessNowMs).localDate === cap.day.localDate;
  } catch {
    return true;
  }
}

/** 高水位判据：开启 Cap 且尚未耗尽时，日上限或总上限任一用量 ≥90% 即自动收窄新鲜度窗口（默认 15s），
 *  兼顾平时 3600s 零 D1 读与临近打满时的精准止停。
 *
 *  #1187 D1 F3（不重复造）：容量「独立 cap 短 TTL」在此得出结论——**不加** CAPACITY_SLOT_TTL_SEC。
 *  ① 近满快失效已由本高水位（≥90% → min(TTL, CAPACITY_HIGH_WATERMARK_TTL_SEC)=15s）覆盖；
 *  ② Entry.value 从不携带 exhausted=true：触顶 Offer 经 resolveCapacityOffer 走替代链（exhausted=false）
 *     或无替代返回 null 被缓存，故一个只对 exhausted 生效的短 TTL 在读路径上永不触发（死开关）；
 *  ③ null 拒绝条目任意 TTL 都保持拒绝，恢复靠写回 epoch bump，不等 TTL。
 *  见 env-tuning.ts #1187 注释。仅当未来缓存开始落 exhausted=true 快照时，才需在此补独立的 slot 短 TTL。 */
export function isHighWatermarkCapacity(entry: Entry): boolean {
  const cap = entry.value?.capacity;
  if (!cap || !cap.enabled || cap.exhausted) return false;
  const dayHigh = cap.day.limit !== null && cap.day.limit > 0 && cap.day.used / cap.day.limit >= 0.9;
  const totalHigh = cap.total.limit !== null && cap.total.limit > 0 && cap.total.used / cap.total.limit >= 0.9;
  return dayHigh || totalHigh;
}

/** 统一新鲜度判定：新鲜(hit)/SWR 宽限(stale)/失效(out)；高水位收窄有效 TTL 且**不放行 SWR**（近满需精准止停）。 */
function capacityFreshness(
  entry: Entry,
  wallNow: number,
  ttlMs: number,
  swrMs: number,
  businessNowMs: number,
  highWatermarkTtlMs: number,
): "hit" | "stale" | "out" {
  const highWatermark = isHighWatermarkCapacity(entry);
  const effectiveTtl = highWatermark ? Math.min(ttlMs, highWatermarkTtlMs) : ttlMs;
  const age = wallNow - entry.at;
  if (age < 0 || !isSameCapacityDay(entry, businessNowMs)) return "out";
  if (age <= effectiveTtl) return "hit";
  if (highWatermark || swrMs <= 0 || age > effectiveTtl + swrMs) return "out";
  return "stale";
}

/** 回源 D1。**必须保持调用方原本的参数个数**：调用方没给 nowMs 时不传第三参，
 * 不写 `resolveCapacityOffer(db, offerId, undefined)`——多一个实参就改变了可观察的调用契约
 * （既有测试按 2 参断言回源调用，业务时钟缺省也应继续由被调方自己取 Date.now()）。
 */
const fromD1 = (db: D1Database, offerId: string, nowMs?: number): Promise<CapacityOffer> =>
  nowMs === undefined ? resolveCapacityOffer(db, offerId) : resolveCapacityOffer(db, offerId, nowMs);

async function readApi(url: string): Promise<Entry | undefined> {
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
    const parsed = parse(await res.text());
    if (parsed.hit) return parsed.entry;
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

type DeferTask = (task: Promise<unknown>) => void;

function seedCapacityCacheApi(env: Env, apiUrl: string, entry: Entry, defer?: DeferTask): void {
  const cache = apiCache();
  if (!cache || !defer) return;
  const serialized = JSON.stringify(entry);
  defer(
    cache
      .then((c) =>
        c.put(
          apiUrl,
          new Response(serialized, { headers: { "cache-control": `max-age=${cacheApiMaxAgeSeconds(env)}` } }),
        ),
      )
      .catch(() => {}),
  );
}

/**
 * fire-and-forget 回填：memo 同步落地，Cache API + KV 优先绑 `defer`（waitUntil）以免响应后被取消。
 * `at` 必须是**本次回源 D1 的时刻**（由调用方传入），三层共用同一个值——回填晚几毫秒不影响判定，
 * 用各自的写入时刻会让 KV/Cache 的条目凭空变新。
 */
function fill(
  env: Env,
  keys: { memoKey: string; kvKey: string; apiUrl: string },
  entry: Entry,
  defer?: DeferTask,
): void {
  memo.set(keys.memoKey, entry);
  if (memo.size > MEMO_MAX_ENTRIES) {
    const oldest = memo.keys().next().value;
    if (oldest !== undefined) memo.delete(oldest);
  }
  const serialized = JSON.stringify(entry);
  const ttlMs = capacityCacheTtlMs(env);
  const tasks: Promise<unknown>[] = [];
  const cache = apiCache();
  if (cache) {
    tasks.push(
      (async () => {
        const c = await cache;
        await c
          .put(
            keys.apiUrl,
            // max-age 只负责「别早于 TTL 被淘汰」，可以比 TTL 长；新鲜度由条目内 `at` 判定。
            new Response(serialized, { headers: { "cache-control": `max-age=${cacheApiMaxAgeSeconds(env)}` } }),
          )
          .catch(() => {
            /* 写失败不影响本次响应 */
          });
      })(),
    );
  }
  const kv = kvCache(env);
  if (kv && typeof kv.put === "function") {
    tasks.push(
      kv
        .put(keys.kvKey, serialized, {
          // KV 下限 60s，钳住以免写入被拒；同样不影响新鲜度（内嵌 `at` 判定）。
          expirationTtl: Math.max(KV_MIN_EXPIRATION_SECONDS, Math.ceil(ttlMs / 1000)),
        })
        .catch(() => {
          /* 写失败下次回源重填 */
        }),
    );
  }
  if (defer) for (const task of tasks) defer(task);
  else for (const task of tasks) void task;
}

/**
 * 点击热路径的容量判定：Cache API → KV → D1（回源），命中回填。
 * 版本不可用/开关关闭 → 逐击 D1（旧行为）。任何读故障都退化为回源，不误判 exhausted。
 * onSource 回报本次来源供线上统计（d1 即发生了一次 160ms 往返）。
 */
async function readCapacityVersionAndEpoch(
  env: Env,
  offerId: string,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
): Promise<{ ok: true; version: string; offerEpoch: string | null } | { ok: false }> {
  try {
    const [version, offerEpoch] = await Promise.all([
      readLiveConfigVersion(env, defer, observe && ((...args) => observe("version", ...args))),
      readOfferEpoch(env, offerId, defer, observe && ((...args) => observe("epoch", ...args))),
    ]);
    return version === null ? { ok: false } : { ok: true, version, offerEpoch };
  } catch {
    return { ok: false };
  }
}

async function readCapacityFromCacheApi(
  keys: ReturnType<typeof scopedCapacityKeys>,
  ttlMs: number,
  businessNow: number,
  highWatermarkMs: number,
  observe?: ObserveConfigCache,
): Promise<Entry | null> {
  let fromApi: Entry | undefined;
  let apiFailed = false;
  const apiStarted = observe ? performance.now() : 0;
  try {
    fromApi = await readApi(keys.apiUrl);
  } catch {
    apiFailed = true;
    fromApi = undefined;
  }
  const apiFresh = fromApi && capacityFreshness(fromApi, Date.now(), ttlMs, 0, businessNow, highWatermarkMs) === "hit";
  observe?.(
    "cache_api",
    apiFailed ? "error" : apiFresh ? "hit" : fromApi ? "stale" : "miss",
    undefined,
    performance.now() - apiStarted,
  );
  return fromApi && apiFresh ? fromApi : null;
}

async function readCapacityFromKv(
  env: Env,
  keys: ReturnType<typeof scopedCapacityKeys>,
  ttlMs: number,
  businessNow: number,
  highWatermarkMs: number,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
): Promise<Entry | null> {
  const kv = kvCache(env);
  if (!kv || typeof kv.get !== "function") return null;
  const kvStarted = observe ? performance.now() : 0;
  try {
    const parsed = parse(await kv.get(keys.kvKey, { cacheTtl: Math.max(30, Math.round(ttlMs / 1000)) }));
    const kvFresh =
      parsed.hit && capacityFreshness(parsed.entry, Date.now(), ttlMs, 0, businessNow, highWatermarkMs) === "hit";
    observe?.("kv", kvFresh ? "hit" : parsed.hit ? "stale" : "miss", undefined, performance.now() - kvStarted);
    if (parsed.hit && kvFresh) {
      memo.set(keys.memoKey, parsed.entry);
      seedCapacityCacheApi(env, keys.apiUrl, parsed.entry, defer);
      return parsed.entry;
    }
  } catch {
    observe?.("kv", "error", undefined, performance.now() - kvStarted);
  }
  return null;
}

async function fillCapacitySingleflight(
  env: Env,
  db: D1Database,
  offerId: string,
  keys: ReturnType<typeof scopedCapacityKeys>,
  nowMs?: number,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
): Promise<CapacityOffer> {
  let fillPromise = inFlight.get(keys.memoKey);
  if (fillPromise) observe?.("d1", "in_flight");
  if (!fillPromise) {
    const fetchedAt = Date.now();
    const p = fromD1(db, offerId, nowMs).then((value) => {
      fill(env, keys, { at: fetchedAt, value }, defer);
      return value;
    });
    inFlight.set(keys.memoKey, p);
    // #1187 F6：.finally() 派生的 Promise 必须自行吞掉 rejection，避免 D1 回源失败时 unhandled rejection。
    void p.finally(() => inFlight.delete(keys.memoKey)).catch(() => undefined);
    fillPromise = p;
  }
  return fillPromise;
}

function emitCapacityHit(
  env: Env,
  source: Exclude<CapacitySource, "d1" | "none">,
  onSource?: (source: CapacitySource) => void,
): void {
  onSource?.(source);
  recordCap(env, "hit", source);
}

function bypassToD1(
  env: Env,
  db: D1Database,
  offerId: string,
  nowMs?: number,
  onSource?: (source: CapacitySource) => void,
): Promise<CapacityOffer> {
  onSource?.("d1");
  recordCap(env, "bypass", "d1");
  return fromD1(db, offerId, nowMs);
}

function readCapacityFromMemo(
  keys: ReturnType<typeof scopedCapacityKeys>,
  ttlMs: number,
  swrMs: number,
  businessNow: number,
  highWatermarkMs: number,
  observe?: ObserveConfigCache,
): { state: "hit" | "stale"; entry: Entry } | null {
  const hitMemo = memo.get(keys.memoKey);
  if (!hitMemo) {
    observe?.("memo", "miss");
    return null;
  }
  const freshness = capacityFreshness(hitMemo, Date.now(), ttlMs, swrMs, businessNow, highWatermarkMs);
  if (freshness === "out") memo.delete(keys.memoKey);
  observe?.("memo", freshness === "hit" ? "hit" : "stale");
  return freshness === "out" ? null : { state: freshness, entry: hitMemo };
}

/**
 * Resolve Offer capacity state and runtime metadata with isolate memo -> Cache API -> KV -> D1.
 * Calls `onSource` with `memo|cache|kv|d1|none` when present.
 */
export async function resolveCapacityOfferCached(
  env: Env,
  offerId: string,
  db: D1Database | undefined = env.DB,
  cacheBase: string = DEFAULT_CACHE_BASE,
  onSource?: (source: CapacitySource) => void,
  /** 业务时钟：「今天」的判定用它（调用方可能带固定时钟）；缓存新鲜度恒用真实墙钟。 */
  nowMs?: number,
  defer?: DeferTask,
  observe?: ObserveConfigCache,
): Promise<CapacityOffer> {
  if (!db) {
    onSource?.("none");
    return null;
  }
  if (!offerId || !capacityCacheEnabled(env)) return bypassToD1(env, db, offerId, nowMs, onSource);
  const versionState = await readCapacityVersionAndEpoch(env, offerId, defer, observe);
  if (!versionState.ok) return bypassToD1(env, db, offerId, nowMs, onSource);

  const keys = scopedCapacityKeys(versionState.version, versionState.offerEpoch, offerId, cacheBase);
  const ttlMs = capacityCacheTtlMs(env);
  const highWatermarkMs = capacityHighWatermarkTtlMs(env);
  const businessNow = nowMs ?? Date.now();
  // SWR 宽限 = 一个内容 TTL（无新增开关）：过期但同 isolate 在窗口内返回旧值 + 单飞后台刷新。
  const fillCapacityFresh = async (): Promise<CapacityOffer> => {
    const apiHit = await readCapacityFromCacheApi(keys, ttlMs, businessNow, highWatermarkMs, observe);
    if (apiHit) {
      memo.set(keys.memoKey, apiHit);
      emitCapacityHit(env, "cache", onSource);
      return apiHit.value;
    }
    const kvHit = await readCapacityFromKv(env, keys, ttlMs, businessNow, highWatermarkMs, defer, observe);
    if (kvHit) {
      emitCapacityHit(env, "kv", onSource);
      return kvHit.value;
    }
    const value = await fillCapacitySingleflight(env, db, offerId, keys, nowMs, defer, observe);
    onSource?.("d1");
    recordCap(env, "miss", "d1");
    return value;
  };
  const memoRead = readCapacityFromMemo(keys, ttlMs, ttlMs, businessNow, highWatermarkMs, observe);
  if (memoRead) {
    emitCapacityHit(env, "memo", onSource);
    if (memoRead.state === "stale") scheduleSwrRefresh(memoSwrRefreshInFlight, keys.memoKey, fillCapacityFresh, defer);
    return memoRead.entry.value;
  }
  return fillCapacityFresh();
}
