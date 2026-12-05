import { Hono } from "hono";
import { progressionScopeSchema } from "../../shared/progression-report-contract";
import { adminRateLimitKey, requireAdmin } from "../lib/auth";
import { disableProgressionCapture, enableProgressionCapture } from "../lib/progression-capture";
import { emptyProgressionProbeBody } from "../lib/progression-probe-body";
import type { Env } from "../types";

/** Explicit scope enablement references only the release registry. It cannot register a release or assert a watermark. */
export const progressionCapture = new Hono<{ Bindings: Env }>();
progressionCapture.use("*", requireAdmin);
progressionCapture.post("/:campaignId/:flowId/:action", async (c) => {
  const parsed = progressionScopeSchema.safeParse({
    campaignId: c.req.param("campaignId"),
    flowId: c.req.param("flowId"),
  });
  const action = c.req.param("action");
  if (
    !parsed.success ||
    (action !== "enable" && action !== "disable") ||
    [...new URL(c.req.url).searchParams.keys()].length > 0 ||
    !(await emptyProgressionProbeBody(c.req.raw))
  )
    return c.json({ ok: false, code: "invalid_request" }, 400);
  try {
    const limit = await c.env.ADMIN_RATE_LIMITER.limit({ key: adminRateLimitKey(c, "progression-capture") });
    if (typeof limit?.success !== "boolean") return c.json({ ok: false, code: "limiter_unavailable" }, 503);
    if (!limit.success) {
      c.header("Retry-After", "60");
      return c.json({ ok: false, code: "rate_limited" }, 429);
    }
  } catch {
    return c.json({ ok: false, code: "limiter_unavailable" }, 503);
  }
  const result =
    action === "enable"
      ? await enableProgressionCapture(c.env, parsed.data)
      : await disableProgressionCapture(c.env, parsed.data);
  return result.ok ? c.json({ ok: true }) : c.json({ ok: false, code: result.code }, 503);
});
