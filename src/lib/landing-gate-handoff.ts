/**
 * landing-gate-handoff.ts —— Phase 3 零 URL 密钥传递通道。
 *
 * 1. 同域：302 重定向到干净的目标着陆页 URL，同时在响应头写入 `__lp_sess` HttpOnly Cookie；
 * 2. 跨域：返回极速自动提交 POST Body 跳板页，通过隐藏表单把一次性 HMAC 令牌提交到目标域 `/lp-gate/enter`，
 *    目标域核销 `jti` 后写 Cookie 并 303 到干净 GET URL，密钥全程不进入 URL 或 Referer。
 */
import type { Env } from "../types";
import { clampGateTtl, mintLandingGateToken, mintLandingSessionCookie } from "./landing-hmac-gate";

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function isSameOriginUrl(sourceOrigin: string, targetUrl: string): boolean {
  try {
    return new URL(sourceOrigin).origin === new URL(targetUrl).origin;
  } catch {
    return false;
  }
}

export function buildCrossOriginGateTrampolineHtml(
  handoffEndpoint: string,
  cleanTargetUrl: string,
  gateToken: string,
): string {
  const action = escapeHtmlAttr(handoffEndpoint);
  const nextAttr = escapeHtmlAttr(cleanTargetUrl);
  const tokenAttr = escapeHtmlAttr(gateToken);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Loading</title></head><body><form id="g" method="POST" action="${action}"><input type="hidden" name="_lp_gate" value="${tokenAttr}"><input type="hidden" name="_lp_next" value="${nextAttr}"></form><script>document.getElementById("g").submit();</script><noscript><button type="submit" form="g">Continue</button></noscript></body></html>`;
}

export async function buildGateHandoffResponse(
  env: Partial<Env> | undefined,
  opts: {
    sourceUrl: string;
    targetUrl: string;
    landingId: string;
    campaignId?: string;
    clickId?: string;
    ttlSec?: number;
    crossOriginMode?: "trampoline" | "url_wash";
  },
): Promise<Response | null> {
  const ttl = clampGateTtl(opts.ttlSec);
  const target = new URL(opts.targetUrl);
  const isHttps = target.protocol === "https:";
  const baseHeaders = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };

  if (isSameOriginUrl(opts.sourceUrl, opts.targetUrl)) {
    const cookie = await mintLandingSessionCookie(env, {
      landingId: opts.landingId,
      clickId: opts.clickId,
      scope: "domain",
      host: target.hostname,
      ttlSec: ttl,
      isHttps,
    });
    if (!cookie) return null;
    return new Response(null, {
      status: 302,
      headers: { ...baseHeaders, Location: target.toString(), "Set-Cookie": cookie },
    });
  }

  const token = await mintLandingGateToken(env, {
    landingId: opts.landingId,
    campaignId: opts.campaignId,
    clickId: opts.clickId,
    ttlSec: ttl,
  });
  if (!token) return null;
  if (opts.crossOriginMode === "url_wash") {
    target.searchParams.set("_lp_gate", token);
    return new Response(null, {
      status: 302,
      headers: { ...baseHeaders, Location: target.toString() },
    });
  }
  const handoffEndpoint = `${target.origin}/lp-gate/enter`;
  const html = buildCrossOriginGateTrampolineHtml(handoffEndpoint, target.toString(), token);
  return new Response(html, {
    status: 200,
    headers: { ...baseHeaders, "Content-Type": "text/html; charset=utf-8" },
  });
}
