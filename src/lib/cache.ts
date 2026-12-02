// cache.ts —— 分层缓存策略单一真源（PERF1）。
// L1 浏览器（Cache-Control max-age）→ L2 Cloudflare 边缘（s-maxage，配合 Workers Caching / Tiered Cache）
// → L3 应用缓存（报表结果走 Cache API edge-cache.ts；DOMAIN_CONFIG_CACHE / LANDING_PAGE_CACHE 走 KV）→ L4 AE / D1 源站。
// 改 TTL 必须同步 docs/perf-ssr-plan.md §6.1 的矩阵；实时/鉴权路径一律 no-store。
import type { Context } from "hono";

import type { Env } from "../types";

export type AppContext = Context<{ Bindings: Env }>;

/** 单位：秒。数值选择依据见 docs/perf-ssr-plan.md §6.1。 */
export const CACHE_TTL = {
  /** 带内容哈希的静态资源：一年 + immutable（public/_headers 同值）。 */
  staticAsset: 31_556_952,
  /** 管理报表 HTTP no-store；内部聚合 KV 120s。 */
  reportKv: 120,
  /** 管理汇总 HTTP no-store；内部 KV 60s。 */
  statsKv: 60,
  /** M5 范围报表：含今天 → AE 实时段，KV 5 分钟（用户定锚）；纯历史 → D1，KV 1h。 */
  rangeKv: 300,
  rangeHistoricalKv: 3600,
  // Runtime configuration is a persistent published snapshot, not an expiring cache.
  // CRUD refreshes it; runtime-snapshot-repair restores missing entries in bounded Cron pages.
} as const;

/** 实时/鉴权路径：任何一层都不得缓存。 */
export function noStore(c: AppContext): void {
  c.header("Cache-Control", "no-store");
}

/** 兜底中间件用：路由已显式声明策略时不覆盖。 */
export function noStoreIfAbsent(c: { res: { headers: Headers } }): void {
  if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
}
