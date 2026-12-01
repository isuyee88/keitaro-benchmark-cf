import { showRoutes } from "hono/dev";

// src/index.ts：Worker 装配入口（把路由 app 导出为 CF Worker 默认 fetch 处理器）。
// 保持极薄：只做装配，不放业务逻辑。
import { app } from "./app";
import { scheduled } from "./cron";
import { UniqueShard } from "./durable/UniqueShard";
import { ClickContextShard } from "./durable/ClickContextShard";
import { GlobalUniqueShard } from "./durable/GlobalUniqueShard";

export default {
  fetch: app.fetch,
  scheduled,
};

// DO 类必须在入口导出（wrangler 要求），供 UNIQUE_DO / CLICK_CONTEXT_DO / GLOBAL_UNIQUE_DO binding 实例化。
export { UniqueShard, ClickContextShard, GlobalUniqueShard };
export { CachedClickConfig } from "./cached-click-config";

// dev 辅助：wrangler dev 下打印注册路由（仅本地开发可见）。
// 仅 DEV=true 时打印；生产构建 DEV=false 也属于 boolean，不能只检查类型。
if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true) {
  showRoutes(app);
}
