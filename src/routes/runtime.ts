// /api/runtime/* —— 展示币种有意公开；自定义公式是受管理员鉴权保护的运营配置。
import { Hono } from "hono";

import type { Env } from "../types";
import { requireAdmin } from "../lib/auth";
import { loadRuntimeSettings } from "../lib/runtime-settings";

export const runtime = new Hono<{ Bindings: Env }>();

runtime.get("/currency", async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, currency: settings.main.currency });
});

// #14：自定义指标公式的只读投影（名称/公式/格式/小数位，无其他设置内容）。
runtime.get("/custom-metrics", requireAdmin, async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, items: settings.customMetrics });
});
