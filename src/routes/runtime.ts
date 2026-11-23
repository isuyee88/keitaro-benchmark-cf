// /api/runtime/* —— 展示币种有意公开；自定义公式是受管理员鉴权保护的运营配置。
import { Hono } from "hono";

import type { Env } from "../types";
import { requireAdmin } from "../lib/auth";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { readGeoProfileOptions } from "../lib/geo-profiles";

export const runtime = new Hono<{ Bindings: Env }>();

// #253: Filters only needs a validated profile projection, never whole Settings.
runtime.get("/geo-profiles", requireAdmin, async (c) => {
  try {
    return c.json({ ok: true, items: await readGeoProfileOptions(c.env) });
  } catch {
    return c.json({ ok: false, code: "geo_profiles_unavailable", error: "Geo profiles unavailable" }, 503);
  }
});

runtime.get("/currency", async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, currency: settings.main.currency });
});

// #463：报表时区投影——图表轴标签按此时区渲染，而不是 UTC。
runtime.get("/timezone", async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, timezone: settings.main.reportTimezone });
});

// #14：自定义指标公式的只读投影（名称/公式/格式/小数位，无其他设置内容）。
runtime.get("/custom-metrics", requireAdmin, async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, items: settings.customMetrics });
});
