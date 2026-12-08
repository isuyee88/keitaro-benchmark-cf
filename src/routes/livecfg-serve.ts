// livecfg-serve.ts —— 受保护 live-config CDN 投递端点（用于"CDN 顶层"性能探针与渐变灰度）。
//
// 目的：让 `live-config` JSON 能经 Cloudflare CDN 缓存（Cache Everything + Tiered Cache，父层跨 colo 命中），
// 从而把"冷 colo 首读"从回中心 KV/D1（~300-625ms）降到就近父层命中（~30-80ms）。
// 渐进披露：端点默认对业务零影响（读取路径未接），仅提供跨 colo 探测与灰度测试入口；
// 鉴权：`?t=<token>`，token = base64url(HMAC-SHA256(CLICK_TOKEN_SECRET, "livecfg-serve:" + campaignId)).slice(0,16)，
// 防被爬/滥用；响应带长 `cache-control` 以让 Cache Rule 缓存整 URL。
import { Hono } from "hono";
import type { Env } from "../types";
import { readLiveClickConfigCached } from "../lib/live-config-cache";

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function liveConfigServeToken(secret: string, campaignId: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`livecfg-serve:${campaignId}`)));
  return b64url(sig.slice(0, 16));
}

export function createLiveConfigServeRoute() {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/:campaignId", async (c) => {
    const campaignId = c.req.param("campaignId");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(campaignId)) return c.json({ ok: false }, 400);
    if (!c.env.CLICK_TOKEN_SECRET) return c.json({ ok: false }, 503);
    const expected = await liveConfigServeToken(c.env.CLICK_TOKEN_SECRET, campaignId);
    if (c.req.query("t") !== expected) return c.json({ ok: false }, 403);
    const config = await readLiveClickConfigCached(c.env, campaignId, "primary");
    if (!config) return c.json({ ok: false }, 404);
    return new Response(JSON.stringify(config), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400",
      },
    });
  });
  return app;
}
