// host-policy.ts —— #147 Domains 运行时消费：真实 Host 入口策略（安全优先）。
// 让已存字段在「真实 Host 入口」生效，而不是仅改 app.notFound：
//   - admin_dashboard  （默认关）：仅当开启才允许在跟踪域暴露管理面板入口（显式判定，不靠隐藏前端冒充受控）。
//   - catch_not_found =1：未知路径兜底到 default_campaign_id 的 Campaign（缺失/停用/归档须回退 404 并审计）。
//   - allow_indexing  =false：输出 X-Robots-Tag: noindex + robots.txt Disallow。
//   - https_only（ssl_redirect）：http 请求 301 → https。
// 消费判定集中在 resolveHostPolicy（纯函数，无 DB），中间件按域加载 hosts 并解释该策略。

import type { Context } from "hono";
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { resolveCampaignIdByAlias } from "./campaign-alias";
import {
  deliverLandingByAlias,
  invalidateLandingAliasIndex,
  isValidLandingAlias,
  loadActiveAliasesForHostCached,
} from "./landing-alias";
import { resolveLandingByAliasCached } from "./landing-alias-cache";
import { CACHE_L0_MAX_ENTRIES, TieredCache } from "./tiered-cache";
import { isLegalPagePath } from "../../shared/legal-paths";

export interface HostTrackingDomainRow {
  hostname: string;
  campaign_id?: string | null;
  status?: string | null; // active|paused
  admin_dashboard?: number | null; // 1=开放管理面板
  catch_not_found?: number | null; // 1=未知路径兜底默认 Campaign
  default_campaign_id?: string | null;
  allow_indexing?: number | null; // 1=允许索引
  https_only?: number | null; // 1=强制 https（ssl_redirect）
  index_page?: string | null; // disabled|index|redirect
  cf_status?: string | null;
  archived_at?: string | null;
}

export interface HostRequestInfo {
  /** 小写 host（去端口）；无 Host 头时为空串。 */
  host: string;
  /** URL pathname（"" 或 "/"）。 */
  path: string;
  scheme: "http" | "https";
}

export interface HostPolicy {
  /** Host 命中一条已登记（未归档）的 tracking 域。 */
  matched: boolean;
  /** 域处于服务态 = active 且 Cloudflare 已附挂（attached）；否则 worker 本不应接该域流量。 */
  served: boolean;
  /** admin_dashboard===1 且 served；此为「是否允许暴露管理面板入口」的唯一判定。 */
  adminDashboardAllowed: boolean;
  /** https_only===1 且请求为 http → 301 到 https。 */
  redirectToHttps: boolean;
  /** allow_indexing!==1 → X-Robots-Tag: noindex 与 robots.txt Disallow。 */
  noindex: boolean;
  /** catch_not_found===1（无论默认 id 是否配齐）；用于区分「缺默认 campaign」的显式 404。 */
  catchEnabled: boolean;
  /** catch_not_found===1 时的兜底 Campaign id；1 但缺 id 时返回 null（回退 404）。 */
  catchNotFoundCampaignId: string | null;
  indexPage: string;
}

const bool01 = (v: number | null | undefined): number => (Number(v) === 1 ? 1 : 0);
const num = (v: unknown): number | null => (v == null || v === "" ? null : Number(v));

/** 已知服务前缀：这些路径交给既有路由处理，不参与「catch not found」兜底。 */
const SERVICE_PREFIXES = [
  "/api/",
  "/c/",
  "/cta/",
  "/click_api",
  "/lp-redirect",
  "/lp-go",
  "/lp-gate",
  "/lp/",
  "/__livecfg/",
];
/** 不带斜杠的精确服务路径（/api、/c 等）同样不得回落 SPA，否则与路由语义不一致。 */
const SERVICE_EXACT = new Set([
  "/api",
  "/c",
  "/cta",
  "/click_api",
  "/lp-redirect",
  "/lp-go",
  "/lp-gate",
  "/lp",
  "/t/e",
  "/__livecfg",
]);

/** 显式静态文件白名单：这些路径与 SPA 外壳无关，可无条件服务（不含管理 UI 语义）。
 *  注意：**不得**按「任意扩展名」放行——`/anything.html` 会拿到 SPA 外壳并绕过管理入口 gate。 */
const ASSET_EXACT = new Set([
  "/favicon.ico",
  "/favicon.svg",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/site.webmanifest",
  "/manifest.webmanifest",
]);

