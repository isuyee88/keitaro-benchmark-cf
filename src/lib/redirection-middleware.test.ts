// redirection-middleware.test.ts —— MaxConv Redirection Middleware（简单版）与 /lp-go 护栏单测。
import { describe, expect, it } from "vitest";
import { Hono } from "hono";

import {
  buildMiddlewareRedirectUrl,
  isValidMiddlewareTemplate,
  parseAllowedHosts,
  renderHostedMiddlewareResponse,
  evaluateMiddlewareRouting,
  injectTargetIntoMiddlewareHtml,
  renderMiddlewareVariantResponse,
  validateMiddlewareTarget,
} from "./redirection-middleware";
import { normalizeClickInput } from "./click-input";
import { pickDeterministicMiddlewareVariant, type MiddlewareRoutingRule } from "../../shared/middleware-routing";
import { createLandingRedirectResponse, type LandingRedirectType } from "./click-response";
import { mainSettingsSchema } from "./settings";
import { defaultRuntimeSettings, runtimeSettingsKey } from "./runtime-settings";
import { createHostedMiddlewareRouter } from "../routes/cta";
import type { Env } from "../types";

describe("isValidMiddlewareTemplate & buildMiddlewareRedirectUrl", () => {
  it("空串代表关闭；合法模板须含恰好一个 {target} 且不在 authority 内", () => {
    expect(isValidMiddlewareTemplate("")).toBe(true);
    expect(isValidMiddlewareTemplate("https://domain.com/go.html?url={target}")).toBe(true);
    expect(isValidMiddlewareTemplate("http://127.0.0.1:8811/lp-go?url={target}")).toBe(true);

    expect(isValidMiddlewareTemplate("https://domain.com/go.html")).toBe(false);
    expect(isValidMiddlewareTemplate("https://domain.com/go.html?a={target}&b={target}")).toBe(false);
    expect(isValidMiddlewareTemplate("https://{target}/go")).toBe(false);
    expect(isValidMiddlewareTemplate("http://domain.com/go.html?url={target}")).toBe(false);
    expect(isValidMiddlewareTemplate("javascript:alert(1)//{target}")).toBe(false);
    expect(isValidMiddlewareTemplate("https://user:pass@domain.com/go?url={target}")).toBe(false);
  });

  it("展开 {target} 为 url-encoded 目标；关闭或非法模板返回 null", () => {
    const out = buildMiddlewareRedirectUrl(
      "https://domain.com/jump?url={target}",
      "https://myoffer.com/lp?sub=1&k=a b",
    );
    expect(out).toBe("https://domain.com/jump?url=https%3A%2F%2Fmyoffer.com%2Flp%3Fsub%3D1%26k%3Da%20b");
    expect(buildMiddlewareRedirectUrl("", "https://myoffer.com/")).toBeNull();
    expect(buildMiddlewareRedirectUrl("https://domain.com/no-placeholder", "https://myoffer.com/")).toBeNull();
  });
});

