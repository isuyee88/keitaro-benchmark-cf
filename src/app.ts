import { Hono, type MiddlewareHandler } from "hono";
import { timing } from "hono/timing";

import type { Env } from "./types";
import { health } from "./routes/health";
import { click } from "./routes/click";
import { clickApi } from "./routes/click-api";
import { campaignClickApi } from "./routes/campaign-click-api";
import { createCtaRouter, createHostedMiddlewareRouter, createLandingBridgeRouter } from "./routes/cta";
import { landingGate } from "./routes/landing-gate";
import { ctaVisitorBinding } from "./lib/cta-visitor-binding";
import { readTrustedCapture } from "./lib/progression-capture";
import { progressionCapture } from "./routes/progression-capture";
import { postback } from "./routes/postback";
import { report } from "./routes/report";
import { attribution } from "./routes/attribution";
import { stats } from "./routes/stats";
import { dashboard } from "./routes/dashboard";
import { clicks } from "./routes/clicks";
import { conversions } from "./routes/conversions";
import { adminRollup } from "./routes/admin-rollup";
import { adminLogs } from "./routes/admin-logs";
import { rum } from "./routes/rum";
import { trackingLinks } from "./routes/tracking-links";
import { auth } from "./routes/auth";
import { entityRoutes } from "./routes/admin";
import { adminNetworksSync } from "./routes/admin-networks-sync";
import { settings } from "./routes/settings";
import { users } from "./routes/users";
import { maintenance } from "./routes/maintenance";
import { privacy } from "./routes/privacy";
import { simulate } from "./routes/simulate";
import { createLiveConfigServeRoute } from "./routes/livecfg-serve";
import { systemStatus } from "./routes/system-status";
import { cacheHitMetrics } from "./routes/cache-hit-metrics";
import { adminNotifications } from "./routes/admin-notifications";
import { adminRum } from "./routes/admin/rum";
import { alarmRules } from "./routes/alarm-rules";
import { proposals } from "./routes/proposals";
import { feishuCallback } from "./routes/feishu-callback";
import { placementTelemetry } from "./routes/placement-telemetry";
import { placements } from "./routes/placements";
import { adminBranding, branding } from "./routes/branding";
import { adminBootstrap, runtime } from "./routes/runtime";
import { loadRuntimeSettings } from "./lib/runtime-settings";
import { collectEdgeFp, edgeFpInlineScript, isEdgeFpInjectionEnabled } from "./lib/edge-fp";
import { archive } from "./routes/archive";
import { exports } from "./routes/exports";
import { capi } from "./routes/capi";
import { apiKeys } from "./routes/admin/api-keys";
import { overview } from "./routes/v1/overview";
import { v1Router } from "./routes/v1";
import { sloRouter } from "./routes/slo";
import { requireAdmin } from "./lib/auth";
import { noStoreIfAbsent } from "./lib/cache";
import { ENTITY_NAMES } from "./lib/entities";
import { requestLogger } from "./lib/request-log";
import { createHostPolicyMiddleware, isAssetPath, isServicePath, type HostPolicy } from "./lib/host-policy";
import { analyticsProgression } from "./routes/analytics-progression";
import { reportProgression, reportProgressionDiagnostic } from "./routes/report-progression";
import { flowFavourites } from "./routes/flow-favourites";
import { cost } from "./routes/cost";
import { ipDbs } from "./routes/ip-dbs";
import { flowCapabilities } from "./routes/flow-capabilities";
import { createLandingTemplatesRouter } from "./modules/landings/template-routes";
import { createLandingSiteRouter } from "./modules/landings/site-routes";
import { createLandingMediaPublicRouter } from "./modules/landings/media-public-routes";
import { createDbUsage, formatDbUsage, wrapDbWithUsage } from "./infra/db/usage";

