// routes/settings.ts —— M6.4 设置读写（/api/admin/settings）。
// GET  /            → 全部设置（代码默认值 + D1 覆盖）
// PUT  /:key        → 保存一页设置（key ∈ SETTINGS_SCHEMAS 白名单）
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
import { Hono } from "hono";

import type { Env } from "../types";
import {
  SETTINGS_KEYS,
  isSettingsKey,
  mergeStoredSettings,
  parseSettingsValue,
  type SettingsKey,
} from "../lib/settings";
import { buildRuntimeSettings, putRuntimeSettings, refreshRuntimeSettings } from "../lib/runtime-settings";

export const settings = new Hono<{ Bindings: Env }>();

async function readRows(env: Env): Promise<Array<{ key: string; value: string }>> {
  const res = await env.DB.prepare("SELECT key, value FROM app_settings").all<{ key: string; value: string }>();
  return res.results ?? [];
}

settings.get("/", async (c) => {
  // 响应含 POSTBACK_KEY（管理员需要复制）；禁止任何中间层缓存。
  c.header("Cache-Control", "no-store");
  try {
    const rows = await readRows(c.env);
    // 顺带回填运行时快照（点击热路径只读 KV，不查 D1）。
    await putRuntimeSettings(c.env, buildRuntimeSettings(rows));
    return c.json({
      ok: true,
      keys: SETTINGS_KEYS,
      settings: mergeStoredSettings(rows),
      // 管理端回传地址由前端用当前 origin 拼接；key 只给已鉴权的管理员。
      postback: { path: "/api/postback", key: c.env.POSTBACK_KEY ?? "", method: "POST" },
    });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "settings query failed" }, 502);
  }
});

settings.put("/:key", async (c) => {
  c.header("Cache-Control", "no-store");
  const key = c.req.param("key");
  if (!isSettingsKey(key)) {
    return c.json({ ok: false, status: 400, error: `unknown settings key: ${key}` }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }

  let value: Record<string, unknown>;
  try {
    value = parseSettingsValue(key as SettingsKey, body);
  } catch (e: any) {
    return c.json(
      {
        ok: false,
        status: 400,
        error: "validation failed",
        issues: (e?.issues ?? []).map((i: any) => ({ path: (i.path ?? []).join("."), message: i.message })),
      },
      400
    );
  }

  try {
    await c.env.DB.prepare(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
    )
      .bind(key, JSON.stringify(value))
      .run();
    // 写穿运行时快照：下次点击立即读到新值；缓存写失败不阻断保存（loadRuntimeSettings 会降级默认值）。
    await refreshRuntimeSettings(c.env);
    return c.json({ ok: true, key, value });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "settings write failed" }, 502);
  }
});
