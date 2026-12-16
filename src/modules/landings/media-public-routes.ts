import { Hono } from "hono";
import type { Env } from "../../types";
import { isValidMediaKey } from "../../infra/media/r2-media";

/**
 * 公开媒体分发路由 `/lp/media/:key{.*}`：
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

    const obj = await bucket.get(key);
    if (!obj) {
      return c.json({ ok: false, error: "not found" }, 404);
    }

    const headers = new Headers();
    headers.set("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
    headers.set("Cache-Control", obj.httpMetadata?.cacheControl || "public, max-age=31536000, immutable");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    if (obj.etag) headers.set("ETag", obj.etag);

    return new Response(obj.body as BodyInit, { status: 200, headers });
  });

  return app;
}
