/**
 * modules/landings/site-routes.ts —— 落地站点资源服务端点。
 *
 * 挂载于 /lp（见 app.ts），公开提供 `GET /lp/site/<landingId>/<path>`：
 *   - 路径经 normalizeSitePath 白名单校验（穿越/绝对/盘符一律拒绝）；
 *   - 按扩展名映射 Content-Type，HTML 资源做 Offer 宏替换（applyLandingMacros）；
 *   - 根路径兜底 index.html；未收录/无索引返回 404。
 *
 * 域名绑定（经既有 delivery 域把裸路径改写为 landingId）不在本切片内，见报告 remaining。
 */

import { Hono, type Context } from "hono";

import type { Env } from "../../types";
import { normalizeSitePath } from "../../lib/landing-site/paths";
import { applyLandingMacros } from "../../lib/landing-site/macros";
import { readLandingSiteIndex, readSiteFile } from "../../lib/landing-site/store";
import type { OfferLandingMetadata } from "../../lib/offer-landing-metadata";
import { deliverLandingByAlias, isValidLandingAlias, resolveLandingByAlias } from "../../lib/landing-alias";

const LANDING_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const decoder = new TextDecoder();

export interface LandingSiteRouterOptions {
  /** 解析动态 Offer 宏上下文；缺省 null（宏保留字面量）。 */
  resolveOffer?: (env: Env, landingId: string) => Promise<OfferLandingMetadata | null>;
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
  const bytes = await readSiteFile(c.env, id, meta.path);
  if (!bytes) return notFound();
  const headers = new Headers({
    "Content-Type": meta.type,
    "Cache-Control": meta.isHtml ? "public, max-age=300" : "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  });
  if (!meta.isHtml) return new Response(bytes, { status: 200, headers });
  headers.set("Referrer-Policy", "no-referrer");
  const offer = opts.resolveOffer ? await opts.resolveOffer(c.env, id) : null;
  const html = applyLandingMacros(decoder.decode(bytes), {
    offerName: offer?.offerName,
    offerValues: offer?.offerValues,
  }).html;
  return new Response(html, { status: 200, headers });
}

export function createLandingSiteRouter(opts: LandingSiteRouterOptions = {}): Hono<{ Bindings: Env }> {
  const router = new Hono<{ Bindings: Env }>();
  router.get("/site/:landingId", (c) => serveSite(c, opts));
  router.get("/site/:landingId/*", (c) => serveSite(c, opts));
  router.get("/:alias", async (c) => {
    const alias = c.req.param("alias") ?? "";
    if (!isValidLandingAlias(alias)) return notFound();
    const host = (c.req.header("host") ?? new URL(c.req.url).hostname).toLowerCase().split(":")[0] ?? "";
    const row = await resolveLandingByAlias(c.env.DB, alias, host);
    if (!row) return notFound();
    return deliverLandingByAlias(c.env, row, c.req.raw);
  });
  return router;
}
