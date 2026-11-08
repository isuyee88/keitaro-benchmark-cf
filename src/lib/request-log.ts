import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

/** Log registered route patterns only: URLs contain click tokens and affiliate parameters. */
export const requestLogger: MiddlewareHandler = async (c, next) => {
  const started = performance.now();
  await next();
  const template = routePath(c, -1);
  console.log({
    event: "request",
    method: c.req.method,
    route: template && template !== "*" && template !== "/*" ? template : "unmatched",
    status: c.res.status,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
  });
};
