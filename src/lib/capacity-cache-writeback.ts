// capacity-cache-writeback.ts —— #666-B/缓存收敛 方案 A 核心：
// 转化写 D1 容量计数后，把「最新计数 + 是否达限额」同步写回容量缓存键（write-through）。
// 这样读取只走缓存=实时 DB，命中零 D1；达限额即触发流量分流（下一 offer / landing / 动作）。
//
// 时序（你的模型）：D1 写入（原子 total_used/day_used+1）→ 本模块把新值覆写进容量缓存键
// （Cache API L1 + KV L2 + isolate memo），TTL 长且带回源时间戳 `at`=本次。
// 命中即读到最新计数；无需等 TTL 自然过期，也无需热路径冷读 D1。
import type { D1Database } from "@cloudflare/workers-types";
import { capacityCacheTtlMs } from "./offer-capacity-cache";
import {
  readLiveConfigVersion,
  readOfferEpoch,
  capacityCacheKey,
  liveConfigCacheTtlSeconds,
} from "./live-config-cache";
import { liveConfigApiCache } from "./livecfg-cache-store";
import type { Env } from "../types";

/** 转化后最新容量快照（等价 resolveCapacityOffer 的 capacity 判定所需字段）。 */
export interface CapacityWriteback {
  total_used: number;
  day_used: number;
  /** 是否已达限额（day/total 任一 ≥ cap）——由调用方按 offer 的 cap 判定后填。 */
  exhausted: boolean;
}

/** Cache API 的容量键 URL（与 offer-capacity-cache 读路径同 base/路径/epoch 口径）。 */
function capacityApiUrl(version: string, offerEpoch: string | null, offerId: string, base: string): string {
  return offerEpoch
    ? `${base}/__livecfg/v2/${version}/cap/${offerEpoch}/${offerId}`
    : `${base}/__livecfg/v2/${version}/cap/${offerId}`;
}

/**
 * 转化 batch 提交后调用：用新计数覆写容量缓存键。fire-and-forget（不 await；失败静默——下次回源填新）。
 * 与读路径（offer-capacity-cache resolveCapacityOfferCached）共用同一命名缓存与 key 口径，写回可被命中读到。
 */
export async function writeCapacityCache(
  env: Env,
  offerId: string,
  snapshot: CapacityWriteback,
  cacheBase?: string,
): Promise<void> {
  if (!offerId) return;
  const [version, offerEpoch] = await Promise.all([readLiveConfigVersion(env), readOfferEpoch(env, offerId)]);
  if (version === null) return; // 无版本 → 不写缓存（降级：读 Path 回源兜底）
  const key = offerEpoch ? `livecfg:v2:${version}:cap:${offerEpoch}:${offerId}` : capacityCacheKey(version, offerId);
  const ttlMs = capacityCacheTtlMs(env);
  const maxAgeSeconds = Math.max(60, liveConfigCacheTtlSeconds(env));
  const base = cacheBase || (env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : "https://livecfg.internal");
  // 带 `at` 时间戳 = 本次写回的时刻；Cache/KV 新鲜度由内嵌 at 判定，统一口径。
  const entry = JSON.stringify({ at: Date.now(), value: { ...snapshot, version } });

  const cache = liveConfigApiCache();
  if (cache) {
    void (async () => {
      try {
        const c = await cache;
        await c.put(
          capacityApiUrl(version, offerEpoch, offerId, base),
          new Response(entry, { headers: { "cache-control": `max-age=${maxAgeSeconds}` } }),
        );
      } catch {
        /* 写失败不影响主路径 */
      }
    })();
  }
  const kv = (env as { DOMAIN_CONFIG_CACHE?: { put(k: string, v: string, o?: unknown): Promise<void> } })
    .DOMAIN_CONFIG_CACHE;
  if (kv && typeof kv.put === "function") {
    kv.put(key, entry, { expirationTtl: Math.max(60, Math.ceil(ttlMs / 1000)) }).catch(() => {});
  }
}

/** 帮助调用方判断是否达限额（与 capacityFromUsage 同口径，但用 writeback 的新计数）。 */
export function buildCapacityWritebackFromDb(
  db: D1Database,
  offerId: string,
  _rec: { createdAt?: string },
): Promise<CapacityWriteback | null> {
  // 读回 offer 的 cap 设置 + 该 offer 最新计数器（同一读取，供判断 exhausted）。
  return db
    .prepare(
      `SELECT o.conversion_cap_enabled, o.daily_cap, o.total_cap, o.conversion_timezone,
              c.total_used, c.day_key, c.day_used
       FROM offers o LEFT JOIN offer_capacity_counters c ON c.offer_id = CAST(o.id AS TEXT)
       WHERE o.id = ? AND o.archived_at IS NULL`,
    )
    .bind(offerId)
    .first<{
      conversion_cap_enabled: number | null;
      daily_cap: number | null;
      total_cap: number | null;
      conversion_timezone: string | null;
      total_used: number | null;
      day_key: string | null;
      day_used: number | null;
    }>()
    .then((row) => {
      if (!row) return null;
      const enabled = row.conversion_cap_enabled === 1;
      const daily = row.daily_cap ?? null;
      const total = row.total_cap ?? null;
      if (!enabled) return null; // 未开 cap：无需写回（读路径 P0.5 直接非 exhausted）
      const totalUsed = row.total_used ?? 0;
      const dayUsed = row.day_used ?? 0;
      void row.conversion_timezone; // 保留：可用时区化 day 判定（当前写回用实时计数）
      const exhausted = (total !== null && totalUsed >= total) || (daily !== null && dayUsed >= daily);
      return { total_used: totalUsed, day_used: dayUsed, exhausted };
    });
}
