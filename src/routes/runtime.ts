// /api/runtime/* —— 管理端设置中可公开的最小运行时投影（展示币种 + 自定义指标定义）。
// 报表页无需携带 admin token 即可渲染正确币种与自定义列；敏感设置仍只走 /api/admin/settings。
import { Hono } from "hono";

import type { Env } from "../types";
import { loadRuntimeSettings } from "../lib/runtime-settings";

export const runtime = new Hono<{ Bindings: Env }>();

runtime.get("/currency", async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ ok: true, currency: settings.main.currency });
});

// #14：自定义指标公式的只读投影（名称/公式/格式/小数位，无其他设置内容）。
runtime.get("/custom-metrics", async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ ok: true, items: settings.customMetrics });
});