// src/app.ts：new Hono，可测（测试直接 import 本实例 + app.request()）。
// M1 只挂 /api/health；M2 挂 点击(/c/) + 回传(/api/postback)；M3.3 挂报表(/api/report)；M3.4 挂归因(/api/attribution)。
// run_worker_first（wrangler.jsonc，数组）：除 isAssetPath 白名单（/assets/*、favicon/manifest）由资产层免费直出外，
// 所有请求先过 Worker；SPA 深链由 notFound 显式走 env.ASSETS，Host 策略（admin gate/catch/robots/noindex/https）
// 因此仍能看见真实入口。
export type AppEnv = { Bindings: Env; Variables: { hostPolicy: HostPolicy } };
export const app = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// #553 管理端安全响应头（P2）：SPA HTML（含 <div id="root"> 的 ASSETS 外壳）加
// CSP / X-Frame-Options / Referrer-Policy / X-Content-Type-Options / Permissions-Policy（#719 P1 补齐）。
//
// 设计取舍：
//   - 只命中管理端 SPA 外壳（孤立 `<div id="root">` marker），不动落地页/CTA 重定向页
//     （那些页面已有 no-referrer 等更严格的隐私头，tests 已固定其契约）。
//   - CSP 内联脚本采用内容哈希（'sha256-…'）：管理端 index.html 的首帧主题脚本不落
//     nonce/unsafe-inline 白名单之外；每请求由实际 HTML 计算，构建内容变化自动跟随。
//   - 不引入新的第三方域白名单扩大面：仅允许 Cloudflare Insights beacon 域名
//     （static.cloudflareinsights.com / cloudflareinsights.com，CF 平台注入）。
//   - Referrer-Policy 只 set-if-absent：保留既有 no-referrer（管理端同样更严格）。
//   - JWT localStorage 风险面评估（web/src/lib/auth.ts 注释自证）：管理会话 token 存
//     localStorage，CSP（script-src 'self'+哈希、frame-ancestors 'none'、base-uri 'self'、
//     form-action 'self'）是当前可用兜底；把 JWT 迁出 localStorage（HttpOnly cookie /
//     内存 token + refresh）是独立契约变更，另立事项，本票只闭合可立即落地的头。
// ---------------------------------------------------------------------------
const SPA_ROOT_MARKER = '<div id="root">';
const INLINE_SCRIPT_SOURCE = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
const CF_INSIGHTS_SCRIPT = "https://static.cloudflareinsights.com";
const CF_INSIGHTS_CONNECT = "https://cloudflareinsights.com";
const CSP_CACHE_MAX_ENTRIES = 16;
const cspHeaderCache = new Map<string, string>();

const ALLOWED_STATIC_ROOT_FILES = new Set(["/robots.txt", "/sitemap.xml", "/manifest.json", "/favicon.ico"]);
const HIDDEN_DOT_SEGMENT_RE = /(?:^|\/)\.(?!well-known(?:\/|$))/i;
const DEBUG_ENDPOINT_PROBE_RE =
  /(?:^|\/)(?:_profiler|_debugbar|__debug__|debug\/(?:vars|pprof|requests|events|default|config)|pprof|phpinfo|server-status|server-info|actuator|telescope|jolokia|elmah\.axd|trace\.axd|heapdump|threaddump|bedrock-?runtime|foundation-models|invoke)(?:\/|$)/i;
const PROBE_EXTENSION_RE =
  /\.(?:php|env|md|json|xml|yml|yaml|txt|map|sql|bak|ini|log|conf|config|cgi|asp|aspx|jsp|sh|py|rb|pl|tar|gz|zip|rar|7z)$/i;
const VITE_DEV_MODULE_PREFIXES = [
  "/web/src/",
  "/shared/",
  "/.wrangler/vite-cache/",
  "/node_modules/",
  "/@fs/",
  "/@id/",
];

function isLocalViteDevModuleRequest(url: URL, env: Env): boolean {
  const isLocalHost = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (!isLocalHost && env.ENVIRONMENT !== "local-fixture") return false;
  return VITE_DEV_MODULE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

/**
 * 识别明显属于扫描器/爬虫探测的非 SPA 路径（例如隐藏点文件 `/.npmrc`/`/.env`/`/.git`、调试端点 `/_profiler`/`/debug/vars`/`/phpinfo`/`/actuator`、`.php`/`.md`/`/@id/`/`/wp-*`），
 * 在进入 Host 策略与 `env.ASSETS.fetch()` 之前直接 404，避免把探测流量放大成 D1/KV/ASSETS 开销或触发误报转发。
 */
export function isLikelyProbeNotFoundPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  if (ALLOWED_STATIC_ROOT_FILES.has(lower) || isAssetPath(pathname)) return false;
  if (
    HIDDEN_DOT_SEGMENT_RE.test(lower) ||
    DEBUG_ENDPOINT_PROBE_RE.test(lower) ||
    lower.startsWith("/@id/") ||
    lower.startsWith("/wp-")
  ) {
    return true;
  }
  return PROBE_EXTENSION_RE.test(lower);
}

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const bytes = Array.from(new Uint8Array(digest));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=+$/, "");
}

