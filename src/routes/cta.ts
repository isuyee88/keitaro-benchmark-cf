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
import {
  evaluateMiddlewareRouting,
  parseAllowedHosts,
  renderHostedMiddlewareResponse,
  renderMiddlewareVariantResponse,
} from "../lib/redirection-middleware";
import { normalizeClickInput } from "../lib/click-input";
import { computeVisitorCode } from "../lib/click-flow-select";
import type { MiddlewareRoutingRule } from "../../shared/middleware-routing";
import {
  assembleBuiltInModularLandingHtml,
  assembleModularLandingHtml,
  fetchTemplateSkeleton,
} from "../lib/landing-template-assembler";
import { validateMiddlewareTarget } from "../lib/redirection-middleware";
import { queryAll, queryOne } from "../infra/db";
import { readThroughKvJson } from "../infra/cache";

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

async function handleCtaBeacon(c: {
  req: { text: () => Promise<string> };
  env: Env;
  executionCtx: { waitUntil: (p: Promise<unknown>) => void };
  header: (name: string, value: string) => void;
  body: (data: null, status: 204) => Response;
}) {
  try {
    const raw = await c.req.text();
    if (raw && raw.length <= 2048) {
      const parsed = JSON.parse(raw) as {
        click_id?: unknown;
        offer_id?: unknown;
        campaign_id?: unknown;
        landing_id?: unknown;
        ts?: unknown;
      };
      const clickId = typeof parsed.click_id === "string" ? parsed.click_id.trim() : "";
      if (clickId.length > 0 && clickId.length <= 128) {
        c.header("X-Beacon-Accepted", "1");
        const offerId = typeof parsed.offer_id === "string" ? parsed.offer_id.trim().slice(0, 128) : "";
        const campaignId = typeof parsed.campaign_id === "string" ? parsed.campaign_id.trim().slice(0, 128) : "";
        const landingId = typeof parsed.landing_id === "string" ? parsed.landing_id.trim().slice(0, 128) : "";
        const ts = typeof parsed.ts === "number" && Number.isFinite(parsed.ts) ? parsed.ts : Date.now();
        const clickAe = c.env.CLICK_AE;
        if (clickAe && typeof clickAe.writeDataPoint === "function") {
          const writePromise = Promise.resolve().then(() => {
            clickAe.writeDataPoint({
              blobs: ["cta_beacon", clickId, campaignId, offerId, landingId],
              doubles: [ts, 1],
              indexes: [campaignId || clickId],
            });
          });
          try {
            c.executionCtx.waitUntil(writePromise);
          } catch {
            /* app.request tests have no execution context; writePromise still runs */
          }
        }
      }
    }
  } catch {
    /* sendBeacon 容错：畸形载荷不阻塞、不报错 */
  }
  return c.body(null, 204);
}

