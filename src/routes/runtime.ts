// /api/runtime/* —— 展示币种有意公开；自定义公式是受管理员鉴权保护的运营配置。
import { Hono } from "hono";

import type { Env } from "../types";
import { adminClaimsOf, isAdministratorClaims, requireAdmin } from "../lib/auth";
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

// #463：币种与报表时区同属展示投影，一次读取返回两者（图表轴按 timezone 渲染，而不是 UTC）。
runtime.get("/currency", async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({
    ok: true,
    currency: settings.main.currency,
    timezone: settings.main.reportTimezone,
    moneyDecimals: settings.main.moneyDecimals,
  });
});

// #14：自定义指标公式的只读投影（名称/公式/格式/小数位，无其他设置内容）。
runtime.get("/custom-metrics", requireAdmin, async (c) => {
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, items: settings.customMetrics });
});

/** #881 Phase 3：管理端单接口边缘首屏预取，合并 auth/me + currency + timezone + customMetrics，减少 SPA 初始化串行瀑布。 */
export const adminBootstrap = new Hono<{ Bindings: Env }>();
adminBootstrap.get("/", async (c) => {
  const claims = adminClaimsOf(c);
  const settings = await loadRuntimeSettings(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({
    ok: true,
    me: claims
      ? {
          ok: true,
          sub: claims.sub,
          role: isAdministratorClaims(claims) ? "administrator" : (claims.role ?? null),
          permissions: claims.permissions,
        }
      : null,
    currency: settings.main.currency,
    timezone: settings.main.reportTimezone,
    moneyDecimals: settings.main.moneyDecimals,
    customMetrics: settings.customMetrics,
  });
});
