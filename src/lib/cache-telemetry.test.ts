import { beforeEach, describe, expect, it } from "vitest";
import {
  CACHE_LAYERS,
  TARGET_CACHE_HIT_RATE,
  getCacheTelemetrySnapshot,
  recordCacheOutcome,
  resetCacheTelemetry,
} from "./cache-telemetry";

describe("cache-telemetry", () => {
  beforeEach(() => {
    resetCacheTelemetry();
  });

  it("returns zeroed counters and null hitRate when no samples exist", () => {
    const snapshot = getCacheTelemetrySnapshot();

    expect(snapshot.totalHits).toBe(0);
    expect(snapshot.totalMisses).toBe(0);
    expect(snapshot.totalBypasses).toBe(0);
    expect(snapshot.overallHitRate).toBeNull();
    expect(snapshot.targetHitRate).toBe(0.95);
    expect(TARGET_CACHE_HIT_RATE).toBe(0.95);
    expect(snapshot.recentHours).toEqual([]);

    for (const layer of CACHE_LAYERS) {
      expect(snapshot.layers[layer]).toEqual({
        hits: 0,
        misses: 0,
        bypasses: 0,
        hitRate: null,
        sources: {},
      });
    }
  });

  it("records hit, miss, and bypass outcomes per layer and computes hitRate", () => {
    recordCacheOutcome("live-config", "hit");
    recordCacheOutcome("live-config", "hit");
    recordCacheOutcome("live-config", "hit");
    recordCacheOutcome("live-config", "miss");
    recordCacheOutcome("live-config", "bypass");

    recordCacheOutcome("offer-capacity", "hit");
    recordCacheOutcome("offer-capacity", "miss");

    const snapshot = getCacheTelemetrySnapshot();

    expect(snapshot.layers["live-config"]).toEqual({
      hits: 3,
      misses: 1,
      bypasses: 1,
      hitRate: 0.75,
      sources: {},
    });

    expect(snapshot.layers["offer-capacity"]).toEqual({
      hits: 1,
      misses: 1,
      bypasses: 0,
      hitRate: 0.5,
      sources: {},
    });

    expect(snapshot.layers.ipdb.hitRate).toBeNull();
    expect(snapshot.totalHits).toBe(4);
    expect(snapshot.totalMisses).toBe(2);
    expect(snapshot.totalBypasses).toBe(1);
    expect(snapshot.overallHitRate).toBeCloseTo(4 / 6, 10);
  });

  it("excludes bypasses from hitRate denominator and keeps hitRate null when only bypasses are recorded", () => {
    recordCacheOutcome("report", "bypass", "d1");
    recordCacheOutcome("report", "bypass", "d1");

    const snapshot = getCacheTelemetrySnapshot();

    expect(snapshot.layers.report).toEqual({
      hits: 0,
      misses: 0,
      bypasses: 2,
      hitRate: null,
      sources: { d1: 2 },
    });
    expect(snapshot.totalHits).toBe(0);
    expect(snapshot.totalMisses).toBe(0);
    expect(snapshot.totalBypasses).toBe(2);
    expect(snapshot.overallHitRate).toBeNull();
  });

  it("tracks source breakdowns per layer and ignores empty source strings", () => {
    recordCacheOutcome("ipdb", "hit", "memo");
    recordCacheOutcome("ipdb", "hit", "memo");
    recordCacheOutcome("ipdb", "hit", "cache");
    recordCacheOutcome("ipdb", "miss", "kv");
    recordCacheOutcome("ipdb", "hit", "");
    recordCacheOutcome("ipdb", "hit");

    recordCacheOutcome("kv-store", "hit", "kv");
    recordCacheOutcome("kv-store", "miss", "d1");

    const snapshot = getCacheTelemetrySnapshot();

    expect(snapshot.layers.ipdb).toEqual({
      hits: 5,
      misses: 1,
      bypasses: 0,
      hitRate: 5 / 6,
      sources: {
        memo: 2,
        cache: 1,
        kv: 1,
      },
    });

    expect(snapshot.layers["kv-store"]).toEqual({
      hits: 1,
      misses: 1,
      bypasses: 0,
      hitRate: 0.5,
      sources: {
        kv: 1,
        d1: 1,
      },
    });
  });

  it("returns isolated snapshots so external mutations do not corrupt registry state", () => {
    recordCacheOutcome("live-config", "hit", "memo");

    const first = getCacheTelemetrySnapshot();
    first.layers["live-config"].hits = 999;
    first.layers["live-config"].sources.memo = 999;

    const second = getCacheTelemetrySnapshot();
    expect(second.layers["live-config"].hits).toBe(1);
    expect(second.layers["live-config"].sources.memo).toBe(1);
  });

  it("resets all counters and sources when resetCacheTelemetry is called", () => {
    for (const layer of CACHE_LAYERS) {
      recordCacheOutcome(layer, "hit", "memo");
      recordCacheOutcome(layer, "miss", "d1");
      recordCacheOutcome(layer, "bypass", "cache");
    }

    resetCacheTelemetry();

    const snapshot = getCacheTelemetrySnapshot();
    expect(snapshot.totalHits).toBe(0);
    expect(snapshot.totalMisses).toBe(0);
    expect(snapshot.totalBypasses).toBe(0);
    expect(snapshot.overallHitRate).toBeNull();

    for (const layer of CACHE_LAYERS) {
      expect(snapshot.layers[layer]).toEqual({
        hits: 0,
        misses: 0,
        bypasses: 0,
        hitRate: null,
        sources: {},
      });
    }
  });

  it("tracks a per-hour (UTC) hit/miss curve in recentHours", () => {
    recordCacheOutcome("offer-capacity", "hit", "memo");
    recordCacheOutcome("offer-capacity", "hit", "memo");
    recordCacheOutcome("offer-capacity", "miss", "d1");

    const snap = getCacheTelemetrySnapshot();
    expect(snap.recentHours.length).toBeGreaterThan(0);
    const latest = snap.recentHours[snap.recentHours.length - 1];
    expect(latest.hits).toBe(2);
    expect(latest.misses).toBe(1);
    expect(latest.hitRate).toBeCloseTo(2 / 3);
    expect(latest.hour).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/);

    // bypass 不计入 hitRate 分母，也不产生小时桶
    resetCacheTelemetry();
    recordCacheOutcome("report", "bypass", "d1");
    expect(getCacheTelemetrySnapshot().recentHours).toEqual([]);
  });
});
