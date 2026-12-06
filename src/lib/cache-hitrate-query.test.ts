// cache-hitrate-query.test.ts —— #933 CACHE_AE 持久化命中率聚合：查询构造 + 响应解析 + 降级。
import { describe, expect, it, vi } from "vitest";
import { queryCacheHitRatePersisted } from "./cache-hitrate-query";

const baseEnv = {
  ENVIRONMENT: "production",
  ANALYTICS_SQL: { query: vi.fn() },
} as any;

describe("queryCacheHitRatePersisted", () => {
  it("无 ANALYTICS_SQL 绑定 → 返回 null（不阻断读）", async () => {
    const env = { ENVIRONMENT: "production" } as any;
    expect(await queryCacheHitRatePersisted(env, 24 * 3600_000)).toBeNull();
  });

  it("构造查询对齐 CACHE_AE 命名空间 index1='__cache' + prod dataset", async () => {
    const query = vi.fn().mockResolvedValue({ data: [{ hits: 90, misses: 10 }] });
    const env = { ...baseEnv, ANALYTICS_SQL: { query } };
    await queryCacheHitRatePersisted(env, 24 * 3600_000, Date.parse("2026-12-06T00:00:00Z"));
    const call = query.mock.calls[0][0];
    expect(call.query).toContain('FROM events.analyticsEngine."keitaro_cache_events"');
    expect(call.query).toContain("index1 = '__cache'");
    expect(call.query).toContain("blob1 IN ('hit','miss')");
    expect(call.query).toContain("blob2 = 'd1'");
    expect(call.query).toContain("blob2 = 'cache'");
    expect(call.query).toContain("blob2 = 'kv'");
    expect(call.query).toContain("timestamp >= $since AND timestamp < $until");
  });

  it("preview 环境用 preview dataset", async () => {
    const query = vi.fn().mockResolvedValue({ data: [{ hits: 1, misses: 0 }] });
    const env = { ENVIRONMENT: "preview", ANALYTICS_SQL: { query } } as any;
    await queryCacheHitRatePersisted(env, 24 * 3600_000, Date.parse("2026-12-06T00:00:00Z"));
    expect(query.mock.calls[0][0].query).toContain("keitaro_cache_events_preview");
  });

  it("解析命中/未命中并算 hitRate（90/(90+10)=0.9）", async () => {
    const env = {
      ...baseEnv,
      ANALYTICS_SQL: {
        query: vi.fn().mockResolvedValue({ data: [{ hits: 900, misses: 100, missD1: 60, missCache: 25, missKv: 10 }] }),
      },
    };
    const r = await queryCacheHitRatePersisted(env, 24 * 3600_000);
    expect(r).toMatchObject({ hits: 900, misses: 100, hitRate: 0.9 });
    expect(r?.missBySource).toEqual({ d1: 60, cache: 25, kv: 10, other: 5 });
  });

  it("无 hit+miss → hitRate=null（冷启动豁免，不当作 0）", async () => {
    const env = { ...baseEnv, ANALYTICS_SQL: { query: vi.fn().mockResolvedValue({ data: [] }) } };
    const r = await queryCacheHitRatePersisted(env, 24 * 3600_000);
    expect(r).toMatchObject({ hits: 0, misses: 0, hitRate: null });
    expect(r?.missBySource).toEqual({ d1: 0, cache: 0, kv: 0, other: 0 });
  });

  it("查询抛错/超时 → 返回 null（降级）", async () => {
    const env = { ...baseEnv, ANALYTICS_SQL: { query: vi.fn().mockRejectedValue(new Error("AE down")) } };
    expect(await queryCacheHitRatePersisted(env, 24 * 3600_000)).toBeNull();
  });
});
