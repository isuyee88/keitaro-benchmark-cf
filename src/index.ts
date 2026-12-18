// src/index.ts：Worker 装配入口（把路由 app 导出为 CF Worker 默认 fetch 处理器）。
// 保持极薄：只做装配，不放业务逻辑。
import { app } from "./app";
import { scheduled } from "./cron";
import { handlePlacementTelemetryQueue } from "./lib/placement-telemetry";
import { UniqueShard } from "./durable/UniqueShard";
import { ClickContextShard } from "./durable/ClickContextShard";
import { GlobalUniqueShard } from "./durable/GlobalUniqueShard";
import { IpdbSnapshot } from "./entrypoints/ipdb-snapshot";

export default {
  fetch: app.fetch,
  scheduled,
  queue: handlePlacementTelemetryQueue,
};

// DO 类必须在入口导出（wrangler 要求），供 UNIQUE_DO / CLICK_CONTEXT_DO / GLOBAL_UNIQUE_DO binding 实例化。
// IpdbSnapshot：Workers Caching 扁平 IP 快照入口（per-entrypoint cache；default 入口禁用缓存）。
export { UniqueShard, ClickContextShard, GlobalUniqueShard, IpdbSnapshot };

// dev 辅助：wrangler dev 下打印注册路由（仅本地开发可见）。
// 仅 DEV=true 时打印；生产构建 DEV=false 也属于 boolean，不能只检查类型。
// #719 P1：动态 import 而非顶层静态导入——避免 hono/dev 调试代码被打包进生产 bundle。
if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true) {
  void import("hono/dev").then(({ showRoutes }) => showRoutes(app));
}
