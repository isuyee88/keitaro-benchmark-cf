// routes/slo.ts —— #1196 SLO/错误预算只读端点（受 /api/admin/* requireAdmin 全局守卫保护）。
// GET /api/admin/slo → 读当前 24h 窗口的 302 P95 / 缓存命中率 / Rollup 新鲜度，
// 与 env 阈值（SLO_CLICK_P95_MS / SLO_CACHE_HIT_PCT / SLO_ROLLUP_FRESHNESS_MS）比较，
// 输出每项 {ok, current, target, breached} 与错误预算余额。只读，不改业务逻辑、不新增采样。
import { Hono } from "hono";

import type { Env } from "../types";
import { sloCacheHitPct, sloClickP95Ms, sloRollupFreshnessMs } from "../lib/env-tuning";
import { SLO_WINDOW_MS, evaluateSlo, query302P95Ms, queryCacheHitSlo, queryRollupFreshnessMs } from "../lib/slo";

export const sloRouter = new Hono<{ Bindings: Env }>();

sloRouter.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const env = c.env as Env;
  const windowMs = SLO_WINDOW_MS;
  const nowMs = Date.now();

  const [p95, cacheHit, rollup] = await Promise.all([
    query302P95Ms(env, windowMs, nowMs),
    queryCacheHitSlo(env, windowMs, nowMs),
    queryRollupFreshnessMs(env, nowMs),
  ]);

  const items = [
    evaluateSlo({
      id: "click_p95_ms",
      label: "302 P95 latency",
      unit: "ms",
      current: p95.p95,
      target: sloClickP95Ms(env),
      direction: "upper",
    }),
    evaluateSlo({
      id: "cache_hit_pct",
      label: "Cache hit rate",
      unit: "%",
      current: cacheHit.hitPct,
      target: sloCacheHitPct(env),
      direction: "lower",
    }),
    evaluateSlo({
      id: "rollup_freshness_ms",
      label: "Rollup freshness age",
      unit: "ms",
      current: rollup.ageMs,
      target: sloRollupFreshnessMs(env),
      direction: "upper",
    }),
  ];

  return c.json({
    ok: true,
    collectedAt: new Date(nowMs).toISOString(),
    windowMs,
    slis: items,
    summary: {
      total: items.length,
      ok: items.filter((i) => i.ok).length,
      breached: items.filter((i) => i.breached).length,
      noData: items.filter((i) => i.status === "no-data").length,
    },
  });
});
