// routes/cache-hit-metrics.ts —— #933 缓存命中率（管理端，只读）。
// 两层口径：
//   - `snapshot`：本 isolate 进程内计数（重启即清零，不跨 colo），提供「当前可观测」实时命中率与来源层。
//   - `persisted`：读 CACHE_AE 的跨 isolate/colo 24h 聚合（生产级，冷启动豁免：无 hit+miss 时 hitRate=null）；
//     AE 不可用/超时 → null（不阻断读取）。
// 鉴权由 app.ts 对 /api/admin/* 的全局守卫承担（无 token → 401）。
import { Hono } from "hono";

import type { Env } from "../types";
import { getCacheTelemetrySnapshot } from "../lib/cache-telemetry";
import { queryCacheHitRatePersisted } from "../lib/cache-hitrate-query";
import { queryD7ZeroPersisted } from "../lib/cache-hitrate-query";

export const cacheHitMetrics = new Hono<{ Bindings: Env }>();

cacheHitMetrics.get("/", async (c) => {
  const snapshot = getCacheTelemetrySnapshot();
  const persisted = await queryCacheHitRatePersisted((c.env ?? {}) as Env, 24 * 3600_000);
  const d7Zero = await queryD7ZeroPersisted((c.env ?? {}) as Env, 24 * 3600_000);
  return c.json({
    collectedAt: new Date().toISOString(),
    // 本 isolate 生命周期内统计；isolate 冷启动重置，勿与生产多 colo 累加直接比较。
    scope: "isolate-lifetime",
    ...snapshot,
    // 生产级：读 CACHE_AE 的 24h 持久化聚合（跨 isolate/colo）；null=暂无数据或 AE 不可用。
    persisted,
    // #1091-AE：d7 判别信号（bridgeTimeMs 缺失 vs 0、memo 占比），跨 isolate/colo 24h；null=暂无数据。
    d7Zero,
  });
});
