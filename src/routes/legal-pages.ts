/**
 * @module src/routes/legal-pages
 * Mounts universal domain-adaptive standalone legal pages (`/privacy`, `/terms`, `/tc`,
 * `/disclaimer`, `/contact`, etc.) on both Worker A (`app-click.ts`) and Worker B (`app.ts`).
 * Uses case-insensitive, trailing-slash-tolerant matching so `/Privacy` and `/privacy/`
 * never 404 or fall through to the admin SPA.
 */
import type { Env as HonoEnv, Hono } from "hono";
import { resolveLegalPageKind } from "../../shared/legal-paths";
import { buildLegalPageResponse } from "../lib/legal-pages";

/** Registers universal public legal page handling on the given Hono application. */
export function mountLegalPages<E extends HonoEnv>(app: Hono<E>): void {
  app.use("*", async (c, next) => {
    const method = c.req.method;
    if (method === "GET" || method === "HEAD") {
      const kind = resolveLegalPageKind(new URL(c.req.url).pathname);
      if (kind) {
        const host = c.req.header("host") ?? new URL(c.req.url).hostname;
        const res = buildLegalPageResponse(kind, host);
        return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
    }
    await next();
  });
}
