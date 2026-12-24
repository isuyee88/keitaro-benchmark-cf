// livecfg-serve.ts —— 受保护 live-config CDN 投递端点（Smart Tiered Cache 上级节点快照源）。
//
// 目的：让 `live-config` JSON 能经 Cloudflare CDN 缓存（Cache Rule + Smart Tiered Cache，父层跨 colo 命中），
// 从而把"冷 colo 首读"从回中心 KV/D1（~300-850ms）降到就近父层命中（~25-120ms）。
// 支持 `?format=snapshot` 返回 `{ version, token, config }` 信封，供冷 colo 直接回填本地 L1/L0。
// 鉴权：`?t=<token>`，token = base64url(HMAC-SHA256(CLICK_TOKEN_SECRET, "livecfg-serve:" + campaignId)).slice(0,16)。
import { Hono } from "hono";
import type { Env } from "../types";
import { readLiveClickConfigCached, readLiveClickConfigSnapshot } from "../lib/live-config-cache";
import { liveConfigServeToken } from "../lib/livecfg-serve-token";
import { safeEqual } from "../lib/auth";

export { liveConfigServeToken };

const SERVE_CACHE_CONTROL = "public, max-age=300, s-maxage=86400, stale-while-revalidate=86400";

export function createLiveConfigServeRoute() {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/:campaignId", async (c) => {
    const campaignId = c.req.param("campaignId");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(campaignId)) return c.json({ ok: false }, 400);
    if (!c.env.CLICK_TOKEN_SECRET) return c.json({ ok: false }, 503);
    const expected = await liveConfigServeToken(c.env.CLICK_TOKEN_SECRET, campaignId);
    if (!safeEqual(c.req.query("t") ?? "", expected)) return c.json({ ok: false }, 403);
    const isSnapshot = c.req.query("format") === "snapshot";
    if (isSnapshot) {
      const snapshot = await readLiveClickConfigSnapshot(c.env, campaignId, "primary");
      if (!snapshot) return c.json({ ok: false }, 404);
      return new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": SERVE_CACHE_CONTROL,
          "x-livecfg-format": "snapshot",
        },
      });
    }
    const config = await readLiveClickConfigCached(c.env, campaignId, "primary");
    if (!config) return c.json({ ok: false }, 404);
    return new Response(JSON.stringify(config), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": SERVE_CACHE_CONTROL,
      },
    });
  });
  return app;
}