function cspForHtml(_html: string, hashes: string[]): string {
  const scriptSrc = ["'self'", ...hashes.map((hash) => `'sha256-${hash}'`), CF_INSIGHTS_SCRIPT].join(" ");
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ${CF_INSIGHTS_CONNECT}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

async function resolveSpaCspHeader(html: string): Promise<string> {
  const scripts: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT_SOURCE)) scripts.push(match[1]);
  const cacheKey = scripts.join("\0");
  const cached = cspHeaderCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const hashes = await Promise.all(scripts.map((src) => sha256Base64(src)));
  const header = cspForHtml(html, hashes);
  if (cspHeaderCache.size >= CSP_CACHE_MAX_ENTRIES) {
    const oldestKey = cspHeaderCache.keys().next().value;
    if (oldestKey !== undefined) cspHeaderCache.delete(oldestKey);
  }
  cspHeaderCache.set(cacheKey, header);
  return header;
}

function createSecurityHeadersMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    const res = c.res;
    if (!res) return;
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("text/html")) return;
    // 只处理管理端 SPA 外壳（其他 HTML 有各自的隐私头契约）。
    const html = await res.text();
    const headers = new Headers(res.headers);
    if (html.includes(SPA_ROOT_MARKER)) {
      headers.set("Content-Security-Policy", await resolveSpaCspHeader(html));
      if (!headers.has("X-Frame-Options")) headers.set("X-Frame-Options", "DENY");
      if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "same-origin");
      if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
      // #719 P1：管理端不需要摄像头/麦克风/地理位置/支付等浏览器特权 API，显式拒绝全部。
      if (!headers.has("Permissions-Policy")) {
        headers.set(
          "Permissions-Policy",
          "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
        );
      }
    }
    // 必须重建 Response：读取过的 body 不能原样留给调用方（否则二次读取抛
    // "Body has already been read"）；非 SPA HTML 也一并重建以保持语义一致。
    c.res = new Response(html, { status: res.status, statusText: res.statusText, headers });
  };
}

app.use("*", requestLogger);
app.use("*", timing());
app.use("*", createSecurityHeadersMiddleware());
// 扫描探针快速 404（先于 Host 策略中间件，避免 /.env、/.npmrc、/wp-* 等探测消耗 D1/KV 或触发 ASSETS.fetch）。
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const path = url.pathname;
  if (!isServicePath(path) && !isLocalViteDevModuleRequest(url, c.env) && isLikelyProbeNotFoundPath(path)) {
    return c.json({ ok: false, status: 404 }, 404);
  }
  return next();
});
// #719 P1 结论（已实测否决）：曾尝试在此挂 hono/body-limit 作为全局兜底。该中间件的实现必须
// 完整读完/等流关闭才放行（见 node_modules/hono body-limit/index.js：逐块读到 done 或超限）。
// 本仓已有路由（如 progression-rollup-diagnostic.ts 的 parseAttempt）故意不等客户端 EOF、
// 边读边判、超限立即 reader.cancel()，专门防御「打开连接不关闭」的慢速/恶意客户端占住
// Worker。全局 body-limit 会卡在它前面等流关闭，实测使该路由的"不等 EOF 拒绝"测试挂死超时
// （progression-rollup-diagnostic.test.ts）。各路由已各自按自身风险做了合适的 body 处理
// （branding.ts 512KB 硬检查、本路由增量拒绝），不再引入全局中间件重复且冲突的兜底。

// #147 Host 策略（真实 Host 入口，安全优先）：admin_dashboard 入口 gate / catch_not_found 兜底 /
// allow_indexing robots / https_only(ssl_redirect)。未命中已登记 tracking 域时完全 passthrough。
app.use("*", createHostPolicyMiddleware());