/** 管理面板入口路径集（跟踪域上要 gate 的 SPA 入口 / 静态资产）。 */
export function isAdminEntryPath(path: string): boolean {
  const p = path || "/";
  return p === "/" || p === "/index.html" || p === "/login" || p === "/assets/" || p.startsWith("/assets/");
}

/** 已知服务路径（由本 app 既有路由消费，tracking 域上也不例外）。 */
export function isServicePath(path: string): boolean {
  const p = path || "/";
  return isLegalPagePath(p) || SERVICE_EXACT.has(p) || SERVICE_PREFIXES.some((pre) => p === pre || p.startsWith(pre));
}

/** 静态资产路径：只认 `/assets/*` 与显式白名单（防止扩展名路径绕过管理入口 gate）。 */
export function isAssetPath(path: string): boolean {
  const p = path || "/";
  return p.startsWith("/assets/") || ASSET_EXACT.has(p);
}

/** wrangler `assets.run_worker_first` 的绕过模式：与 isAssetPath 同源，命中的请求直接由静态资源层免费响应。
 *  中间件对这些路径本就无条件放行（见下方 step 3），绕过 Worker 只少了静态资源上的 X-Robots-Tag。 */
export const ASSET_BYPASS_PATTERNS: readonly string[] = Object.freeze([
  "!/assets/*",
  ...[...ASSET_EXACT].map((path) => `!${path}`),
]);

/** 纯策略判定：把 domain row + 请求映射为 Host 决策。不触 DB，任何边界都显式回退。 */
export function resolveHostPolicy(domain: HostTrackingDomainRow | null, req: HostRequestInfo): HostPolicy {
  if (!domain || domain.hostname !== req.host) {
    return {
      matched: false,
      served: false,
      adminDashboardAllowed: false,
      redirectToHttps: false,
      noindex: false,
      catchEnabled: false,
      catchNotFoundCampaignId: null,
      indexPage: "disabled",
    };
  }
  const served = domain.status === "active" && domain.cf_status === "attached" && !domain.archived_at;
  const adminDashboardAllowed = served && bool01(domain.admin_dashboard) === 1;
  const redirectToHttps = served && bool01(domain.https_only) === 1 && req.scheme === "http";
  const noindex = num(domain.allow_indexing) !== 1;
  const catchEnabled = served && bool01(domain.catch_not_found) === 1;
  const catchNotFoundCampaignId = catchEnabled ? domain.default_campaign_id || null : null;
  return {
    matched: true,
    served,
    adminDashboardAllowed,
    redirectToHttps,
    noindex,
    catchEnabled,
    catchNotFoundCampaignId,
    indexPage: domain.index_page || "disabled",
  };
}

export function robotsTxtBody(noindex: boolean): string {
  if (noindex) return "User-agent: *\nDisallow: /\n";
  return "User-agent: *\nAllow: /\n";
}

/** 依据请求 host 查已登记 tracking 域（只读 D1；DB 缺失 → null，中间件退化为 passthrough）。 */
export async function loadDomainForHostPolicy(env: Env, host: string): Promise<HostTrackingDomainRow | null> {
  if (!host || !env.DB) return null;
  const row = await queryOne<HostTrackingDomainRow>(
    env.DB,
    `SELECT hostname, campaign_id, status, admin_dashboard, catch_not_found,
            default_campaign_id, allow_indexing, https_only, index_page, cf_status, archived_at
       FROM domains WHERE hostname = ?`,
    [host],
  );
  return row ?? null;
}

/** Host 策略缓存：
 *  - 命中域快照持久写入 KV（无短 TTL，避免稳态每 3–5 分钟到期回写），域变更路径调用 invalidateHostPolicyCache 主动失效。
 *  - 未命中（未知 Host）写入空串负缓存并保留 1h TTL，防止扫描流量常驻 KV。
 *  - 同 isolate 内统一复用 TieredCache（300s TTL，LRU 上限 256，自带 Singleflight 与写栅栏）。 */
const hostPolicyCacheKey = (host: string) => `hostpolicy:v1:${host}`;
const HOST_POLICY_MEMO_TTL_MS = 300_000;
const HOST_POLICY_KV_EDGE_TTL_SEC = 3600;
const HOST_POLICY_NEGATIVE_KV_TTL_SEC = 3600;
const hostPolicyL0 = new WeakMap<object, TieredCache<string, HostTrackingDomainRow | null>>();
type HostPolicyCache = {
  get(key: string, opts?: unknown): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
};

