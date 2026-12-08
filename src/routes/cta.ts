import { Hono } from "hono";
import type { Env } from "../types";
import {
  verifyCtaToken,
  verifyCtaDeliveryToken,
  decryptExternalCtaToken,
  type CtaTokenPayload,
  type CtaDeliveryTokenPayload,
} from "../lib/cta-token";
import { extractDimensions } from "../lib/dimensions";
import { prepareIndependentContinuation, type IndependentTargetBinding } from "../lib/independent-runtime";
import type { DeferTask } from "../lib/outbound-subid";
import { prepareDeliveryContinuation, prepareLandingBridge } from "../lib/landing-delivery-runtime";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { parseAllowedHosts, renderHostedMiddlewareResponse } from "../lib/redirection-middleware";

type Capability = CtaTokenPayload | CtaDeliveryTokenPayload;

export interface CtaRouterOptions {
  captureGeneration?: (env: Env, capability: Capability) => Promise<string | null>;
  binding?: (request: Request, env: Env, capability: Capability) => Promise<IndependentTargetBinding | undefined>;
}
function protectedRouter() {
  const route = new Hono<{ Bindings: Env }>();
  route.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "private, no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
  });
  return route;
}

/** Select exactly one authenticated format. A failure never falls through to another parser. */
async function authenticate(token: string, env: Env, audience: string): Promise<Capability | null> {
  const verify = token.startsWith("cta1.")
    ? verifyCtaToken
    : token.startsWith("cta2.")
      ? verifyCtaDeliveryToken
      : token.startsWith("cte2.")
        ? decryptExternalCtaToken
        : null;
  return verify ? verify(token, env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS, { audience }) : null;
}

export function createCtaRouter(options: CtaRouterOptions = {}) {
  const route = protectedRouter();
  route.get("/:token", async (c) => {
    const audience = new URL(c.req.url).origin;
    const token = c.req.param("token");
    const capability = await authenticate(token, c.env, audience);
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
      const defer: DeferTask = (task) => {
        try {
          c.executionCtx.waitUntil(task);
        } catch {
          /* app.request tests have no execution context; the task keeps running on its own. */
        }
      };
      const input = {
        audience,
        captureGeneration,
        defer,
        dimensions: {
          country: dimensions.country,
          device: dimensions.device === "other" ? ("unknown" as const) : dimensions.device,
          os: dimensions.os,
          browser: dimensions.browser,
        },
        binding: await options.binding?.(c.req.raw, c.env, capability),
      };
      const result =
        capability.v === 1
          ? await prepareIndependentContinuation(c.env, { ...input, capability })
          : await prepareDeliveryContinuation(c.env, {
              ...input,
              capability,
              transport: token.startsWith("cte2.") ? "external" : "internal",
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

/** A bridge is navigation only: no producer authority, visitor affinity or entry accounting. */
export function createLandingBridgeRouter() {
  const route = protectedRouter();
  route.get("/:token", async (c) => {
    const audience = new URL(c.req.url).origin;
    const externalToken = c.req.param("token");
    const capability = await decryptExternalCtaToken(
      externalToken,
      c.env.CLICK_TOKEN_SECRET,
      c.env.CLICK_TOKEN_SECRET_PREVIOUS,
      { audience },
    );
    if (!capability) return c.json({ ok: false, status: 422 }, 422);
    try {
      const result = await prepareLandingBridge(c.env, { capability, externalToken, audience });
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

/**
 * 托管中间页 `/lp-go?url=<encoded>`（形态 A）：
 * 读 Settings → Main 的可选 `middlewareAllowedHosts`，校验目标为合法 https（回环允许 http）后输出 no-referrer JS/Meta 跳转页；
 * 非法/缺失/不在白名单时返回 400 错误页，绝不跳转。
 */
export function createHostedMiddlewareRouter() {
  const route = protectedRouter();
  route.get("/", async (c) => {
    const target = c.req.query("url");
    let allowedHosts: string[] = [];
    try {
      const rt = await loadRuntimeSettings(c.env);
      allowedHosts = parseAllowedHosts(rt.main.middlewareAllowedHosts ?? "");
    } catch {
      /* 设置不可读时保持空白名单，仍受 https 协议与格式守卫保护 */
    }
    return renderHostedMiddlewareResponse(target, allowedHosts);
  });
  return route;
}
