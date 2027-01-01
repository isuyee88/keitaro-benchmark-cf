/**
 * modules/landings/site-routes.ts —— 落地站点资源服务端点。
 *
 * 挂载于 /lp（见 app.ts），公开提供 `GET /lp/site/<landingId>/<path>`：
 *   - 路径经 normalizeSitePath 白名单校验（穿越/绝对/盘符一律拒绝）；
 *   - 按扩展名映射 Content-Type；HTML 资源走与 `/lp/<alias>` 共用的直访渲染器
 *     （`renderLandingForDirectVisit`：Offer 宏 + CTA 指向 Campaign 入口，见 #1194 P0-4）；
 *   - 根路径兜底 index.html；未收录/无索引返回 404。
 *
 * 缓存策略：
 *   - HTML 含按请求的 CTA query 与 Offer 宏，严格保持 `private, no-store`；
 *   - 非 HTML 静态资产支持 `ETag` + `If-None-Match` 304 与按站点版本隔离的
 *     Workers `caches.default` 边缘缓存，减少 R2/KV 读额度消耗，覆盖上传后立即失效。
 */

import { Hono, type Context } from "hono";

import type { Env } from "../../types";
import { normalizeSitePath } from "../../lib/landing-site/paths";
import { readLandingSiteIndex, readSiteFile, type SiteFileMeta, type SiteIndex } from "../../lib/landing-site/store";
import { renderLandingForDirectVisit } from "../../lib/landing-site/direct-render";
import { resolveLandingDirectTarget } from "../../lib/landing-site/direct-target";
import {
  buildEdgeCacheKey,
  formatQuotedEtag,
  getEdgeCache,
  matchEdgeCache,
  matchesIfNoneMatch,
  scheduleEdgeCachePut,
} from "../../lib/landing-site/edge-cache";
import type { OfferLandingMetadata } from "../../lib/offer-landing-metadata";
import { deliverLandingByAlias, isValidLandingAlias } from "../../lib/landing-alias";
import { resolveLandingByAliasCached } from "../../lib/landing-alias-cache";
import {
  appendSessionCookies,
  injectEdgeBootstrapScript,
  prepareLandingEdgeSession,
  recordLandingSessionView,
  runDeferredOrAwait,
} from "../../lib/landing-edge-session";

const LANDING_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ASSET_CACHE_CONTROL = "public, max-age=3600";
const decoder = new TextDecoder();

export interface LandingSiteRouterOptions {
  /**
   * 解析动态 Offer 宏上下文；缺省时按 landingId 解析该 LP 所属 Campaign 的默认 Offer
   * （D1 只读，见 lib/landing-site/direct-target.ts），解析不到则宏保留字面量。
   */
  resolveOffer?: (env: Env, landingId: string) => Promise<OfferLandingMetadata | null>;
  /** 可选演示路由处理器（`/lp/smart-offer-demo`）；仅控制面挂载，避免 Worker A 引入预设演示包。 */
  demoHandler?: (
    requestUrl: string,
    env?: Env,
    request?: Request,
    defer?: (p: Promise<unknown>) => void,
  ) => Response | Promise<Response>;
}

function contextDefer(c: Context<{ Bindings: Env }>): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return ctx && typeof ctx.waitUntil === "function" ? (p) => ctx.waitUntil(p) : undefined;
  } catch {
    return undefined;
  }
}

function notFound(): Response {
  return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
}

function badRequest(): Response {
  return new Response("bad request", { status: 400, headers: { "Content-Type": "text/plain" } });
}

/** 从原始 URL 与 landingId 推导站点相对路径（前缀无关，支持独立挂载或 /lp 挂载）；
 * 根路径返回空串；无法解析返回 null。 */
function deriveSitePath(rawUrl: string, id: string): { raw: string } | null {
  const pathname = new URL(rawUrl).pathname;
  const marker = `/site/${id}`;
  const at = pathname.indexOf(marker);
  if (at < 0) return null;
  const tail = pathname.slice(at + marker.length);
  if (tail === "" || tail === "/") return { raw: "" };
  if (!tail.startsWith("/")) return null;
  try {
    return { raw: decodeURIComponent(tail.slice(1)) };
  } catch {
    return null;
  }
}

function computeAssetEtag(id: string, index: SiteIndex, meta: SiteFileMeta): string {
  const fromR2 = formatQuotedEtag(meta.etag);
  if (fromR2) return fromR2;
  const ver = index.version ?? index.uploadedAt;
  return `W/"${id}-${ver}-${meta.path}-${meta.size}"`;
}

