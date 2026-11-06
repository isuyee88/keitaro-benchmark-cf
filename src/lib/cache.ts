// cache.ts —— 分层缓存策略单一真源（PERF1）。
// L1 浏览器（Cache-Control max-age）→ L2 Cloudflare 边缘（s-maxage，配合 Workers Caching / Tiered Cache）
// → L3 KV（AE_STATS_CACHE / DOMAIN_CONFIG_CACHE / LANDING_PAGE_CACHE）→ L4 AE / D1 源站。
// 改 TTL 必须同步 docs/perf-ssr-plan.md §6.1 的矩阵；实时/鉴权路径一律 no-store。
import type { Context } from "hono";

import type { Env } from "../types";

export type AppContext = Context<{ Bindings: Env }>;

/** 单位：秒。数值选择依据见 docs/perf-ssr-plan.md §6.1。 */
export const CACHE_TTL = {
  /** 带内容哈希的静态资源：一年 + immutable（public/_headers 同值）。 */
  staticAsset: 31_556_952,
  /** 报表聚合：浏览器 30s / 边缘 60s（KV 120s 是最内层容忍度）。 */
  reportBrowser: 30,
  reportEdge: 60,
  reportKv: 120,
  /** 汇总卡：比报表更强调及时性，浏览器 15s / 边缘 30s / KV 60s。 */
  statsBrowser: 15,
  statsEdge: 30,
  statsKv: 60,
  /** M5 范围报表：含今天 → AE 实时段，KV 5 分钟（用户定锚）；纯历史 → D1，KV 1h。 */
  rangeKv: 300,
  rangeHistoricalKv: 3600,
  /** offer 配置（点击热路径读）：不常更新，1h；CRUD 写穿立即刷新。 */
  offerConfigKv: 3600,
  /** campaign 点击配置（默认 source）：同 offer 口径，1h；CRUD 写穿。 */
  campaignConfigKv: 3600,
  /** 落地页 HTML：低频变更，10min（当前无读取路由，预留）。 */
  landingKv: 600,
  /** 运行时设置快照：设置 GET/PUT 写穿，点击热路径只读；5min 后未刷新则回落默认值。 */
  settingsRuntimeKv: 300,
} as const;

/** 可公开聚合读：浏览器短缓存 + 边缘短缓存；源站 KV 负责合并回源。 */
export function publicCache(
  c: AppContext,
  browserMaxAge: number,
  edgeMaxAge: number,
  staleWhileRevalidate = browserMaxAge,
): void {
  c.header(
    "Cache-Control",
    `public, max-age=${browserMaxAge}, s-maxage=${edgeMaxAge}, stale-while-revalidate=${staleWhileRevalidate}`,
  );
}

/** 实时/鉴权路径：任何一层都不得缓存。 */
export function noStore(c: AppContext): void {
  c.header("Cache-Control", "no-store");
}

/** 兜底中间件用：路由已显式声明策略时不覆盖。 */
export function noStoreIfAbsent(c: AppContext): void {
  if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
}
