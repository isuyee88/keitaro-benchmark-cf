/**
 * landing-gate.ts —— Phase 3 跨域 POST 跳板接收端点 (`POST /lp-gate/enter`)。
 *
 * 接收跳板表单提交的 `_lp_gate` 令牌与 `_lp_next` 目标 URL：
 * 1. 验证 HMAC-SHA256 签名、有效期与同源安全目标 URL；
 * 2. 原子核销一次性 `jti`（`HEAD` / `Purpose: prefetch` 不触发）；
 * 3. 签发 `__lp_sess` HttpOnly Cookie 并 303 重定向至干净的 GET URL。
 */
import { Hono } from "hono";
import type { Env } from "../types";
import {
  clampGateTtl,
  consumeGateJti,
  isPrefetchOrHeadRequest,
  mintLandingSessionCookie,
  verifyLandingGateToken,
} from "../lib/landing-hmac-gate";

function sanitizeSameOriginNext(rawNext: string, requestUrl: string): string | null {
  try {
    const req = new URL(requestUrl);
    const parsed = new URL(rawNext, req.origin);
    if (parsed.origin !== req.origin) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

async function readGateBody(request: Request): Promise<{ token: string; next: string }> {
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    return {
      token: typeof body?._lp_gate === "string" ? body._lp_gate : "",
      next: typeof body?._lp_next === "string" ? body._lp_next : "",
    };
  }
  const text = await request.text().catch(() => "");
  const params = new URLSearchParams(text);
  return {
    token: params.get("_lp_gate") ?? "",
    next: params.get("_lp_next") ?? "",
  };
}

export const landingGate = new Hono<{ Bindings: Env }>();

landingGate.post("/enter", async (c) => {
  if (isPrefetchOrHeadRequest(c.req.raw)) {
    return c.text("Prefetch not allowed", 403);
  }
  const ip = c.req.header("cf-connecting-ip")?.trim() || "anon";
  try {
    const rl = await c.env.RUM_RATE_LIMITER?.limit({ key: `lp-gate:${ip}`.slice(0, 128) });
    if (rl && rl.success !== true) {
      c.header("Retry-After", "60");
      return c.text("Too Many Requests", 429);
    }
  } catch (error) {
    // 限流器不可用时 fail-open，避免阻断正常访客跳转，并记录结构化告警便于排障
    console.warn({ event: "landing_gate_rate_limiter_error", error: String(error) });
  }
  const { token, next } = await readGateBody(c.req.raw);
  const safeNext = sanitizeSameOriginNext(next, c.req.url);
  if (!safeNext) return c.text("Invalid redirect target", 400);

  const verified = await verifyLandingGateToken(c.env, token);
  if (!verified.ok) return c.text("Forbidden", 403);

  const ttl = clampGateTtl(verified.payload.exp - verified.payload.iat);
  const consumed = await consumeGateJti(c.env.DOMAIN_CONFIG_CACHE, verified.payload.jti, ttl);
  if (!consumed) return c.text("Replay detected", 403);

  const parsedReqUrl = new URL(c.req.url);
  const cookie = await mintLandingSessionCookie(c.env, {
    landingId: verified.payload.lid,
    clickId: verified.payload.clk,
    scope: "domain",
    host: parsedReqUrl.hostname,
    ttlSec: ttl,
    isHttps: parsedReqUrl.protocol === "https:",
  });
  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    Location: safeNext,
  };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(null, { status: 303, headers });
});