export function createCtaRouter(options: CtaRouterOptions = {}) {
  const route = protectedRouter();
  // Phase 1.4: 着陆页直跳模式下的轻量异步打点端点（navigator.sendBeacon 默认 text/plain 或 application/json）
  route.post("/beacon", handleCtaBeacon);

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

async function loadRegisteredTargetHosts(env: Env): Promise<string[]> {
  if (!env.DB) return [];
  const loadFromDb = async (): Promise<string[]> => {
    const [offers, landings] = await Promise.all([
      queryAll<{ url: string | null }>(env.DB!, "SELECT url FROM offers WHERE status='active' AND archived_at IS NULL"),
      queryAll<{ url: string | null }>(
        env.DB!,
        "SELECT url FROM landings WHERE state='active' AND archived_at IS NULL AND url IS NOT NULL",
      ),
    ]);
    const hosts = new Set<string>();
    for (const row of [...offers, ...landings]) {
      if (!row.url) continue;
      try {
        const h = new URL(row.url).hostname.toLowerCase().replace(/\.+$/, "");
        if (h) hosts.add(h);
      } catch {
        /* 忽略含占位符的非标准主机 */
      }
    }
    return [...hosts];
  };
  if (env.DOMAIN_CONFIG_CACHE) {
    return readThroughKvJson(env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1", 300, loadFromDb).catch(loadFromDb);
  }
  return loadFromDb();
}

/**
 * 托管中间页 `/lp-go?url=<encoded>`（形态 A）：
 * - 若配置了 `middlewareAllowedHosts`：严格校验目标主机在白名单内；
 * - 若未配置：默认自动以 D1 中已登记 active Offer / Landing 域名作为隐式白名单（防开放重定向跳板），
 *   仅在无 DB 的单元测试环境下回落纯粹的 https 协议守卫。
 */

async function loadMiddlewareRoutingConfig(env: Env): Promise<{
  allowedHosts: string[];
  rules: MiddlewareRoutingRule[];
}> {
  let allowedHosts: string[] = [];
  let rules: MiddlewareRoutingRule[] = [];
  try {
    const rt = await loadRuntimeSettings(env);
    allowedHosts = parseAllowedHosts(rt.main.middlewareAllowedHosts ?? "");
    rules = rt.main.middlewareRoutingRules ?? [];
  } catch {
    /* 设置不可读时回落默认保护 */
  }
  if (!allowedHosts.length && env.DB) {
    allowedHosts = await loadRegisteredTargetHosts(env).catch(() => []);
  }
  return { allowedHosts, rules };
}

function recordMiddlewareAbHit(
  c: { env: Env; executionCtx?: { waitUntil?: (p: Promise<unknown>) => void } },
  matched: NonNullable<ReturnType<typeof evaluateMiddlewareRouting>>,
  normalized: ReturnType<typeof normalizeClickInput>,
): void {
  const clickAe = c.env.CLICK_AE;
  if (!clickAe) return;
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = c.executionCtx;
    if (ctx?.waitUntil) {
      waitUntil = ctx.waitUntil.bind(ctx);
    }
  } catch {
    /* Hono Context without ExecutionContext in unit tests */
  }
  const country = normalized.values.country?.state === "available" ? normalized.values.country.value : "";
  const writePromise = Promise.resolve().then(() => {
    clickAe.writeDataPoint({
      blobs: ["middleware_ab", matched.rule.id, matched.variant.id, matched.variant.mode, country],
      doubles: [Date.now(), 1],
      indexes: [matched.rule.id],
    });
  });
  if (waitUntil) {
    waitUntil(writePromise);
  }
}

async function resolveMiddlewareMatchedVariant(
  c: {
    req: {
      url: string;
      raw: Request;
      query: (name: string) => string | undefined;
      header: (name: string) => string | undefined;
    };
    env: Env;
    executionCtx?: { waitUntil?: (p: Promise<unknown>) => void };
  },
  rules: MiddlewareRoutingRule[],
) {
  const cf = (c.req.raw as Request & { cf?: Record<string, unknown> }).cf;
  const countryFallback = c.req.header("cf-ipcountry") ?? undefined;
  const normalized = normalizeClickInput({
    url: new URL(c.req.url),
    headers: c.req.raw.headers,
    cf: cf ?? (countryFallback ? { country: countryFallback } : undefined),
  });
  const clickId = c.req.query("click_id") || c.req.query("subid") || "";
  const seed =
    clickId || (await computeVisitorCode(c.req.header("cf-connecting-ip") ?? "", c.req.header("user-agent") ?? ""));
  const matched = evaluateMiddlewareRouting(rules, normalized, seed);
  if (matched) {
    recordMiddlewareAbHit(c, matched, normalized);
  }
  return matched;
}

interface CachedLandingTemplate {
  html: string | null;
  template_url: string | null;
  modular_content_json: string | null;
}

async function resolveMiddlewareLandingHtml(
  env: Env,
  landingId: string,
  checkedTargetUrl: string,
): Promise<string | null> {
  const load = async (): Promise<CachedLandingTemplate | null> => {
    if (!env.DB) return null;
    return queryOne<CachedLandingTemplate>(
      env.DB,
      "SELECT html, template_url, modular_content_json FROM landings WHERE id = ? AND archived_at IS NULL",
      [landingId],
    );
  };
  const row = env.LANDING_PAGE_CACHE
    ? await readThroughKvJson<CachedLandingTemplate | null>(
        env.LANDING_PAGE_CACHE,
        `middleware:landing:${landingId}:v1`,
        300,
        load,
      ).catch(load)
    : await load();
  if (!row) return null;

  if (row.template_url) {
    const skeleton = await fetchTemplateSkeleton(row.template_url);
    if (skeleton) {
      return assembleModularLandingHtml(skeleton, row.modular_content_json, checkedTargetUrl);
    }
  }
  if (row.modular_content_json) {
    const builtIn = await assembleBuiltInModularLandingHtml(row.modular_content_json, checkedTargetUrl);
    if (builtIn) return builtIn;
  }
  return row.html ?? null;
}

export function createHostedMiddlewareRouter() {
  const route = protectedRouter();
  route.get("/", async (c) => {
    const target = c.req.query("url");
    const { allowedHosts, rules } = await loadMiddlewareRoutingConfig(c.env);
    if (rules.length > 0) {
      const matched = await resolveMiddlewareMatchedVariant(c, rules);
      if (matched) {
        let resolvedLandingHtml: string | null = null;
        if (matched.variant.mode === "landing_page" && !matched.variant.html && matched.variant.landingId) {
          const checked = validateMiddlewareTarget(target, allowedHosts);
          if (checked.ok) {
            resolvedLandingHtml = await resolveMiddlewareLandingHtml(c.env, matched.variant.landingId, checked.url);
          }
        }
        return renderMiddlewareVariantResponse(matched.variant, target, allowedHosts, resolvedLandingHtml);
      }
    }
    return renderHostedMiddlewareResponse(target, allowedHosts);
  });
  return route;
}
