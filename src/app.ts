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
import { systemStatus } from "./routes/system-status";
import { adminBranding, branding } from "./routes/branding";
import { runtime } from "./routes/runtime";
import { archive } from "./routes/archive";
import { exports } from "./routes/exports";
import { requireAdmin } from "./lib/auth";
import { noStoreIfAbsent } from "./lib/cache";
import { ENTITY_NAMES } from "./lib/entities";
import { requestLogger } from "./lib/request-log";
import { createHostPolicyMiddleware } from "./lib/host-policy";
import { analyticsProgression } from "./routes/analytics-progression";
import { reportProgression, reportProgressionDiagnostic } from "./routes/report-progression";
import { flowFavourites } from "./routes/flow-favourites";

// src/app.ts：new Hono，可测（测试直接 import 本实例 + app.request()）。
// M1 只挂 /api/health；M2 挂 点击(/c/) + 回传(/api/postback)；M3.3 挂报表(/api/report)；M3.4 挂归因(/api/attribution)。
export const app = new Hono<{ Bindings: Env }>();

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
app.route("/api/admin/branding", adminBranding);
app.route("/api/admin/system/status", systemStatus);
app.route("/api/admin/archive", archive);
app.route("/api/admin/exports", exports);
app.route("/api/admin/flows", flowFavourites);
app.route("/api/admin/campaigns", campaignClickApi);
for (const name of ENTITY_NAMES) app.route(`/api/admin/${name}`, entityRoutes(name));

// 兜底 404（落在 assets 之外的非静态路径）——@generated 之外的普通文案。
app.notFound((c) => c.json({ ok: false, status: 404 }, 404));
