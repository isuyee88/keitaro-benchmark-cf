// redirection-middleware.test.ts —— MaxConv Redirection Middleware（简单版）与 /lp-go 护栏单测。
import { describe, expect, it } from "vitest";
import { Hono } from "hono";

import {
  buildMiddlewareRedirectUrl,
  isValidMiddlewareTemplate,
  parseAllowedHosts,
  renderHostedMiddlewareResponse,
  validateMiddlewareTarget,
} from "./redirection-middleware";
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
