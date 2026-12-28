/**
 * Slim Data-Plane Hono router for Worker A (`keitaro-benchmark-cf`, #1899 Stage 2).
 *
 * Mounts ONLY high-frequency tracking, landing delivery, CTA, postback, health, and live-config
 * origin routes. Zero admin routes, zero reports, zero Cron, zero networks, zero `zod`.
 * Unmatched control-plane / SPA requests on shared domains (e.g. `p.isuyee.com`) are forwarded
 * cleanly over Cloudflare Service Binding `env.ADMIN_WORKER` to Worker B (`keitaro-benchmark-admin`).
 *
 * @module src/app-click
 */

import { Hono } from "hono";
import { timing } from "hono/timing";

import type { Env } from "./types";
import { health } from "./routes/health";
import { click } from "./routes/click";
import { clickApi } from "./routes/click-api";
import { createCtaRouter, createHostedMiddlewareRouter, createLandingBridgeRouter } from "./routes/cta";
import { landingGate } from "./routes/landing-gate";
import { ctaVisitorBinding } from "./lib/cta-visitor-binding";
import { readTrustedCapture } from "./lib/progression-capture";
import { postback } from "./routes/postback";
import { createLiveConfigServeRoute } from "./routes/livecfg-serve";
import { noStoreIfAbsent } from "./lib/cache";
import { requestLogger } from "./lib/request-log";
import { createHostPolicyMiddleware, isAssetPath, isServicePath, type HostPolicy } from "./lib/host-policy";
import { isLikelyProbeNotFoundPath, isLocalViteDevModuleRequest } from "./lib/probe-guard";
import { createLandingSiteRouter } from "./modules/landings/site-routes";
import { createLandingMediaPublicRouter } from "./modules/landings/media-public-routes";
import { mountLegalPages } from "./routes/legal-pages";
import { createDbUsage, formatDbUsage, wrapDbWithUsage } from "./infra/db/usage";

export type ClickAppEnv = { Bindings: Env; Variables: { hostPolicy: HostPolicy } };
export const clickApp = new Hono<ClickAppEnv>();

function isSpaOrAssetRequest(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (path === "/api" || path.startsWith("/api/") || path === "/t/e") return false;
  return true;
}

function isAdminBlockedByPolicy(policy: HostPolicy | undefined, path: string): boolean {
  if (!policy?.matched || !policy.served || policy.adminDashboardAllowed) return false;
  return !isAssetPath(path) && !isServicePath(path);
}

