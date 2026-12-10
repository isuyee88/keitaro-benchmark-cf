// capacity-cache-writeback.ts —— #932 方案 A（转化触顶/恢复跃迁主动失效 + 完整快照写回）：
//
// 根因（见 docs/evidence/2026-12-07-capacity-propagation.md）：
// 1) 读路径 offer-capacity-cache.ts 顺序为 isolate memo → Cache API → KV → D1，
//    旧实现写回不 bump offerEpoch，其它 isolate / 其它 colo 在 TTL（60 分钟）内持续命中旧值；
// 2) 旧实现写回载荷 `{total_used, day_used, exhausted, version}` 与读路径 `isCapacityOffer()` 不匹配，
//    命中时被判非法并退回 D1。
//
// 新契约：
// - buildCapacityWritebackFromDb 解析该 Offer 的「完整可服务 CapacityOffer 快照」（含替代链解析），
//   同时带出当前 Offer 自身是否 exhausted，供跃迁检测使用。
// - writeCapacityCache：
//   - 若发生 `exhausted` 跃迁（false→true 或 true→false）：生成新 offerEpoch →
//     **先**把完整快照写入新 epoch 的 KV 键与本 colo Cache API + 本 isolate memo →
//     **再** commitOfferEpoch 切换全局 epoch（其他 colo 在 ≤1.5s epoch memo 过期后读到新 epoch，
//     直接命中新 KV 键，零 D1 回源惊群）。
//   - 若未发生跃迁（例如 1/100 → 2/100 仍未满，或已满后的重复转化）：不 bump epoch（省 KV 写），
//     直接以正确形状覆写当前键，避免无效 bump 风暴。
import type { D1Database } from "@cloudflare/workers-types";
import { queryOne } from "../infra/db";
import { offerCapacityDay, resolveCapacityOffer } from "./offer-capacity";
import { capacityCacheTtlMs, primeCapacityMemo, type CapacityOffer } from "./offer-capacity-cache";
import {
  commitOfferEpoch,
  readLiveConfigVersion,
  readOfferEpoch,
  capacityCacheKey,
  liveConfigCacheTtlSeconds,
} from "./live-config-cache";
import { liveConfigApiCache } from "./livecfg-cache-store";
import type { Env } from "../types";

/** 转化后最新容量写回载荷：包含完整可服务 CapacityOffer（与读路径 isCapacityOffer 形状完全一致）。 */
export interface CapacityWriteback {
  total_used: number;
  day_used: number;
  /** 该 Offer 自身是否已达限额（用于判断 exhausted 跃迁）。 */
  exhausted: boolean;
  /** 经 resolveCapacityOffer 解析后的完整可服务目标（可能为自身、替代 Offer 或 null）。 */
  resolved: CapacityOffer;
  /** #1187 D1 F3 超发打点：该 Offer 自身的日/总上限与时区民事日（build 时带出，写回层无需再查）。 */
  day_cap: number | null;
  total_cap: number | null;
  local_date: string;
}

/** #1187 D1 F3：容量超发 AE 打点的独立索引命名空间（与既有 __cache 命中率聚合隔离）。 */
const CAP_OVERFLOW_INDEX = "__capacity";

/**
 * #1187 D1 F3：非阻塞写「容量超发（触顶到达）」AE 点。当一个转化使 Offer 处于/进入 exhausted 态
 * （点击超发、打满后被拒的到达）时记录关键计数：offer 维度 + 时间桶（Offer 时区民事日）+
 * 命中窗口（日内 used/limit 与总量 used/limit）。复用 CACHE_AE 数据集。
 * 遥测纪律与 cache-telemetry-ae.ts 一致：**绝不抛出/绝不得 await**，AE 缺失/写失败一律静默。
 */
