import { Hono, type Context } from "hono";
import type { Env } from "../../types";
import { isValidMediaKey } from "../../infra/media/r2-media";
import {
  buildEdgeCacheKey,
  cloneMutableResponse,
  formatQuotedEtag,
  getEdgeCache,
  matchesIfNoneMatch,
  scheduleEdgeCachePut,
} from "../../lib/landing-site/edge-cache";

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

function notModifiedResponse(etag: string, cacheControl: string): Response {
  return new Response(null, {
    status: 304,
    headers: {
      ETag: etag,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

async function tryMatchEdgeMedia(
  edgeCache: Cache | null,
  cacheKey: Request,
  ifNoneMatch: string | null,
): Promise<Response | null> {
  if (!edgeCache) return null;
  const cached = await edgeCache.match(cacheKey).catch(() => undefined);
  if (!cached || cached.status !== 200) return null;
  const cachedEtag = cached.headers.get("etag");
  if (cachedEtag && matchesIfNoneMatch(ifNoneMatch, cachedEtag)) {
    return notModifiedResponse(cachedEtag, cached.headers.get("cache-control") || IMMUTABLE_CACHE_CONTROL);
  }
  return cloneMutableResponse(cached);
}

async function serveMediaFromOrigin(
  c: Context<{ Bindings: Env }>,
  bucket: NonNullable<Env["LANDING_MEDIA"]>,
  key: string,
  ifNoneMatch: string | null,
  edgeCache: Cache | null,
  cacheKey: Request,
): Promise<Response> {
  const obj = await bucket.get(key);
  if (!obj) {
    return c.json({ ok: false, error: "not found" }, 404);
  }

  const cacheControl = obj.httpMetadata?.cacheControl || IMMUTABLE_CACHE_CONTROL;
  const etag = formatQuotedEtag(obj.httpEtag || obj.etag);
  if (etag && matchesIfNoneMatch(ifNoneMatch, etag)) {
    return notModifiedResponse(etag, cacheControl);
  }

  const headers = new Headers();
  headers.set("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Cache-Control", cacheControl);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  if (etag) headers.set("ETag", etag);

  // Buffer into ArrayBuffer before cloning for caches.default.put so workerd never hits
  // R2 ReadableStream tee/clone errors that could poison CDN edge cache with 500 + immutable.
  const payload: BodyInit =
    typeof (obj as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer === "function"
      ? await (obj as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer()
      : (obj.body as BodyInit);
  const response = new Response(payload, { status: 200, headers });
  scheduleEdgeCachePut(c, edgeCache, cacheKey, response);
  return response;
}

/**
 * 公开媒体分发路由 `/lp/media/:key{.*}`：
 * - Workers Cache API (`caches.default`) 边缘优先命中（忽略无关查询参数），显著削减 R2 Class B 读消耗；
 * - 支持 `ETag` + `If-None-Match` 304 条件响应；
 * - 强制 `X-Content-Type-Options: nosniff` 与隔离 CSP `default-src 'none'; sandbox`；
 * - 强不可变缓存 `public, max-age=31536000, immutable`。
 */
export function createLandingMediaPublicRouter() {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/:key{.+}", async (c) => {
    const bucket = c.env.LANDING_MEDIA;
    if (!bucket) return c.json({ ok: false, error: "media bucket not configured" }, 503);

    const key = c.req.param("key");
    if (!isValidMediaKey(key)) {
      return c.json({ ok: false, error: "invalid media key" }, 400);
    }

    const ifNoneMatch = c.req.header("if-none-match") ?? null;
    const edgeCache = getEdgeCache();
    const cacheKey = buildEdgeCacheKey(c.req.url, `/lp/media/${key}`);
    const cached = await tryMatchEdgeMedia(edgeCache, cacheKey, ifNoneMatch);
    if (cached) return cached;

    return serveMediaFromOrigin(c, bucket, key, ifNoneMatch, edgeCache, cacheKey);
  });

  return app;
}
