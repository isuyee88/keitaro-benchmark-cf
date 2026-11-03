import { Hono } from "hono";
import { logger } from "hono/logger";
import { timing } from "hono/timing";

import type { Env } from "./types";
import { health } from "./routes/health";

// src/app.ts：new Hono，可测（测试直接 import 本实例 + app.request()）。
// M1 只挂 /api/health；业务路由（click/CRUD/...）M2-M4 逐步加。
export const app = new Hono<{ Bindings: Env }>();

app.use("*", logger());
app.use("*", timing());

app.route("/api/health", health);

// 兜底 404（落在 assets 之外的非静态路径）——@generated 之外的普通文案。
app.notFound((c) => c.json({ ok: false, status: 404 }, 404));