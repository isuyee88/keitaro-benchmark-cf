import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

import { requestLogReason } from "./log-reasons";
import { slowRequestLogMs } from "./env-tuning";

/** Requests at or above this duration are always logged, whatever their status. */
export const SLOW_REQUEST_MS = 1000;

/**
 * Only errors (status >= 400) and slow requests are worth a Workers Logs event: invocation logs already
 * record every sampled request, so a per-request line for fast successes doubles cost without adding signal.
 */
export function shouldLogRequest(status: number, durationMs: number, slowThresholdMs = SLOW_REQUEST_MS): boolean {
  return status >= 400 || durationMs >= slowThresholdMs;
}

/** Log registered route patterns only: URLs contain click tokens and affiliate parameters. */
export const requestLogger: MiddlewareHandler = async (c, next) => {
  const started = performance.now();
  await next();
  const durationMs = Math.round((performance.now() - started) * 100) / 100;
  const status = c.res.status;
  if (!shouldLogRequest(status, durationMs, slowRequestLogMs(c.env))) return;
  const template = routePath(c, -1);
  const route = template && template !== "*" && template !== "/*" ? template : "unmatched";
  // #298：reason 由实际响应分支（route 模板 + 状态码）映射而来，不虚构逐步选路 trace。
  const reason = requestLogReason(route, status);
  const record = { event: "request", method: c.req.method, route, status, durationMs, reason: reason.text };
  if (status >= 500) console.error(record);
  else console.log(record);
};