function getHostPolicyCache(cache: object): TieredCache<string, HostTrackingDomainRow | null> {
  let store = hostPolicyL0.get(cache);
  if (!store) {
    store = new TieredCache({ ttlMs: HOST_POLICY_MEMO_TTL_MS, maxEntries: CACHE_L0_MAX_ENTRIES });
    hostPolicyL0.set(cache, store);
  }
  return store;
}

/** 主动失效单个 host 的 Host 策略缓存（写库成功后调用，同步清除本 isolate 缓存与 KV 快照）。 */
export async function invalidateHostPolicyCache(env: Env, host: string): Promise<void> {
  if (!host) return;
  await invalidateLandingAliasIndex(env, host);
  const cache = (env.DOMAIN_CONFIG_CACHE as unknown as HostPolicyCache | undefined) ?? null;
  if (!cache) return;
  const key = hostPolicyCacheKey(host);
  hostPolicyL0.get(cache)?.invalidate(key);
  if (typeof cache.delete !== "function") return;
  try {
    await cache.delete(key);
  } catch {
    console.warn({ event: "hostpolicy_cache_invalidate_failed", hostname: host });
  }
}

export async function loadHostPolicyCached(
  env: Env,
  host: string,
  loader: HostPolicyLoader = loadDomainForHostPolicy,
  cache: HostPolicyCache | null = (env.DOMAIN_CONFIG_CACHE as unknown as HostPolicyCache | undefined) ?? null,
): Promise<HostTrackingDomainRow | null> {
  if (!cache) return loader(env, host);
  const key = hostPolicyCacheKey(host);
  return getHostPolicyCache(cache).get(key, async () => {
    try {
      const hit = await cache.get(key, { cacheTtl: HOST_POLICY_KV_EDGE_TTL_SEC });
      if (hit !== null && hit !== undefined) {
        return hit === "" ? null : (JSON.parse(hit) as HostTrackingDomainRow);
      }
    } catch {
      /* 缓存故障不影响读取正确性：退化为 D1。 */
    }
    const row = await loader(env, host);
    try {
      if (row) {
        await cache.put(key, JSON.stringify(row));
      } else {
        await cache.put(key, "", { expirationTtl: HOST_POLICY_NEGATIVE_KV_TTL_SEC });
      }
    } catch {
      /* 缓存写失败不影响本次请求。 */
    }
    return row;
  });
}