// PERF1 分层缓存兜底：/api/* 与 /c/* 默认 no-store。
// 报表/财务/归因与管理侧先鉴权，HTTP 一律 no-store；内部 KV 聚合缓存不授予访问权限。
// 公开品牌资产在路由内单独声明缓存策略。
app.use("/api/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});
// #974 S1：D1 用量归因（**默认关闭**）。仅当请求带 `x-d1-usage` 且与 `D1_USAGE_TOKEN` 完全相同时，
// 才把本次请求的 DB 绑定换成计量包装，并在响应回 `x-d1-usage` + `Server-Timing: db;desc="q=.. r=.. w=.."`。
// 未配置 token / 未带头 / 值不等 → 不包装，行为与今天完全一致（零开销）。
// 注意：`first()` 不返回 meta，`rowsRead` 是下限；报表/列表等 `all()`/`batch()` 才是读放大大头。
app.use("/api/*", async (c, next) => {
  const token = (c.env as { D1_USAGE_TOKEN?: string }).D1_USAGE_TOKEN;
  const provided = c.req.header("x-d1-usage");
  if (!token || !provided || provided !== token || !c.env.DB) {
    await next();
    return;
  }
  const usage = createDbUsage();
  c.env = { ...c.env, DB: wrapDbWithUsage(c.env.DB, usage) };
  await next();
  const summary = formatDbUsage(usage);
  c.res.headers.set("x-d1-usage", summary);
  c.res.headers.append("Server-Timing", `db;desc="${summary}"`);
});
app.use("/c/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});
app.use("/cta/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});

app.route("/api/health", health);
app.route("/click_api", clickApi);
app.route("/c", click);
app.route("/lp-redirect", createLandingBridgeRouter());
app.route("/lp-go", createHostedMiddlewareRouter());
app.route("/lp-gate", landingGate);
// #543 K2 / #1194：Landing 站点资源公开服务（解包后按相对路径提供）。
// 直访 HTML 与 /lp/<alias> 共用同一渲染器：Offer 宏按该 LP 所属 Campaign 的默认 Offer 展开，
// CTA 指向 Campaign 点击入口 /c/<campaignId>（保留入站 query）——不再把发布契约的
// 字面量 `{offer}` 交给访客（审计 D8 F1 / P0-4）。
app.route("/lp/media", createLandingMediaPublicRouter());
app.route("/lp", createLandingSiteRouter());
app.route(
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
app.route("/api/postback", postback);
app.route("/api/report", report);
app.route("/api/report/progression", reportProgression);
app.route("/api/attribution", attribution);
app.route("/api/stats", stats);
app.route("/api/dashboard", dashboard);
app.route("/api/branding", branding);
app.route("/api/runtime", runtime);
// #1195 真实用户测量（RUM）采集端点：独立于 /api/admin/*（登录前首屏 LCP 也可上报）。
app.route("/api/rum", rum);
// #985 飞书交互审批回调必须挂在 /api/admin/* 之外，走独立 HMAC 签名与 5 分钟时间戳校验。
app.route("/api/callbacks/feishu", feishuCallback);
app.route("/t/e", placementTelemetry); // #1554 前端行为遥测采集端点（HMAC 验签 + Queue 削峰）
// #1192 D6 F4：对外只读 REST API（/api/v1/*），每路由内自挂 API key 鉴权（read:overview），
// 位于 /api/admin/* 守卫之外；返回非敏感只读汇总。
app.route("/api/v1/overview", overview);
// Phase 1 V1 三平面最小契约（/api/v1/capabilities, /analytics/query, /costs/ingest, /audit/:agentRunId）：
// 位于 /api/admin/* 守卫之外，由各路由按最小 scope 强制 requireApiKey。
app.route("/api/v1", v1Router);

// 管理侧：守卫先注册（仅 login 精确路径放行），再挂路由——未来新增 /api/admin/auth/* 自动受保护。
app.use("/api/admin/*", requireAdmin);
app.route("/api/admin/bootstrap", adminBootstrap);
app.route("/api/admin/auth", auth);
app.route("/api/admin/analytics/progression", analyticsProgression);
app.route("/api/admin/analytics/progression/read-diagnostic", reportProgressionDiagnostic);
app.route("/api/admin/analytics/progression/capture", progressionCapture);
app.route("/api/admin/clicks", clicks);
app.route("/api/admin/conversions", conversions);
app.route("/api/admin/rollup", adminRollup);
app.route("/api/admin/logs", adminLogs);
app.route("/api/admin/tracking-links", trackingLinks);
app.route("/api/admin/settings", settings);
app.route("/api/admin/users", users);
app.route("/api/admin/maintenance", maintenance);
app.route("/api/admin/privacy", privacy);
app.route("/api/admin/simulate", simulate);
app.route("/api/admin/branding", adminBranding);
app.route("/api/admin/system/status", systemStatus);
app.route("/api/admin/metrics/cache-hit", cacheHitMetrics);
app.route("/api/admin/notifications", adminNotifications);
app.route("/api/admin/rum", adminRum); // #1195 D9 F3：RUM 消费面只读概览（GET /api/admin/rum/summary）
app.route("/api/admin/alarm-rules", alarmRules);
app.route("/api/admin/proposals", proposals);
app.route("/api/admin/placements", placements); // #1554 媒体位统计、L1/L2/L3 止损规则与审计
app.route("/api/admin/integrations/capi", capi);
app.route("/api/admin/archive", archive);
app.route("/api/admin/exports", exports);
app.route("/api/admin/flows", flowFavourites);
app.route("/api/admin/campaigns", campaignClickApi);
app.route("/api/admin/cost", cost);
app.route("/api/admin/ip-dbs", ipDbs);
app.route("/api/admin/api-keys", apiKeys);
app.route("/api/admin/slo", sloRouter);
app.route("/api/admin/flow-capabilities", flowCapabilities);
app.route("/__livecfg/serve", createLiveConfigServeRoute());
app.route("/api/admin/landings/templates", createLandingTemplatesRouter());
app.route("/api/admin/networks", adminNetworksSync);
for (const name of ENTITY_NAMES) app.route(`/api/admin/${name}`, entityRoutes(name));

async function hydrateSpaHtml(response: Response, headers: Headers, env: Env): Promise<Response> {
  if (
    response.status !== 200 ||
    !(headers.get("content-type") ?? "").includes("text/html") ||
    !env.DOMAIN_CONFIG_CACHE
  ) {
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  try {
    const html = await response.text();
    if (!html.includes('<div id="root">')) {
      return new Response(html, { status: response.status, statusText: response.statusText, headers });
    }
    const settings = await loadRuntimeSettings(env);
    const safeJson = JSON.stringify({
      currency: settings.main.currency,
      timezone: settings.main.reportTimezone,
      moneyDecimals: settings.main.moneyDecimals,
    }).replace(/</g, "\\u003c");
    // #881 Phase 3：管理端边缘首屏预注入。保留既有 __TC_BOOTSTRAP__（时区/币种，e2e 契约），
    // 新增 gated 的 window.__DSH_INITIAL__（含品牌元数据），前端 bootstrap 优先读它减少首屏请求。
    // EDGE_FP_INJECTION=false 可一键回退（isEdgeFpInjectionEnabled 默认开）。
    let injected = `<script type="application/json" id="__TC_BOOTSTRAP__">${safeJson}</script>`;
    if (isEdgeFpInjectionEnabled(env)) {
      const payload = await collectEdgeFp(env, settings);
      injected += edgeFpInlineScript(payload);
    }
    const hydrated = html.replace("</head>", `${injected}</head>`);
    headers.delete("content-length");
    return new Response(hydrated, { status: response.status, statusText: response.statusText, headers });
  } catch {
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

// 兜底：service/API 路径保持 JSON 404；其余交给静态资产 binding（含 not_found_handling=SPA 深链）。
// Host 策略设置的 X-Robots-Tag 不会自动继承到 ASSETS 响应，这里显式复制（#147 安全语义）。
app.notFound(async (c) => {
  const url = new URL(c.req.url);
  const path = url.pathname;
  const isProbe = !isLocalViteDevModuleRequest(url, c.env) && isLikelyProbeNotFoundPath(path);
  if (isServicePath(path) || path === "/api" || isProbe) {
    return c.json({ ok: false, status: 404 }, 404);
  }
  const policy = c.get("hostPolicy");
  if (policy?.matched && policy.served && !policy.adminDashboardAllowed && !isAssetPath(path))
    return c.json({ ok: false, status: 404 }, 404);
  const assets = c.env.ASSETS;
  if (!assets) return c.json({ ok: false, status: 404 }, 404);
  const response = await assets.fetch(c.req.raw);
  const headers = new Headers(response.headers);
  if (policy?.noindex) headers.set("X-Robots-Tag", "noindex");
  return hydrateSpaHtml(response, headers, c.env);
});