function recordCapacityOverflow(env: Env, offerId: string, snap: CapacityWriteback): void {
  const ae = (env as { CACHE_AE?: AnalyticsEngineDataset }).CACHE_AE;
  if (!ae || typeof ae.writeDataPoint !== "function") return;
  try {
    ae.writeDataPoint({
      indexes: [CAP_OVERFLOW_INDEX, "offer-capacity-overflow"],
      doubles: [Date.now()], // 时间分桶由 at（UTC 小时）派生
      blobs: [
        offerId,
        snap.local_date,
        String(snap.day_used),
        snap.day_cap === null ? "" : String(snap.day_cap),
        String(snap.total_used),
        snap.total_cap === null ? "" : String(snap.total_cap),
      ],
    });
  } catch {
    /* 遥测失败静默：容量超发打点绝不破坏转化写回路径。 */
  }
}

interface CapacityKvLike {
  get?: (k: string) => Promise<string | null>;
  put?: (k: string, v: string, o?: unknown) => Promise<void>;
}

const capacityKv = (env: Env): CapacityKvLike | null =>
  (env as { DOMAIN_CONFIG_CACHE?: CapacityKvLike }).DOMAIN_CONFIG_CACHE ?? null;

/** Cache API 的容量键 URL（与 offer-capacity-cache 读路径同 base/路径/epoch 口径）。 */
function capacityApiUrl(version: string, offerEpoch: string | null, offerId: string, base: string): string {
  return offerEpoch
    ? `${base}/__livecfg/v2/${version}/cap/${offerEpoch}/${offerId}`
    : `${base}/__livecfg/v2/${version}/cap/${offerId}`;
}

function scopedKvKey(version: string, offerEpoch: string | null, offerId: string): string {
  return offerEpoch ? `livecfg:v2:${version}:cap:${offerEpoch}:${offerId}` : capacityCacheKey(version, offerId);
}

/** 从现有 KV 快照推断该 Offer 上一次已知的 exhausted 状态（用于「跃迁只 bump 一次」判定）。 */
function inferPriorExhausted(raw: string | null | undefined, offerId: string): boolean | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { value?: CapacityOffer };
    if (!parsed || typeof parsed !== "object" || !("value" in parsed)) return null;
    if (parsed.value === null) return true;
    if (typeof parsed.value !== "object") return null;
    if (parsed.value.offerId !== offerId) return true;
    return Boolean(parsed.value.capacity?.exhausted);
  } catch {
    return null;
  }
}

async function readPriorExhausted(kv: CapacityKvLike | null, key: string, offerId: string): Promise<boolean | null> {
  if (!kv?.get) return null;
  try {
    return inferPriorExhausted(await kv.get(key), offerId);
  } catch {
    return null;
  }
}

async function putKvSnapshot(kv: CapacityKvLike | null, key: string, value: string, ttlMs: number): Promise<boolean> {
  if (!kv?.put) return false;
  try {
    await kv.put(key, value, { expirationTtl: Math.max(60, Math.ceil(ttlMs / 1000)) });
    return true;
  } catch {
    return false;
  }
}

async function putApiSnapshot(url: string, value: string, maxAgeSeconds: number): Promise<void> {
  const cache = liveConfigApiCache();
  if (!cache) return;
  try {
    const c = await cache;
    await c.put(url, new Response(value, { headers: { "cache-control": `max-age=${maxAgeSeconds}` } }));
  } catch {
    /* Cache API 写失败不影响主路径 */
  }
}

function resolveCacheBase(env: Env, cacheBase?: string): string {
  if (cacheBase) return cacheBase;
  return env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : "https://livecfg.internal";
}

/**
 * 转化 batch 提交后调用：用完整 CapacityOffer 写回容量缓存。
 * 当 exhausted 发生跃迁（或首次触顶且无旧缓存记录）时，采用「先写新 epoch KV → 再 commitOfferEpoch」
 * 保证全网 ≤1.5s 生效且不引发 D1 回源惊群。
 */
