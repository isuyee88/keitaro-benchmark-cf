import { Hono } from "hono";
import { timing } from "hono/timing";

import type { Env } from "./types";
import { health } from "./routes/health";
import { click } from "./routes/click";
import { clickApi } from "./routes/click-api";
import { campaignClickApi } from "./routes/campaign-click-api";
import { createCtaRouter, createLandingBridgeRouter } from "./routes/cta";
import { ctaVisitorBinding } from "./lib/cta-visitor-binding";
import { readTrustedCapture } from "./lib/progression-capture";
import { progressionCapture } from "./routes/progression-capture";
import { postback } from "./routes/postback";
import { report } from "./routes/report";
import { attribution } from "./routes/attribution";
import { stats } from "./routes/stats";
import { clicks } from "./routes/clicks";
import { conversions } from "./routes/conversions";
import { adminRollup } from "./routes/admin-rollup";
import { adminLogs } from "./routes/admin-logs";
import { trackingLinks } from "./routes/tracking-links";
import { auth } from "./routes/auth";
import { entityRoutes } from "./routes/admin";
import { settings } from "./routes/settings";
import { users } from "./routes/users";
import { maintenance } from "./routes/maintenance";
import { systemStatus } from "./routes/system-status";
import { adminBranding, branding } from "./routes/branding";
import { runtime } from "./routes/runtime";
import { archive } from "./routes/archive";
import { exports } from "./routes/exports";
import { requireAdmin } from "./lib/auth";
import { noStoreIfAbsent } from "./lib/cache";
import { ENTITY_NAMES } from "./lib/entities";
import { requestLogger } from "./lib/request-log";
import { createHostPolicyMiddleware, isAssetPath, isServicePath, type HostPolicy } from "./lib/host-policy";
import { analyticsProgression } from "./routes/analytics-progression";
import { reportProgression, reportProgressionDiagnostic } from "./routes/report-progression";
import { flowFavourites } from "./routes/flow-favourites";
import { cost } from "./routes/cost";

// src/app.ts：new Hono，可测（测试直接 import 本实例 + app.request()）。
// M1 只挂 /api/health；M2 挂 点击(/c/) + 回传(/api/postback)；M3.3 挂报表(/api/report)；M3.4 挂归因(/api/attribution)。
// run_worker_first=true（wrangler.jsonc）：所有请求先过 Worker，静态资产与 SPA 深链由 notFound 显式
// 走 env.ASSETS；只有这样 Host 策略（admin gate/catch/robots/noindex/https）才能看见真实入口。
export type AppEnv = { Bindings: Env; Variables: { hostPolicy: HostPolicy } };
export const app = new Hono<AppEnv>();

app.use("*", requestLogger);
app.use("*", timing());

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
app.route("/api/branding", branding);
app.route("/api/runtime", runtime);

// /api/collect/ping：公开探针（M4 本机矩阵测边缘 RTT；R7 修订）。无鉴权、无 IP/UA/cookie、无 DB/DO/AE 读写。
// 返回 request.cf 的边缘时序元数据（缺失/非数字 → null），供 run-local.mjs 计算 rttDiffMs/rttRatio。R4：低滥用价值。
app.get("/api/collect/ping", (c) => {
  const cf = ((c.req.raw as Request & { cf?: Record<string, unknown> }).cf ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  const asn = typeof cf.asn === "number" && Number.isFinite(cf.asn) ? String(cf.asn) : str(cf.asn);
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      clientTcpRtt: num(cf.clientTcpRtt),
      clientQuicRtt: num(cf.clientQuicRtt),
      httpProtocol: str(cf.httpProtocol),
      colo: str(cf.colo),
      asn,
      asOrganization: str(cf.asOrganization),
    },
    200,
  );
});

// 管理侧：守卫先注册（仅 login 精确路径放行），再挂路由——未来新增 /api/admin/auth/* 自动受保护。
app.use("/api/admin/*", requireAdmin);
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
app.route("/api/admin/branding", adminBranding);
app.route("/api/admin/system/status", systemStatus);
app.route("/api/admin/archive", archive);
app.route("/api/admin/exports", exports);
app.route("/api/admin/flows", flowFavourites);
app.route("/api/admin/campaigns", campaignClickApi);
app.route("/api/admin/cost", cost);
for (const name of ENTITY_NAMES) app.route(`/api/admin/${name}`, entityRoutes(name));

// 兜底：service/API 路径保持 JSON 404；其余交给静态资产 binding（含 not_found_handling=SPA 深链）。
// Host 策略设置的 X-Robots-Tag 不会自动继承到 ASSETS 响应，这里显式复制（#147 安全语义）。
app.notFound(async (c) => {
  const path = new URL(c.req.url).pathname;
  if (isServicePath(path) || path === "/api") return c.json({ ok: false, status: 404 }, 404);
  const policy = c.get("hostPolicy");
  // 纵深防御：服务态且管理入口关闭的域，不得经 ASSETS SPA fallback 吐出管理外壳
  // （中间件已拦截入口与未知路径；这里兜住未来新增路径/中间件顺序变化）。
  // 静态资产（/assets/* 与显式白名单）不属于管理外壳，必须放行——否则跟踪域上脚本/图标全 404。
  if (policy?.matched && policy.served && !policy.adminDashboardAllowed && !isAssetPath(path))
    return c.json({ ok: false, status: 404 }, 404);
  const assets = c.env.ASSETS;
  if (!assets) return c.json({ ok: false, status: 404 }, 404);
  const response = await assets.fetch(c.req.raw);
  // 必须重建 Response：ASSETS 响应头是 immutable，后续中间件（timing/requestLogger）
  // 写入 Server-Timing 会抛 "Can't modify immutable headers" → 500（2026-11-16 生产实测）。
  const headers = new Headers(response.headers);
  if (policy?.noindex) headers.set("X-Robots-Tag", "noindex");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
});
