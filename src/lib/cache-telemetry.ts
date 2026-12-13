export const CACHE_LAYERS = ["read-cached", "live-config", "offer-capacity", "ipdb", "kv-store", "report"] as const;

export type CacheLayer = (typeof CACHE_LAYERS)[number];

export type CacheOutcome = "hit" | "miss" | "bypass";

export const TARGET_CACHE_HIT_RATE = 0.95;

export interface CacheLayerSnapshot {
  hits: number;
  misses: number;
  bypasses: number;
  hitRate: number | null;
  sources: Record<string, number>;
}

/** 按小时（UTC）的 hit/miss 桶，供管理端画小时内命中率曲线（isolate 生命周期内）。 */
export interface CacheHourBucket {
  hour: string;
  hits: number;
  misses: number;
  hitRate: number | null;
}

export interface CacheTelemetrySnapshot {
  layers: Record<CacheLayer, CacheLayerSnapshot>;
  totalHits: number;
  totalMisses: number;
  totalBypasses: number;
  overallHitRate: number | null;
  targetHitRate: number;
  /** 最近 N 小时（UTC）的 hit/miss 曲线，升序，≤HOUR_RING_SIZE 桶。 */
  recentHours: CacheHourBucket[];
}

interface MutableLayerCounters {
  hits: number;
  misses: number;
  bypasses: number;
  sources: Record<string, number>;
}

interface MutableHourBucket {
  hits: number;
  misses: number;
}

/** 保留的小时桶数。 */
export const HOUR_RING_SIZE = 24;

function createEmptyCounters(): MutableLayerCounters {
  return {
    hits: 0,
    misses: 0,
    bypasses: 0,
    sources: Object.create(null) as Record<string, number>,
  };
}

function createRegistry(): Record<CacheLayer, MutableLayerCounters> {
  return {
    "read-cached": createEmptyCounters(),
    "live-config": createEmptyCounters(),
    "offer-capacity": createEmptyCounters(),
    ipdb: createEmptyCounters(),
    "kv-store": createEmptyCounters(),
    report: createEmptyCounters(),
  };
}

let registry: Record<CacheLayer, MutableLayerCounters> = createRegistry();
let hourRegistry = new Map<string, MutableHourBucket>();

function computeHitRate(hits: number, misses: number): number | null {
  const total = hits + misses;
  return total === 0 ? null : hits / total;
}

/** 把毫秒时刻规整为 UTC 小时键 "YYYY-MM-DDTHH:00:00.000Z"。 */
function hourKey(at: number): string {
  const d = new Date(at);
  d.setUTCMinutes(0, 0, 0);
  return `${d.toISOString().substring(0, 13)}:00:00.000Z`;
}

/** 超过 HOUR_RING_SIZE 时丢弃最老桶（ISO 键可字典序比较）。 */
function trimHourRegistry(): void {
  while (hourRegistry.size > HOUR_RING_SIZE) {
    let oldest: string | undefined;
    for (const k of hourRegistry.keys()) if (oldest === undefined || k < oldest) oldest = k;
    if (oldest !== undefined) hourRegistry.delete(oldest);
    else break;
  }
}

export function recordCacheOutcome(layer: CacheLayer, outcome: CacheOutcome, source?: string): void {
  const entry = registry[layer];
  if (!entry) return;

  if (outcome === "hit") {
    entry.hits += 1;
  } else if (outcome === "miss") {
    entry.misses += 1;
  } else {
    entry.bypasses += 1;
  }

  if (outcome === "hit" || outcome === "miss") {
    const key = hourKey(Date.now());
    let hb = hourRegistry.get(key);
    if (!hb) {
      hb = { hits: 0, misses: 0 };
      hourRegistry.set(key, hb);
      trimHourRegistry();
    }
    if (outcome === "hit") hb.hits += 1;
    else hb.misses += 1;
  }

  if (source !== undefined && source.length > 0) {
    entry.sources[source] = (entry.sources[source] ?? 0) + 1;
  }
}

export function getCacheTelemetrySnapshot(): CacheTelemetrySnapshot {
  let totalHits = 0;
  let totalMisses = 0;
  let totalBypasses = 0;

  const layers = {} as Record<CacheLayer, CacheLayerSnapshot>;

  for (const layer of CACHE_LAYERS) {
    const entry = registry[layer];
    totalHits += entry.hits;
    totalMisses += entry.misses;
    totalBypasses += entry.bypasses;

    layers[layer] = {
      hits: entry.hits,
      misses: entry.misses,
      bypasses: entry.bypasses,
      hitRate: computeHitRate(entry.hits, entry.misses),
      sources: { ...entry.sources },
    };
  }

  const recentHours: CacheHourBucket[] = [...hourRegistry.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(-HOUR_RING_SIZE)
    .map(([hour, hb]) => ({ hour, hits: hb.hits, misses: hb.misses, hitRate: computeHitRate(hb.hits, hb.misses) }));

  return {
    layers,
    totalHits,
    totalMisses,
    totalBypasses,
    overallHitRate: computeHitRate(totalHits, totalMisses),
    targetHitRate: TARGET_CACHE_HIT_RATE,
    recentHours,
  };
}

export function resetCacheTelemetry(): void {
  registry = createRegistry();
  hourRegistry = new Map<string, MutableHourBucket>();
}