describe("validateMiddlewareTarget & renderHostedMiddlewareResponse", () => {
  it("拒绝非法协议、协议相对 URL、凭据与控制字符", () => {
    expect(validateMiddlewareTarget("")).toEqual({ ok: false, reason: "missing_target" });
    expect(validateMiddlewareTarget("javascript:alert(1)")).toEqual({ ok: false, reason: "unsafe_protocol" });
    expect(validateMiddlewareTarget("data:text/html,<script>alert(1)</script>")).toEqual({
      ok: false,
      reason: "unsafe_protocol",
    });
    expect(validateMiddlewareTarget("http://offer.example.com/")).toEqual({ ok: false, reason: "unsafe_protocol" });
    expect(validateMiddlewareTarget("//evil.example/")).toEqual({ ok: false, reason: "protocol_relative_rejected" });
    expect(validateMiddlewareTarget("/relative/path")).toEqual({ ok: false, reason: "malformed_url" });
    expect(validateMiddlewareTarget("https://u:p@offer.example.com/")).toEqual({
      ok: false,
      reason: "unsafe_authority",
    });
  });

  it("支持精确主机与 *.domain 通配符白名单", () => {
    const hosts = parseAllowedHosts("offer.example.com, *.partner.net");
    expect(validateMiddlewareTarget("https://offer.example.com/go?x=1", hosts).ok).toBe(true);
    expect(validateMiddlewareTarget("https://sub.partner.net/path", hosts).ok).toBe(true);
    expect(validateMiddlewareTarget("https://partner.net/path", hosts).ok).toBe(true);
    expect(validateMiddlewareTarget("https://evil.com/", hosts)).toEqual({ ok: false, reason: "host_not_allowed" });
  });

  it("非法目标返回 400 错误页且不包含跳转脚本；合法目标返回 no-referrer JS+Meta 跳转页", async () => {
    const bad = renderHostedMiddlewareResponse("javascript:alert(1)");
    expect(bad.status).toBe(400);
    expect(bad.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await bad.text()).not.toContain("window.location.replace");

    const good = renderHostedMiddlewareResponse("https://offer.example.com/lp?cid=123");
    expect(good.status).toBe(200);
    expect(good.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await good.text();
    expect(html).toContain('window.location.replace("https://offer.example.com/lp?cid=123")');
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
  });
});

describe("createLandingRedirectResponse middleware 与回退", () => {
  const token = "cte2.1234567890abcdef.1234567890abcdefghijkl";
  const audience = "https://tracker.example";
  const target = `https://landing.example/page?_cta=${token}`;

  it("配置 middleware 模板时 302 跳转到展开后的 middleware URL", () => {
    const res = createLandingRedirectResponse(
      target,
      "middleware" as LandingRedirectType,
      audience,
      token,
      "entry",
      "https://mw.example/go?url={target}",
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://mw.example/go?url=${encodeURIComponent(target)}`);
  });

  it("未配置 middleware 模板（或清空关闭）时回退 Meta Refresh - No Referrer", async () => {
    const res = createLandingRedirectResponse(target, "middleware", audience, token, "entry", "");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain('<meta http-equiv="refresh"');
    expect(html).toContain(token);
  });
});

describe("mainSettingsSchema & /lp-go 路由", () => {
  it("校验 redirectionMiddlewareUrl，合法与空串放行、缺 {target} 拒绝", () => {
    expect(mainSettingsSchema.parse({ redirectionMiddlewareUrl: "" }).redirectionMiddlewareUrl).toBe("");
    expect(
      mainSettingsSchema.parse({ redirectionMiddlewareUrl: "https://p.isuyee.com/lp-go?url={target}" })
        .redirectionMiddlewareUrl,
    ).toBe("https://p.isuyee.com/lp-go?url={target}");
    expect(() => mainSettingsSchema.parse({ redirectionMiddlewareUrl: "https://p.isuyee.com/lp-go" })).toThrow();
  });

  it("/lp-go 路由按 runtime settings 校验主机白名单并拒绝非法目标", async () => {
    const app = new Hono<{ Bindings: Env }>().route("/lp-go", createHostedMiddlewareRouter());
    const defaults = defaultRuntimeSettings();
    const snapshot = {
      ...defaults,
      main: {
        ...defaults.main,
        redirectionMiddlewareUrl: "https://p.isuyee.com/lp-go?url={target}",
        middlewareAllowedHosts: "offer.example.com",
      },
    };
    const env = {
      ENVIRONMENT: "production",
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) =>
          key === runtimeSettingsKey({ ENVIRONMENT: "production" } as Env) ? JSON.stringify(snapshot) : null,
      },
    } as unknown as Env;

    const ok = await app.request("/lp-go?url=" + encodeURIComponent("https://offer.example.com/p?sub=1"), {}, env);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("https://offer.example.com/p?sub=1");

    const blocked = await app.request("/lp-go?url=" + encodeURIComponent("https://other.example.com/p"), {}, env);
    expect(blocked.status).toBe(400);
    expect(await blocked.text()).toContain("host_not_allowed");
  });
});

