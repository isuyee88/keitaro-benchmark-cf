// routes/slo.test.ts —— #1196 GET /api/admin/slo：鉴权、AE/D1 读取、env 阈值、判定形状。
import { describe, it, expect, vi, beforeAll } from "vitest";

import { app } from "../app";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { signJwt } from "../lib/jwt";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

function analyticsQuery() {
  return vi.fn(({ query }: { query: string }) => {
    if (query.includes("quantileExactWeighted")) {
      // 302 P95（CLICK_AE d7）：403ms > 默认阈值 200ms → breached
      return { data: [{ p95: "403", total: "1000" }] };
    }
    if (query.includes("__cache")) {
      // 缓存命中率（CACHE_AE）：99.7% ≥ 99.5% → ok
      return { data: [{ total: "1000", hits: "997", misses: "3", missD1: "1", missCache: "1", missKv: "1" }] };
    }
    return { data: [] };
  });
}

describe("GET /api/admin/slo", () => {
  it("匿名 → 401（requireAdmin 守卫）", async () => {
    const db = await createTestD1();
    const r = await app.request("/api/admin/slo", {}, {
      ADMIN_JWT_SECRET: SECRET,
      DB: db,
      ANALYTICS_SQL: { query: vi.fn() },
    } as any);
    expect(r.status).toBe(401);
  });

  it("默认阈值：P95 breached、cache ok、rollup no-data，输出 {ok,current,target,breached}+budget", async () => {
    const db = await createTestD1();
    const query = analyticsQuery();
    const env = { ADMIN_JWT_SECRET: SECRET, DB: db, ANALYTICS_SQL: { query }, ENVIRONMENT: "production" } as any;
    const r = await app.request("/api/admin/slo", AUTH, env);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = (await r.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.windowMs).toBe(24 * 3600_000);

    const byId = new Map((body.slis as any[]).map((s) => [s.id, s]));
    expect(body.slis).toHaveLength(3);

    const p95 = byId.get("click_p95_ms");
    expect(p95.current).toBe(403);
    expect(p95.target).toBe(200);
    expect(p95.status).toBe("breached");
    expect(p95.breached).toBe(true);
    expect(p95.errorBudget.balance).toBeLessThan(0);

    const cacheHit = byId.get("cache_hit_pct");
    expect(cacheHit.current).toBe(99.7);
    expect(cacheHit.target).toBe(99.5);
    expect(cacheHit.status).toBe("ok");
    expect(cacheHit.breached).toBe(false);
    expect(cacheHit.errorBudget.balance).toBeCloseTo(0.4);

    const rollup = byId.get("rollup_freshness_ms");
    expect(rollup.current).toBeNull();
    expect(rollup.status).toBe("no-data");
    expect(rollup.errorBudget.balance).toBeNull();

    expect(body.summary).toMatchObject({ total: 3, ok: 1, breached: 1, noData: 1 });
  });

  it("env 阈值可调：提升 P95 阈值 → 不再 breached", async () => {
    const db = await createTestD1();
    const query = analyticsQuery();
    const env = {
      ADMIN_JWT_SECRET: SECRET,
      DB: db,
      ANALYTICS_SQL: { query },
      ENVIRONMENT: "production",
      SLO_CLICK_P95_MS: "500",
      SLO_CACHE_HIT_PCT: "99.8",
    } as any;
    const r = await app.request("/api/admin/slo", AUTH, env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    const byId = new Map((body.slis as any[]).map((s) => [s.id, s]));
    expect(byId.get("click_p95_ms").target).toBe(500);
    expect(byId.get("click_p95_ms").status).toBe("ok");
    // 命中率目标抬到 99.8 > 当前 99.7 → breached
    expect(byId.get("cache_hit_pct").target).toBe(99.8);
    expect(byId.get("cache_hit_pct").status).toBe("breached");
  });
});