export async function writeCapacityCache(
  env: Env,
  offerId: string,
  snapshot: CapacityWriteback,
  cacheBase?: string,
): Promise<{ bumped: boolean; epoch: string | null }> {
  if (!offerId) return { bumped: false, epoch: null };
  const [version, currentEpoch] = await Promise.all([readLiveConfigVersion(env), readOfferEpoch(env, offerId)]);
  if (version === null) return { bumped: false, epoch: null };
  // #1187 D1 F3：容量超发（触顶到达）非阻塞 AE 打点，独立于 bump 判定（telemetry 不参与跃迁决策）。
  if (snapshot.exhausted) recordCapacityOverflow(env, offerId, snapshot);

  const kv = capacityKv(env);
  const priorExhausted = await readPriorExhausted(kv, scopedKvKey(version, currentEpoch, offerId), offerId);
  const shouldBump = priorExhausted !== null ? priorExhausted !== snapshot.exhausted : snapshot.exhausted;

  const targetEpoch = shouldBump ? crypto.randomUUID() : currentEpoch;
  const entry = { at: Date.now(), value: snapshot.resolved };
  const serialized = JSON.stringify(entry);

  // 1) 先写 KV（必须 await 完成，确保其他 colo 看到新 epoch 时新键已可读，避免 D1 惊群）。
  const kvWrote = await putKvSnapshot(
    kv,
    scopedKvKey(version, targetEpoch, offerId),
    serialized,
    capacityCacheTtlMs(env),
  );

  // 2) 若需要跃迁且 KV 写入成功：提交新 epoch 并记录结构化日志。
  const bumped = shouldBump && kvWrote && targetEpoch ? await commitOfferEpoch(env, offerId, targetEpoch) : false;
  if (bumped) {
    console.log(
      JSON.stringify({
        event: "offer_capacity_epoch_bumped",
        offerId,
        exhausted: snapshot.exhausted,
        priorExhausted,
        resolvedOfferId: snapshot.resolved?.offerId ?? null,
        totalUsed: snapshot.total_used,
        dayUsed: snapshot.day_used,
      }),
    );
  }

  // 3) 写入本 isolate memo 与本 colo Cache API（使用最终生效的 epoch）。
  const finalEpoch = bumped ? targetEpoch : currentEpoch;
  primeCapacityMemo(version, finalEpoch, offerId, entry);
  const apiUrl = capacityApiUrl(version, finalEpoch, offerId, resolveCacheBase(env, cacheBase));
  await putApiSnapshot(apiUrl, serialized, Math.max(60, liveConfigCacheTtlSeconds(env)));
  return { bumped, epoch: finalEpoch };
}

/** 帮助调用方构建完整容量写回快照（与 resolveCapacityOffer 同口径，支持替代链与时区日界）。 */
export async function buildCapacityWritebackFromDb(
  db: D1Database,
  offerId: string,
  _rec: { createdAt?: string },
  nowMs = Date.now(),
): Promise<CapacityWriteback | null> {
  const row = await queryOne<{
    conversion_cap_enabled: number | null;
    daily_cap: number | null;
    total_cap: number | null;
    conversion_timezone: string | null;
    total_used: number | null;
    day_key: string | null;
    day_used: number | null;
  }>(
    db,
    `SELECT o.conversion_cap_enabled, o.daily_cap, o.total_cap, o.conversion_timezone,
            c.total_used, c.day_key, c.day_used
     FROM offers o LEFT JOIN offer_capacity_counters c ON c.offer_id = CAST(o.id AS TEXT)
     WHERE o.id = ? AND o.archived_at IS NULL`,
    [offerId],
  );
  if (!row || row.conversion_cap_enabled !== 1) return null;

  const localDate = offerCapacityDay(row.conversion_timezone || "UTC", nowMs).localDate;
  const totalUsed = row.total_used ?? 0;
  const dayUsed = row.day_key === localDate ? (row.day_used ?? 0) : 0;
  const daily = row.daily_cap ?? null;
  const total = row.total_cap ?? null;
  const exhausted = (total !== null && totalUsed >= total) || (daily !== null && dayUsed >= daily);
  const resolved = await resolveCapacityOffer(db, offerId, nowMs);
  return {
    total_used: totalUsed,
    day_used: dayUsed,
    exhausted,
    resolved,
    day_cap: daily,
    total_cap: total,
    local_date: localDate,
  };
}
