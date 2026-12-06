// cache-hit-metrics.test.ts —— #933 缓存命中率端点：返回本 isolate 快照（命中/未命中/来源层/整体命中率）。
import { beforeEach, describe, expect, it } from "vitest";
import { cacheHitMetrics } from "./cache-hit-metrics";
import { recordCacheOutcome, resetCacheTelemetry } from "../lib/cache-telemetry";

describe("GET /api/admin/metrics/cache-hit", () => {
  beforeEach(() => resetCacheTelemetry());

  it("空状态：命中率为 null（采样不足，冷启动豁免口径）", async () => {
    const res = await cacheHitMetrics.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.scope).toBe("isolate-lifetime");
    expect(body.collectedAt).toBeTypeOf("string");
    expect(body.overallHitRate).toBeNull();
    expect(body.layers["offer-capacity"].hitRate).toBeNull();
    // 无 ANALYTICS_SQL → AE 持久化未查询 → persisted=null（不阻断读）
    expect(body.persisted).toBeNull();
  });

  it("记录若干命中/未命中后按源码聚合", async () => {
    recordCacheOutcome("offer-capacity", "hit", "memo");
    recordCacheOutcome("offer-capacity", "hit", "memo");
    recordCacheOutcome("offer-capacity", "miss", "d1");
    recordCacheOutcome("live-config", "hit", "kv");

    const res = await cacheHitMetrics.request("/");
    const body = (await res.json()) as any;
    const cap = body.layers["offer-capacity"];
    expect(cap.hits).toBe(2);
    expect(cap.misses).toBe(1);
    expect(cap.hitRate).toBeCloseTo(2 / 3);
    expect(cap.sources).toEqual({ memo: 2, d1: 1 });
    expect(body.totalMisses).toBe(1);
  });
});