function hostOf(url: string, header?: string | null): string {
  if (header) {
    const h = header.toLowerCase().split(":")[0]?.trim() ?? "";
    return h;
  }
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export type HostPolicyLoader = (env: Env, host: string) => Promise<HostTrackingDomainRow | null>;

/** robots.txt 显式响应（allow_indexing → Allow / Disallow），非 robots 路径 → null。 */
function robotsResponse(
  c: Context<{ Bindings: Env; Variables: { hostPolicy: HostPolicy } }>,
  policy: HostPolicy,
  path: string,
): Response | null {
  if (path !== "/robots.txt") return null;
  return c.newResponse(robotsTxtBody(policy.noindex), {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}

/** 绑定域着陆页别名：`/<alias>` 命中即交付，否则 null。 */
async function resolveLandingAliasResponse(
  c: Context<{ Bindings: Env; Variables: { hostPolicy: HostPolicy } }>,
  path: string,
  host: string,
): Promise<Response | null> {
  const seg = path.startsWith("/") ? path.slice(1) : path;
  if (!seg || seg.includes("/") || !isValidLandingAlias(seg)) return null;
  // 先查 L0/KV 有效别名集合：99.9% 的随机 404 扫描直接 O(1) 短路，0 次 D1 往返
  const activeAliases = await loadActiveAliasesForHostCached(c.env, host).catch(() => null);
  if (activeAliases && !activeAliases.has(seg)) return null;
  let defer: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === "function") defer = (p) => ctx.waitUntil(p);
  } catch {
    defer = undefined;
  }
  const aliasRow = await resolveLandingByAliasCached(c.env, seg, host, {}, defer).catch(() => null);
  if (!aliasRow) return null;
  return deliverLandingByAlias(c.env, aliasRow, c.req.raw, undefined, defer);
}

/** 非资产路径的后继裁决：别名 → 管理 gate → catch → 404；全部放行 → "next"。 */
async function serveTrackedHostPath(
  c: Context<{ Bindings: Env; Variables: { hostPolicy: HostPolicy } }>,
  policy: HostPolicy,
  path: string,
  host: string,
  url: URL,
): Promise<Response | "next"> {
  const alias = await resolveLandingAliasResponse(c, path, host);
  if (alias) return alias;
  if (policy.adminDashboardAllowed) return "next";
  const seg = path.startsWith("/") ? path.slice(1) : path;
  if (seg && !seg.includes("/") && isValidLandingAlias(seg)) {
    const campId = await resolveCampaignIdByAlias(c.env.DB, seg, host).catch(() => null);
    if (campId) return c.redirect(`/c/${encodeURIComponent(seg)}${url.search}`, 302);
  }
  if (policy.catchEnabled) {
    if (policy.catchNotFoundCampaignId) return c.redirect(`/c/${policy.catchNotFoundCampaignId}${url.search}`, 302);
    // 1 但缺 default_campaign_id：显式回退 404（不放流量），并给出可操作文案。
    return c.json({ ok: false, status: 404, error: "catch_not_found enabled but no default campaign is set" }, 404);
  }
  // 未开启 catch：服务态域上不得回落到管理 SPA（否则 deep link 绕过 admin gate）→ 显式 404。
  return c.json({ ok: false, status: 404 }, 404);
}

/** Host 策略中间件工厂。loader 可注入（测试）；默认走「KV 缓存 → D1」。 */
export function createHostPolicyMiddleware(loader: HostPolicyLoader = loadDomainForHostPolicy) {
  return async function hostPolicyMiddleware(
    c: Context<{ Bindings: Env; Variables: { hostPolicy: HostPolicy } }>,
    next: () => Promise<void>,
  ) {
    const host = hostOf(c.req.url, c.req.header("host"));
    const url = new URL(c.req.url);
    // 服务路径（/api、/c、/cta、/click_api 等既有路由）不需要 Host 策略：它们由各自路由处理，
    // 且认证/点击热路径不得因策略中间件多一次 D1 读（会破坏「无凭证不触库」与热点性能）。
    // https 强制在 Cloudflare 边缘用 Always Use HTTPS 原生规则完成，优于每请求查库。
    if (isServicePath(url.pathname)) return next();
    const req: HostRequestInfo = {
      host,
      path: url.pathname,
      scheme: url.protocol === "http:" ? "http" : "https",
    };
    let policy: HostPolicy;
    try {
      const domain = await loadHostPolicyCached(c.env, host, loader);
      policy = resolveHostPolicy(domain, req);
    } catch {
      // DB 故障：不把跟踪域错误扩散成 5xx，退化为 passthrough（fail-open read；写入面另有强判）。
      policy = resolveHostPolicy(null, req);
    }

    if (!policy.matched) return next();
    // 安全/防误拦：只对「服务态」域应用 Host 策略。非服务态（external/detached/error/暂停/归档）
    // 的域不会路由到本 Worker，直接 passthrough——未配置域策略时零行为变化（既有路由/热点不受影响）。
    if (!policy.served) return next();

    const path = req.path;

    // 1) robots.txt：先于一切，返回显式 robots 内容（allow_indexing 决定 Disallow/Allow）。
    const robots = robotsResponse(c, policy, path);
    if (robots) return robots;

    // 2) ssl_redirect（https_only）：http → https 301，保留 path+query。
    if (policy.redirectToHttps) return c.redirect(`https://${host}${url.pathname}${url.search}`, 301);

    // X-Robots-Tag 落到所有被服务域响应（managed 域不索引）。
    if (policy.noindex) c.header("X-Robots-Tag", "noindex");
    // 把策略暴露给 app 兜底：notFound 里的 ASSETS 响应不会自动继承 c.header，需显式复制。
    c.set("hostPolicy", policy);

    // 3) 静态资产：只认 `/assets/*` 与显式白名单。**不得**按任意扩展名放行：
    //    `/anything.html` 会经 notFound 的 ASSETS fallback 拿到 SPA 外壳，从而绕过下面的管理入口 gate。
    if (isAssetPath(path)) return next();

    // 4) 管理面板入口 gate：仅 adminDashboardAllowed 才放行 SPA 入口；否则显式 404。
    if (isAdminEntryPath(path)) {
      return policy.adminDashboardAllowed
        ? next()
        : c.json({ ok: false, status: 404, error: "admin panel is not enabled on this domain" }, 404);
    }

    // 5-6) 别名 / 未知路径裁决：管理开启→SPA，catch→302/404，否则显式 404。
    const reply = await serveTrackedHostPath(c, policy, path, host, url);
    return reply === "next" ? next() : reply;
  };
}