async function forwardToAdminWorker(
  adminWorker: NonNullable<Env["ADMIN_WORKER"]>,
  rawRequest: Request,
  policy: HostPolicy | undefined,
): Promise<Response> {
  const upstream = await adminWorker.fetch(rawRequest);
  // Service Binding responses in workerd carry immutable headers; clone into a mutable Response so
  // downstream timing()/noStoreIfAbsent() middleware never throws TypeError: Can't modify immutable headers.
  const headers = new Headers(upstream.headers);
  if (policy?.noindex && !headers.has("X-Robots-Tag")) {
    headers.set("X-Robots-Tag", "noindex");
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

async function serveFromAssets(
  assets: NonNullable<Env["ASSETS"]>,
  rawRequest: Request,
  policy: HostPolicy | undefined,
): Promise<Response> {
  const assetReq = new Request(rawRequest.url, {
    method: rawRequest.method,
    headers: rawRequest.headers,
  });
  const assetRes = await assets.fetch(assetReq);
  const headers = new Headers(assetRes.headers);
  if (policy?.noindex && !headers.has("X-Robots-Tag")) {
    headers.set("X-Robots-Tag", "noindex");
  }
  return new Response(assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

async function forwardControlPlaneRequest(
  env: Env,
  rawRequest: Request,
  path: string,
  policy: HostPolicy | undefined,
): Promise<Response | null> {
  const assets = isSpaOrAssetRequest(rawRequest.method, path) ? env.ASSETS : undefined;
  if (!env.ADMIN_WORKER) {
    return assets ? serveFromAssets(assets, rawRequest, policy) : null;
  }
  try {
    const res = await forwardToAdminWorker(env.ADMIN_WORKER, rawRequest, policy);
    if (res.status === 503 && assets) {
      return serveFromAssets(assets, rawRequest, policy);
    }
    return res;
  } catch (err) {
    if (assets) return serveFromAssets(assets, rawRequest, policy);
    throw err;
  }
}

clickApp.use("*", requestLogger);
clickApp.use("*", timing());

// Scanner probe fast-404 before Host Policy, D1/KV, or ADMIN_WORKER forwarding.
clickApp.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const path = url.pathname;
  if (!isServicePath(path) && !isLocalViteDevModuleRequest(url, c.env) && isLikelyProbeNotFoundPath(path)) {
    return c.json({ ok: false, status: 404 }, 404);
  }
  return next();
});

clickApp.use("*", createHostPolicyMiddleware());
// Mount `*` legal pages middleware BEFORE specific routes so `routePath(c, -1)` in requestLogger resolves route templates.
mountLegalPages(clickApp);

clickApp.use("/api/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});
clickApp.use("/api/*", async (c, next) => {
  const token = (c.env as { D1_USAGE_TOKEN?: string }).D1_USAGE_TOKEN;
  const provided = c.req.header("x-d1-usage");
  if (!token || !provided || provided !== token || !c.env.DB) {
    await next();
    return;
  }
  const usage = createDbUsage();
  c.env = { ...c.env, DB: wrapDbWithUsage(c.env.DB, usage) };
  await next();
  // Preserve Worker B's x-d1-usage header when the request was forwarded to ADMIN_WORKER.
  if (!c.res.headers.has("x-d1-usage")) {
    const summary = formatDbUsage(usage);
    c.res.headers.set("x-d1-usage", summary);
    c.res.headers.append("Server-Timing", `db;desc="${summary}"`);
  }
});
clickApp.use("/c/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});
clickApp.use("/cta/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});

clickApp.route("/api/health", health);
clickApp.route("/click_api", clickApi);
clickApp.route("/c", click);
clickApp.route("/lp-redirect", createLandingBridgeRouter());
clickApp.route("/lp-go", createHostedMiddlewareRouter());
clickApp.route("/lp-gate", landingGate);
clickApp.route("/lp/media", createLandingMediaPublicRouter());
clickApp.get("/lp/smart-offer-demo", async (c) =>
  c.env.ADMIN_WORKER
    ? forwardToAdminWorker(c.env.ADMIN_WORKER, c.req.raw, c.get("hostPolicy"))
    : c.json({ ok: false, status: 404 }, 404),
);
clickApp.route("/lp", createLandingSiteRouter());
clickApp.route(
  "/cta",
  createCtaRouter({
    binding: ctaVisitorBinding,
    captureGeneration: async (env, capability) =>
      (
        await readTrustedCapture(env, {
          campaignId: capability.campaignId,
          flowId: capability.flowId,
          schemaRevision: capability.schemaRevision,
        })
      )?.generation ?? null,
  }),
);
clickApp.route("/api/postback", postback);
clickApp.route("/__livecfg/serve", createLiveConfigServeRoute());

/**
 * Fallback for non-data-plane paths (Admin API `/api/admin/*`, Reports `/api/report*`,
 * V1 API `/api/v1/*`, RUM `/api/rum`, Telemetry `/t/e`, Admin SPA `/`):
 * - Enforces probe-404 and tracking-domain `adminDashboardAllowed` host-policy gates first;
 * - Delegates legitimate control-plane traffic to Worker B via `env.ADMIN_WORKER` Service Binding;
 * - Falls back to Worker A's `env.ASSETS` binding for GET/HEAD SPA/asset requests when
 *   `ADMIN_WORKER` is unbound (CF Previews) or unavailable with 503 (local `vite preview` E2E).
 */
clickApp.notFound(async (c) => {
  const url = new URL(c.req.url);
  const path = url.pathname;
  const isProbe = !isLocalViteDevModuleRequest(url, c.env) && isLikelyProbeNotFoundPath(path);
  const policy = c.get("hostPolicy");
  if (isProbe || isAdminBlockedByPolicy(policy, path)) {
    return c.json({ ok: false, status: 404 }, 404);
  }
  const forwarded = await forwardControlPlaneRequest(c.env, c.req.raw, path, policy);
  return forwarded ?? c.json({ ok: false, status: 404 }, 404);
});
