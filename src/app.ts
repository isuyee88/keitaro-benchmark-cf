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

// src/app.ts：new Hono，可测（测试直接 import 本实例 + app.request()）。
// M1 只挂 /api/health；M2 挂 点击(/c/) + 回传(/api/postback)；M3.3 挂报表(/api/report)；M3.4 挂归因(/api/attribution)。
export const app = new Hono<{ Bindings: Env }>();

app.use("*", logger());
app.use("*", timing());

app.route("/api/health", health);
app.route("/c", click);
app.route("/api/postback", postback);
app.route("/api/report", report);
app.route("/api/attribution", attribution);
app.route("/api/stats", stats);
app.route("/api/admin/clicks", clicks);

// 兜底 404（落在 assets 之外的非静态路径）——@generated 之外的普通文案。
app.notFound((c) => c.json({ ok: false, status: 404 }, 404));