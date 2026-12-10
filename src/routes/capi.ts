// routes/capi.ts —— 广告平台转化回传管理 API（#542）。
// 挂载点：/api/admin/integrations/capi（全局 requireAdmin 已在 src/app.ts 覆盖 /api/admin/*）。
//
// GET   /          状态：配置（无密钥）+ 令牌是否已由 env secret 注入 + 最近日志
// PUT   /          保存某平台配置（zod strict；token/secret 键一律拒绝，密钥只走 env）
// POST  /test      发送一条合成测试事件（不推进游标）
// POST  /dispatch  同步游标之后的 approved 转化到已启用平台（单平台或 all）
// GET   /logs      最近 CAPI 出站日志（admin_logs, category=capi）
import { Hono } from "hono";
import type { D1Database } from "@cloudflare/workers-types";

import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { mainSettingsSchema } from "../lib/settings";
import {
  CAPI_PLATFORMS,
  capiTokenConfigured,
  createD1CapiStore,
  parsePlatformInput,
  readCapiConfig,
  recentCapiLogs,
  runCapiDispatch,
  saveCapiConfig,
  sendTestEvent,
  capiSecretEnv,
  type CapiPlatform,
  type DispatchSummary,
} from "../lib/capi";

export const capi = new Hono<{ Bindings: Env }>();

function isPlatform(value: unknown): value is CapiPlatform {
  return typeof value === "string" && (CAPI_PLATFORMS as readonly string[]).includes(value);
}

function zodIssues(error: unknown): Array<{ path: string; message: string }> {
  return ((error as { issues?: Array<{ path: Array<string | number>; message: string }> })?.issues ?? []).map(
    (issue) => ({ path: issue.path.join("."), message: issue.message }),
  );
}

async function readCurrency(db: D1Database): Promise<string> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = 'main'");
    if (row) return mainSettingsSchema.parse(JSON.parse(row.value)).currency;
  } catch {
    // fall through
  }
  return "USD";
}

capi.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  try {
    const config = await readCapiConfig(c.env.DB);
    const logs = await recentCapiLogs(c.env.DB, 10);
    return c.json({
      ok: true,
      config,
      tokens: {
        facebook: capiTokenConfigured(c.env, "facebook"),
        tiktok: capiTokenConfigured(c.env, "tiktok"),
        google: capiTokenConfigured(c.env, "google"),
      },
      logs,
    });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "capi status unavailable" }, 502);
  }
});

capi.put("/", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const platform = (body as { platform?: unknown })?.platform;
  if (!isPlatform(platform))
    return c.json({ ok: false, status: 400, error: "platform must be facebook, tiktok or google" }, 400);
  const dangerous = /(?:token|secret|password|apikey|api_key)/i;
  for (const [key, value] of Object.entries((body as Record<string, unknown>) ?? {})) {
    if (key === "platform") continue;
    if (dangerous.test(key) || (typeof value === "string" && dangerous.test(value))) {
      return c.json(
        {
          ok: false,
          status: 400,
          error: "secrets must be injected via env (.dev.vars / wrangler secret); never stored in settings",
        },
        400,
      );
    }
  }
  let parsed;
  try {
    const { platform: _platform, ...rest } = (body ?? {}) as Record<string, unknown>;
    parsed = parsePlatformInput(rest);
  } catch (e: any) {
    return c.json({ ok: false, status: 400, error: "validation failed", issues: zodIssues(e) }, 400);
  }
  if (parsed.enabled && !parsed.sourceId) {
    return c.json({ ok: false, status: 400, error: "source id is required when the platform is enabled" }, 400);
  }
  try {
    const config = await readCapiConfig(c.env.DB);
    // 只合并白名单字段；游标由 dispatch 维护，不从这里写入。
    const next = {
      ...config,
      [platform]: {
        ...config[platform],
        ...parsed,
        cursor: config[platform].cursor,
        cursorId: config[platform].cursorId,
      },
    };
    await saveCapiConfig(c.env.DB, next);
    return c.json({
      ok: true,
      config: next,
      tokens: { facebook: capiTokenConfigured(c.env, "facebook"), tiktok: capiTokenConfigured(c.env, "tiktok") },
    });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "capi config save failed" }, 502);
  }
});

capi.post("/test", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const platform = (body as { platform?: unknown })?.platform;
  if (!isPlatform(platform))
    return c.json({ ok: false, status: 400, error: "platform must be facebook, tiktok or google" }, 400);
  try {
    const config = await readCapiConfig(c.env.DB);
    const currency = await readCurrency(c.env.DB);
    const result = await sendTestEvent(capiSecretEnv(c.env), platform, config, currency);
    if (result.error === "not-configured") {
      return c.json({ ok: false, status: 409, error: "CAPI not configured (enable + source id + env token)" }, 409);
    }
    if (!result.ok) {
      return c.json(
        { ok: false, status: 502, error: `provider rejected: ${result.error ?? `HTTP ${result.status}`}` },
        502,
      );
    }
    return c.json({ ok: true, platform, status: result.status, eventId: result.eventIds[0] });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "capi test failed" }, 502);
  }
});

capi.post("/dispatch", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: { platform?: unknown; since?: unknown; limit?: unknown } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const platformValue = body.platform ?? "all";
  if (platformValue !== "all" && !isPlatform(platformValue)) {
    return c.json({ ok: false, status: 400, error: "platform must be facebook, tiktok or all" }, 400);
  }
  const since = typeof body.since === "string" && !Number.isNaN(Date.parse(body.since)) ? body.since : undefined;
  const limit = typeof body.limit === "number" && Number.isInteger(body.limit) ? body.limit : undefined;
  if (since !== undefined && Date.parse(since) > Date.now() + 60_000) {
    return c.json({ ok: false, status: 400, error: "since must not be in the future" }, 400);
  }
  try {
    const config = await readCapiConfig(c.env.DB);
    const currency = await readCurrency(c.env.DB);
    const platforms: CapiPlatform[] = platformValue === "all" ? [...CAPI_PLATFORMS] : [platformValue];
    const summaries: DispatchSummary[] = [];
    for (const platform of platforms) {
      summaries.push(
        await runCapiDispatch(
          capiSecretEnv(c.env),
          platform,
          config,
          currency,
          { since, limit, now: Date.now },
          createD1CapiStore(c.env.DB),
        ),
      );
    }
    const notConfigured = summaries.filter((s) => s.error === "not-configured");
    if (notConfigured.length === summaries.length) {
      const platform = summaries[0].platform;
      return c.json(
        { ok: false, status: 409, error: `CAPI not configured (enable ${platform} + source id + env token)` },
        409,
      );
    }
    return c.json({ ok: true, summaries });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "capi dispatch failed" }, 502);
  }
});

capi.get("/logs", async (c) => {
  c.header("Cache-Control", "no-store");
  const requested = Number(c.req.query("limit"));
  try {
    return c.json({ ok: true, logs: await recentCapiLogs(c.env.DB, Number.isInteger(requested) ? requested : 10) });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "capi logs unavailable" }, 502);
  }
});
