import { Hono } from "hono";
import { logger } from "hono/logger";
import { timing } from "hono/timing";

import type { Env } from "./types";
import { health } from "./routes/health";
import { click } from "./routes/click";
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

// src/app.ts：new Hono，可测（测试直接 import 本实例 + app.request()）。
// M1 只挂 /api/health；M2 挂 点击(/c/) + 回传(/api/postback)；M3.3 挂报表(/api/report)；M3.4 挂归因(/api/attribution)。
export const app = new Hono<{ Bindings: Env }>();

app.use(
  "*",
  logger((message) => {
    // Query strings may carry postback credentials and click tokens.
    console.log(message.replace(/(https?:\/\/[^?\s]+|\/[^?\s]+)\?[^\s]*/g, "$1"));
  }),
);
app.use("*", timing());

// PERF1 分层缓存兜底：/api/* 与 /c/* 默认 no-store。
// 可公开聚合读（report/stats）在路由内先写 public Cache-Control，本中间件不覆盖；
// 鉴权、CRUD、明细、postback、归因、健康探针与点击 302 全部落在默认 no-store。
app.use("/api/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});
app.use("/c/*", async (c, next) => {
  await next();
  noStoreIfAbsent(c);
});

app.route("/api/health", health);
app.route("/c", click);
app.route("/api/postback", postback);
app.route("/api/report", report);
app.route("/api/attribution", attribution);
app.route("/api/stats", stats);
app.route("/api/branding", branding);
app.route("/api/runtime", runtime);

// 管理侧：守卫先注册（仅 login 精确路径放行），再挂路由——未来新增 /api/admin/auth/* 自动受保护。
app.use("/api/admin/*", requireAdmin);
app.route("/api/admin/auth", auth);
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
for (const name of ENTITY_NAMES) app.route(`/api/admin/${name}`, entityRoutes(name));

// 兜底 404（落在 assets 之外的非静态路径）——@generated 之外的普通文案。
app.notFound((c) => c.json({ ok: false, status: 404 }, 404));
