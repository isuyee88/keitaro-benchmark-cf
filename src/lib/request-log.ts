import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

import { requestLogReason } from "./log-reasons";

/** Log registered route patterns only: URLs contain click tokens and affiliate parameters. */
export const requestLogger: MiddlewareHandler = async (c, next) => {
  const started = performance.now();
  await next();
  const template = routePath(c, -1);
  // #298：reason 由实际响应分支（route 模板 + 状态码）映射而来，不虚构逐步选路 trace。
  const reason = requestLogReason(
    template && template !== "*" && template !== "/*" ? template : "unmatched",
    c.res.status,
  );
  console.log({
    event: "request",
    method: c.req.method,
    route: template && template !== "*" && template !== "/*" ? template : "unmatched",
    status: c.res.status,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    reason: reason.text,
  });
};
