// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
import { webcrypto } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

if (!("crypto" in globalThis)) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}
import type { Env } from "../types";
import { app } from "../app";
import { landingSchema } from "./entities";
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

  it("F-08: gate_fallback_url Zod 仅允许 http(s)://，边缘 302 前二次校验非法时降级返回 403", () => {
    const baseLanding = { name: "Test LP", type: "local", html: "<h1>Hi</h1>" };

    expect(
      landingSchema.safeParse({ ...baseLanding, gate_fallback_url: "https://safe.example/fallback" }).success,
    ).toBe(true);
    expect(landingSchema.safeParse({ ...baseLanding, gate_fallback_url: "http://safe.example/fallback" }).success).toBe(
      true,
    );
    const emptyParsed = landingSchema.safeParse({ ...baseLanding, gate_fallback_url: "   " });
    expect(emptyParsed.success).toBe(true);
    if (emptyParsed.success) expect(emptyParsed.data.gate_fallback_url).toBeNull();

    for (const badUrl of ["javascript:alert(1)", "data:text/html,<h1>x</h1>", "/relative/path", "not-a-url"]) {
      expect(landingSchema.safeParse({ ...baseLanding, gate_fallback_url: badUrl }).success).toBe(false);
    }

    const okRedirect = buildGateBlockResponse({
      landingId: "42",
      gate_enabled: 1,
      gate_mode: "hmac_cookie",
      gate_block_action: "redirect",
      gate_fallback_url: "https://safe.example/fallback",
    });
    expect(okRedirect.status).toBe(302);
    expect(okRedirect.headers.get("Location")).toBe("https://safe.example/fallback");

    for (const badUrl of ["javascript:alert(1)", "data:text/html,x", "/relative", ""]) {
      const degraded = buildGateBlockResponse({
        landingId: "42",
        gate_enabled: 1,
        gate_mode: "hmac_cookie",
        gate_block_action: "redirect",
        gate_fallback_url: badUrl,
      });
      expect(degraded.status).toBe(403);
      expect(degraded.headers.get("Location")).toBeNull();
    }
  });

  it("POST /lp-gate/enter 按 cf-connecting-ip 限流：超限返回 429 且不写 KV，异常时 fail-open", async () => {
    const kv = memoryKv();
    const limit = vi.fn().mockResolvedValue({ success: false });
    const env = { ...TEST_ENV, DOMAIN_CONFIG_CACHE: kv, RUM_RATE_LIMITER: { limit } } as unknown as Env;
    const token = await mintLandingGateToken(env, { landingId: "42", clickId: "clk-rl", ttlSec: 300 });
    const body = new URLSearchParams({ _lp_gate: token!, _lp_next: "https://brand-lp.example/promo" }).toString();

    const blocked = await app.request(
      "https://brand-lp.example/lp-gate/enter",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "203.0.113.9",
        },
        body,
      },
      env,
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect(limit).toHaveBeenCalledWith({ key: "lp-gate:203.0.113.9" });

    // 限流器抛异常时 fail-open，前面被 429 拦截的 token 的 jti 未被消耗，仍可正常核销 303
    limit.mockRejectedValueOnce(new Error("limiter unavailable"));
    const allowed = await app.request(
      "https://brand-lp.example/lp-gate/enter",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "203.0.113.9",
        },
        body,
      },
      env,
    );
    expect(allowed.status).toBe(303);
  });

  it("GET ?_lp_gate=<token> 核销 jti、种同域 __lp_sess 并 302 洗掉 URL 参数；预加载不消耗且同域 B 页直通", async () => {
    const kv = memoryKv();
    const env = { ...TEST_ENV, DOMAIN_CONFIG_CACHE: kv } as Env;
    const token = await mintLandingGateToken(env, { landingId: "42", clickId: "clk-wash", ttlSec: 300 });
    const gatedUrl = `https://brand-lp.example/lp/a?gclid=G9&_lp_gate=${encodeURIComponent(token!)}`;
    const policyA = { landingId: "42", gate_enabled: 1, gate_mode: "hmac_cookie", gate_block_action: "403" };

    // 1. Prefetch/HEAD 不得消耗一次性 jti
    const prefetchRes = await evaluateLandingGate(
      env,
      policyA,
      new Request(gatedUrl, { method: "HEAD", headers: { "User-Agent": "Mozilla/5.0" } }),
    );
    expect(prefetchRes.allow).toBe(false);

    // 2. 真人 GET 命中 ?_lp_gate= → 302 洗掉参数并种同域 __lp_sess Cookie
    const wash = await evaluateLandingGate(
      env,
      policyA,
      new Request(gatedUrl, { method: "GET", headers: { "User-Agent": "Mozilla/5.0" } }),
    );
    expect(wash.allow).toBe(false);
    if (!wash.allow) {
      expect(wash.response.status).toBe(302);
      expect(wash.response.headers.get("Location")).toBe("https://brand-lp.example/lp/a?gclid=G9");
      const setCookie = wash.response.headers.get("Set-Cookie") ?? "";
      expect(setCookie).toContain("__lp_sess=");

      // 3. 同一令牌二次重放必须拦截
      const replay = await evaluateLandingGate(
        env,
        policyA,
        new Request(gatedUrl, { method: "GET", headers: { "User-Agent": "Mozilla/5.0" } }),
      );
      expect(replay.allow).toBe(false);
      if (!replay.allow) expect(replay.response.status).toBe(403);

      // 4. 携带同域 __lp_sess 访问同域另一个开启门禁的着陆页 B（id=99）直接放行
      const cookiePair = setCookie.split(";")[0];
      const hopB = await evaluateLandingGate(
        env,
        { landingId: "99", gate_enabled: 1, gate_mode: "hmac_cookie", gate_block_action: "403" },
        new Request("https://brand-lp.example/lp/b", {
          headers: { "User-Agent": "Mozilla/5.0", Cookie: cookiePair },
        }),
      );
      expect(hopB.allow).toBe(true);
      if (hopB.allow) expect(hopB.clickId).toBe("clk-wash");

      // 5. 跨不同域名不得复用该 __lp_sess
      const otherHost = await evaluateLandingGate(
        env,
        { landingId: "99", gate_enabled: 1, gate_mode: "hmac_cookie", gate_block_action: "403" },
        new Request("https://other-host.example/lp/b", {
          headers: { "User-Agent": "Mozilla/5.0", Cookie: cookiePair },
        }),
      );
      expect(otherHost.allow).toBe(false);
    }
  });
});
