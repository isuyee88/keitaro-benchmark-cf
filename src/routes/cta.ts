import { Hono } from "hono";
import type { Env } from "../types";
import { verifyCtaToken, type CtaTokenPayload } from "../lib/cta-token";
import { extractDimensions } from "../lib/dimensions";
import { prepareIndependentContinuation, type IndependentTargetBinding } from "../lib/independent-runtime";

export interface CtaRouterOptions {
  captureGeneration?: (env: Env, capability: CtaTokenPayload) => Promise<string | null>;
  binding?: (request: Request, env: Env, capability: CtaTokenPayload) => Promise<IndependentTargetBinding | undefined>;
}
export function createCtaRouter(options: CtaRouterOptions = {}) {
  const route = new Hono<{ Bindings: Env }>();
  route.get("/:token", async (c) => {
    const audience = new URL(c.req.url).origin;
    const capability = await verifyCtaToken(
      c.req.param("token"),
      c.env.CLICK_TOKEN_SECRET,
      c.env.CLICK_TOKEN_SECRET_PREVIOUS,
      { audience },
    );
    if (!capability) return c.json({ ok: false, status: 422 }, 422);
    let captureGeneration: string | null = null;
    try {
      captureGeneration = (await options.captureGeneration?.(c.env, capability)) ?? null;
    } catch {
      /* Missing authority skips capture. */
    }
    try {
      const dimensions = extractDimensions(
        c.req.header("user-agent") || "",
        (c.req.raw as Request & { cf?: { country?: string } }).cf?.country,
        new URL(c.req.url),
        "",
      );
      const result = await prepareIndependentContinuation(c.env, {
        capability,
        audience,
        captureGeneration,
        dimensions: {
          country: dimensions.country,
          device: dimensions.device === "other" ? "unknown" : dimensions.device,
          os: dimensions.os,
          browser: dimensions.browser,
        },
        binding: await options.binding?.(c.req.raw, c.env, capability),
      });
      if (!result.ok) {
        const status = result.reason === "storage_unavailable" ? 503 : 404;
        return c.json({ ok: false, status }, status);
      }
      return c.newResponse(result.response.body, result.response);
    } catch {
      return c.json({ ok: false, status: 404 }, 404);
    }
  });
  return route;
}