/** 非 HTML 站点资产：支持 ETag/304 与按站点版本隔离的边缘缓存，不做宏/CTA 变换。 */
async function serveSiteAsset(
  c: Context<{ Bindings: Env }>,
  id: string,
  index: SiteIndex,
  meta: SiteFileMeta,
): Promise<Response> {
  const etag = computeAssetEtag(id, index, meta);
  const ifNoneMatch = c.req.header("if-none-match") ?? null;
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": ASSET_CACHE_CONTROL,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const edgeCache = getEdgeCache();
  const ver = index.version ?? index.uploadedAt;
  const cacheKey = buildEdgeCacheKey(
    c.req.url,
    `/__edge_cache/lp-site/${encodeURIComponent(id)}/${encodeURIComponent(ver)}/${meta.path}`,
  );
  const cached = await matchEdgeCache(edgeCache, cacheKey);
  if (cached) return cached;

  const bytes = await readSiteFile(c.env, id, meta.path, index);
  if (!bytes) return notFound();

  const res = new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": meta.type,
      "Cache-Control": ASSET_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      ETag: etag,
    },
  });
  scheduleEdgeCachePut(c, edgeCache, cacheKey, res);
  return res;
}

/**
 * HTML 站点资源：走与 `/lp/<alias>` 完全相同的直访渲染器。
 * #1194 P0-4：Offer 宏按 Campaign 默认 Offer 展开，CTA 重写为 /c/<campaignId> 并保留入站 query。
 */
async function serveSiteHtml(
  c: Context<{ Bindings: Env }>,
  id: string,
  bytes: Uint8Array,
  opts: LandingSiteRouterOptions,
): Promise<Response> {
  const target = await resolveLandingDirectTarget(c.env.DB, { landingId: id }).catch(() => null);
  const offer = opts.resolveOffer ? await opts.resolveOffer(c.env, id) : (target?.offer ?? null);
  const session = await prepareLandingEdgeSession(c.env, c.req.raw, {
    landingId: id,
    campaignId: target?.campaignId ?? null,
    offerId: null,
  });
  const res = renderLandingForDirectVisit(decoder.decode(bytes), {
    campaignId: target?.campaignId ?? null,
    search: new URL(c.req.url).search,
    host: c.req.header("host") ?? new URL(c.req.url).hostname,
    offer,
  });
  const html = injectEdgeBootstrapScript(await res.text(), session.clickId, session.ctaSig);
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  const out = appendSessionCookies(new Response(html, { status: res.status, headers }), session.setCookies);
  await runDeferredOrAwait(
    recordLandingSessionView(
      c.env,
      { id, campaign_id: target?.campaignId ?? null, alias: id },
      session,
      "site",
      c.req.raw,
    ),
    contextDefer(c),
  );
  return out;
}

async function serveSite(c: Context<{ Bindings: Env }>, opts: LandingSiteRouterOptions) {
  const id = c.req.param("landingId") ?? "";
  if (!LANDING_ID.test(id)) return badRequest();
  const derived = deriveSitePath(c.req.url, id);
  if (!derived) return notFound();
  const index = await readLandingSiteIndex(c.env, id);
  if (!index) return notFound();
  // 根路径兜底用实际存档的索引文件（index 可为 index.html 或 INDEX.html），避免硬编码漏掉大写变体。
  const safe = normalizeSitePath(derived.raw === "" ? (index.index ?? "index.html") : derived.raw);
  if (!safe) return badRequest();
  const meta = index.files.find((file) => file.path === safe);
  if (!meta) return notFound();
  if (!meta.isHtml) return serveSiteAsset(c, id, index, meta);
  const bytes = await readSiteFile(c.env, id, meta.path, index);
  if (!bytes) return notFound();
  return serveSiteHtml(c, id, bytes, opts);
}

export function createLandingSiteRouter(opts: LandingSiteRouterOptions = {}): Hono<{ Bindings: Env }> {
  const router = new Hono<{ Bindings: Env }>();
  if (opts.demoHandler) {
    const handleDemo = opts.demoHandler;
    router.get("/smart-offer-demo", (c) => handleDemo(c.req.url, c.env, c.req.raw, contextDefer(c)));
  }
  router.get("/site/:landingId", (c) => serveSite(c, opts));
  router.get("/site/:landingId/*", (c) => serveSite(c, opts));
  router.get("/:alias", async (c) => {
    const alias = c.req.param("alias") ?? "";
    if (!isValidLandingAlias(alias)) return notFound();
    const host = (c.req.header("host") ?? new URL(c.req.url).hostname).toLowerCase().split(":")[0] ?? "";
    const defer = contextDefer(c);
    const row = await resolveLandingByAliasCached(c.env, alias, host, { allowAnyDomainFallback: true }, defer);
    if (!row) return notFound();
    return deliverLandingByAlias(c.env, row, c.req.raw, undefined, defer);
  });
  return router;
}
