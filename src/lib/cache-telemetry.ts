export const CACHE_LAYERS = ["live-config", "offer-capacity", "ipdb", "kv-store", "report"] as const;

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

export interface CacheTelemetrySnapshot {
  layers: Record<CacheLayer, CacheLayerSnapshot>;
  totalHits: number;
  totalMisses: number;
  totalBypasses: number;
  overallHitRate: number | null;
  targetHitRate: number;
}

interface MutableLayerCounters {
  hits: number;
  misses: number;
  bypasses: number;
  sources: Record<string, number>;
}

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
    "live-config": createEmptyCounters(),
    "offer-capacity": createEmptyCounters(),
    ipdb: createEmptyCounters(),
    "kv-store": createEmptyCounters(),
    report: createEmptyCounters(),
  };
}

let registry: Record<CacheLayer, MutableLayerCounters> = createRegistry();

function computeHitRate(hits: number, misses: number): number | null {
  const total = hits + misses;
  return total === 0 ? null : hits / total;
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

  return {
    layers,
    totalHits,
    totalMisses,
    totalBypasses,
    overallHitRate: computeHitRate(totalHits, totalMisses),
    targetHitRate: TARGET_CACHE_HIT_RATE,
  };
}

export function resetCacheTelemetry(): void {
  registry = createRegistry();
}
