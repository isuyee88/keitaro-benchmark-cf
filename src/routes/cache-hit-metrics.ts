// routes/cache-hit-metrics.ts —— #933 缓存命中率当前快照（管理端，只读）。
// 诚实边界：`getCacheTelemetrySnapshot()` 是**本 isolate 进程内**计数（重启即清零，不跨 colo 聚合），
// 提供「当前可观测」的命中率与来源层。持久的按小时 AE 聚合曲线是 #933 的下一步（见 docs/cache-hit-rate.md）。
// 鉴权由 app.ts 对 /api/admin/* 的全局守卫承担（无 token → 401）。
import { Hono } from "hono";

import type { Env } from "../types";
import { getCacheTelemetrySnapshot } from "../lib/cache-telemetry";

export const cacheHitMetrics = new Hono<{ Bindings: Env }>();

cacheHitMetrics.get("/", (c) => {
  const snapshot = getCacheTelemetrySnapshot();
  // 计算冷启动豁免口径：仅当本 isolate 采样时段内 total( hit+miss )>0 才给整体命中率；否则 null。
  return c.json({
    collectedAt: new Date().toISOString(),
    // 本 isolate 生命周期内统计；isolate 冷启动重置，勿与生产多 colo 累加直接比较。
    scope: "isolate-lifetime",
    ...snapshot,
  });
});