describe("PR-1: 中间件 Flow 条件过滤与 A/B 多形态分发", () => {
  const baseRule: MiddlewareRoutingRule = {
    id: "rule-us-ab",
    name: "US Mobile A/B",
    enabled: true,
    filters: JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", mode: "IS", values: ["US"] }],
    }),
    variants: [
      {
        id: "v-landing",
        name: "Landing A",
        weight: 50,
        mode: "landing_page",
        landingId: null,
        html: '<!doctype html><html><body><a href="{target}">Go</a><script>var x="{target}";</script></body></html>',
        actionType: null,
        actionPayload: null,
      },
      {
        id: "v-302",
        name: "Direct 302 B",
        weight: 50,
        mode: "redirect_302",
        landingId: null,
        html: null,
        actionType: null,
        actionPayload: null,
      },
    ],
  };

  it("pickDeterministicMiddlewareVariant 对同一 seed 返回稳定一致变体", () => {
    const first = pickDeterministicMiddlewareVariant(baseRule.variants, "click-abc-123");
    const second = pickDeterministicMiddlewareVariant(baseRule.variants, "click-abc-123");
    expect(first).not.toBeNull();
    expect(first?.id).toBe(second?.id);
  });

  it("evaluateMiddlewareRouting 仅在条件匹配时命中，不匹配返回 null", () => {
    const usInput = normalizeClickInput({
      url: new URL("https://tracker.example/lp-go?url=https%3A%2F%2Foffer.example.com%2F"),
      headers: new Headers({ "cf-ipcountry": "US" }),
      cf: { country: "US" },
    });
    const jpInput = normalizeClickInput({
      url: new URL("https://tracker.example/lp-go?url=https%3A%2F%2Foffer.example.com%2F"),
      headers: new Headers({ "cf-ipcountry": "JP" }),
      cf: { country: "JP" },
    });
    expect(evaluateMiddlewareRouting([baseRule], usInput, "seed-1")?.rule.id).toBe("rule-us-ab");
    expect(evaluateMiddlewareRouting([baseRule], jpInput, "seed-1")).toBeNull();
  });

  it("landing_page 形态安全转义 {target} 且不改写 <script> 块；redirect_302 返回 302", async () => {
    const landingRes = renderMiddlewareVariantResponse(
      baseRule.variants[0]!,
      'https://offer.example.com/go?a=1&b="2"',
      ["offer.example.com"],
    );
    expect(landingRes.status).toBe(200);
    const body = await landingRes.text();
    expect(body).toContain('href="https://offer.example.com/go?a=1&amp;b=%222%22"');
    expect(body).toContain('var x="{target}";');

    const redirectRes = renderMiddlewareVariantResponse(
      baseRule.variants[1]!,
      "https://offer.example.com/go?a=1",
      ["offer.example.com"],
    );
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get("location")).toBe("https://offer.example.com/go?a=1");
  });

  it("先验安全：即使命中 redirect_302 或 landing_page，非法目标与非白名单域名仍被 400 拦截", () => {
    const blockedHost = renderMiddlewareVariantResponse(
      baseRule.variants[1]!,
      "https://evil.example.com/",
      ["offer.example.com"],
    );
    expect(blockedHost.status).toBe(400);
    const blockedProto = renderMiddlewareVariantResponse(baseRule.variants[0]!, "javascript:alert(1)");
    expect(blockedProto.status).toBe(400);
    expect(injectTargetIntoMiddlewareHtml('<a href="{target}">x</a>', "https://a.com/?q=1&k=2")).toContain(
      "https://a.com/?q=1&amp;k=2",
    );
  });

  it("/lp-go 路由按规则与 click_id 分发 A/B 形态，未命中规则时回退默认 hosted_jump", async () => {
    const app = new Hono<{ Bindings: Env }>().route("/lp-go", createHostedMiddlewareRouter());
    const defaults = defaultRuntimeSettings();
    const snapshot = {
      ...defaults,
      main: {
        ...defaults.main,
        redirectionMiddlewareUrl: "https://p.isuyee.com/lp-go?url={target}",
        middlewareAllowedHosts: "offer.example.com",
        middlewareRoutingRules: [
          {
            ...baseRule,
            variants: [{ ...baseRule.variants[1]!, weight: 100 }],
          },
        ],
      },
    };
    const env = {
      ENVIRONMENT: "production",
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) =>
          key === runtimeSettingsKey({ ENVIRONMENT: "production" } as Env) ? JSON.stringify(snapshot) : null,
      },
    } as unknown as Env;

    const usHit = await app.request(
      "/lp-go?click_id=cid-1&url=" + encodeURIComponent("https://offer.example.com/p"),
      { headers: { "cf-ipcountry": "US" } },
      env,
    );
    expect(usHit.status).toBe(302);
    expect(usHit.headers.get("location")).toBe("https://offer.example.com/p");

    const jpFallback = await app.request(
      "/lp-go?click_id=cid-1&url=" + encodeURIComponent("https://offer.example.com/p"),
      { headers: { "cf-ipcountry": "JP" } },
      env,
    );
    expect(jpFallback.status).toBe(200);
    expect(await jpFallback.text()).toContain("window.location.replace");
  });
});
