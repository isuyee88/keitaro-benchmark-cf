import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";

if (!("crypto" in globalThis)) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}
import type { Env } from "../types";
import { app } from "../app";
import { ENTITIES } from "./entities";
import {
  buildGateBlockResponse,
  consumeGateJti,
  evaluateLandingGate,
  isPrefetchOrHeadRequest,
  mintLandingGateToken,
  mintLandingSessionCookie,
  verifyLandingGateToken,
  verifyLandingSessionCookie,
} from "./landing-hmac-gate";
import { buildGateHandoffResponse } from "./landing-gate-handoff";
import { deliverLandingByAlias, type LandingAliasRow } from "./landing-alias";

function memoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, val: string) => {
      store.set(key, val);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

const TEST_ENV = {
  CLICK_TOKEN_SECRET: "phase3-test-secret-key-min-32-chars!!",
  CLICK_TOKEN_SECRET_PREVIOUS: "phase3-prev-secret-key-min-32-chars!!",
} as Partial<Env>;

describe("Phase 3: landing-hmac-gate", () => {
  it("签发并验证 HMAC 令牌，支持双密钥平滑轮换与过期/串页拦截", async () => {
    const token = await mintLandingGateToken(TEST_ENV, {
      landingId: "42",
      campaignId: "9",
      clickId: "clk-123",
      ttlSec: 300,
      nowSec: 1000,
    });
    expect(token).toBeTruthy();

    const ok = await verifyLandingGateToken(TEST_ENV, token, "42", 1100);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.payload.lid).toBe("42");
      expect(ok.payload.clk).toBe("clk-123");
    }

    // 密钥轮换：旧密钥签发的令牌，新环境仍可验签
    const rotatedEnv = {
      CLICK_TOKEN_SECRET: "brand-new-secret-key-min-32-chars!!",
      CLICK_TOKEN_SECRET_PREVIOUS: TEST_ENV.CLICK_TOKEN_SECRET,
    } as Partial<Env>;
    const okRotated = await verifyLandingGateToken(rotatedEnv, token, "42", 1100);
    expect(okRotated.ok).toBe(true);

    // 过期与跨页拒绝
    expect((await verifyLandingGateToken(TEST_ENV, token, "42", 1301)).ok).toBe(false);
    expect((await verifyLandingGateToken(TEST_ENV, token, "99", 1100)).ok).toBe(false);
  });

  it("consumeGateJti 保证单次消费，二次重放被拒绝", async () => {
    const kv = memoryKv();
    expect(await consumeGateJti(kv, "jti-1", 300)).toBe(true);
    expect(await consumeGateJti(kv, "jti-1", 300)).toBe(false);
  });

  it("HEAD / Purpose: prefetch / Bot UA 不消耗一次性 jti", async () => {
    const kv = memoryKv();
    const env = { ...TEST_ENV, DOMAIN_CONFIG_CACHE: kv } as Env;
    const token = await mintLandingGateToken(env, { landingId: "42", ttlSec: 300 });
    expect(token).toBeTruthy();

    const prefetchReq = new Request("https://lp.example/promo", {
      method: "GET",
      headers: { Purpose: "prefetch", "x-lp-gate-token": token! },
    });
    expect(isPrefetchOrHeadRequest(prefetchReq)).toBe(true);
    const prefetchGate = await evaluateLandingGate(
      env,
      { landingId: "42", gate_enabled: 1, gate_mode: "hmac_cookie", gate_block_action: "403" },
      prefetchReq,
    );
    expect(prefetchGate.allow).toBe(false);

    // 预加载后，真实访客仍可成功消费该令牌
    const realReq = new Request("https://lp.example/promo", {
      method: "GET",
      headers: { "User-Agent": "Mozilla/5.0", "x-lp-gate-token": token! },
    });
    const realGate = await evaluateLandingGate(
      env,
      { landingId: "42", gate_enabled: 1, gate_mode: "hmac_cookie", gate_block_action: "403" },
      realReq,
    );
    expect(realGate.allow).toBe(true);
    if (realGate.allow) expect(realGate.setCookie).toContain("__lp_sess=");
  });

  it("同域 302 Set-Cookie 与跨域 POST Body 跳板均不将密钥放进 URL", async () => {
    const sameOrigin = await buildGateHandoffResponse(TEST_ENV, {
      sourceUrl: "https://trk.example/c/1",
      targetUrl: "https://trk.example/lp/promo",
      landingId: "42",
      clickId: "clk-1",
    });
    expect(sameOrigin?.status).toBe(302);
    expect(sameOrigin?.headers.get("Location")).toBe("https://trk.example/lp/promo");
    expect(sameOrigin?.headers.get("Set-Cookie")).toContain("__lp_sess=");

    const crossOrigin = await buildGateHandoffResponse(TEST_ENV, {
      sourceUrl: "https://trk.example/c/1",
      targetUrl: "https://brand-lp.example/promo",
      landingId: "42",
      clickId: "clk-1",
    });
    expect(crossOrigin?.status).toBe(200);
    const html = await crossOrigin!.text();
    expect(html).toContain('action="https://brand-lp.example/lp-gate/enter"');
    expect(html).toContain('name="_lp_gate"');
    expect(html).toContain('name="_lp_next" value="https://brand-lp.example/promo"');
  });

  it("POST /lp-gate/enter 核销 jti、写 __lp_sess Cookie 并拒绝二次重放", async () => {
    const kv = memoryKv();
    const env = { ...TEST_ENV, DOMAIN_CONFIG_CACHE: kv } as Env;
    const token = await mintLandingGateToken(env, { landingId: "42", clickId: "clk-9", ttlSec: 300 });
    const body = new URLSearchParams({ _lp_gate: token!, _lp_next: "https://brand-lp.example/promo" }).toString();

    const first = await app.request(
      "https://brand-lp.example/lp-gate/enter",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      env,
    );
    expect(first.status).toBe(303);
    expect(first.headers.get("Location")).toBe("/promo");
    const cookieHeader = first.headers.get("Set-Cookie") ?? "";
    expect(cookieHeader).toContain("__lp_sess=");

    // 二次重放同一个 token 必须拦截
    const replay = await app.request(
      "https://brand-lp.example/lp-gate/enter",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      env,
    );
    expect(replay.status).toBe(403);

    // 携带 __lp_sess Cookie 访问受保护的着陆页可放行，且在 A/B 切换时保持会话
    const cookiePair = cookieHeader.split(";")[0];
    const sessCheck = await verifyLandingSessionCookie(
      env,
      new Request("https://brand-lp.example/promo", { headers: { Cookie: cookiePair } }),
      "42",
    );
    expect(sessCheck.valid).toBe(true);

    const row: LandingAliasRow = {
      id: 42,
      name: "Gated LP",
      type: "local",
      html: "<h1>Allowed</h1>",
      url: null,
      redirect_type: "302",
      action_type: null,
      action_payload: null,
      domain_id: null,
      alias: "promo",
      gate_enabled: 1,
      gate_mode: "hmac_cookie",
      gate_block_action: "403",
      state: "active",
    };

    const blockedRes = await deliverLandingByAlias(env, row, new Request("https://brand-lp.example/promo"));
    expect(blockedRes.status).toBe(403);

    const allowedRes = await deliverLandingByAlias(
      env,
      row,
      new Request("https://brand-lp.example/promo", { headers: { Cookie: cookiePair } }),
    );
    expect(allowedRes.status).toBe(200);
    expect(await allowedRes.text()).toContain("Allowed");

    // 验证 mintLandingSessionCookie 默认带有 HttpOnly
    const rawCookie = await mintLandingSessionCookie(env, { landingId: "42", ttlSec: 300 });
    expect(rawCookie).toContain("HttpOnly");
  });

  it("POST /lp-gate/enter 触发 RUM_RATE_LIMITER 限流时返回 429", async () => {
    const env = {
      ...TEST_ENV,
      RUM_RATE_LIMITER: { limit: async () => ({ success: false }) } as unknown as RateLimit,
    } as Env;
    const res = await app.request(
      "https://brand-lp.example/lp-gate/enter",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "1.2.3.4" },
        body: new URLSearchParams({ _lp_gate: "x", _lp_next: "https://brand-lp.example/promo" }).toString(),
      },
      env,
    );
    expect(res.status).toBe(429);
  });

  it("gate_fallback_url 仅允许 http:/https: 协议，拒绝 javascript:/data:/ftp:", () => {
    const base = {
      name: "Gated LP",
      type: "local",
      html: "<p>hi</p>",
      gate_enabled: 1,
      gate_mode: "hmac_cookie",
      gate_block_action: "redirect",
    };
    expect(ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: "https://safe.example/out" }).success).toBe(
      true,
    );
    expect(ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: "http://safe.example/out" }).success).toBe(
      true,
    );
    expect(ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: "" }).success).toBe(true);
    expect(ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: null }).success).toBe(true);
    expect(ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: "javascript:alert(1)" }).success).toBe(
      false,
    );
    expect(
      ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: "data:text/html,<h1>x</h1>" }).success,
    ).toBe(false);
    expect(ENTITIES.landings.schema.safeParse({ ...base, gate_fallback_url: "ftp://files.example/a" }).success).toBe(
      false,
    );

    const blocked = buildGateBlockResponse({
      landingId: "42",
      gate_enabled: 1,
      gate_mode: "hmac_cookie",
      gate_block_action: "redirect",
      gate_fallback_url: "javascript:alert(1)",
    });
    expect(blocked.status).toBe(403);
  });
});
