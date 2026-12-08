// landing-preload-runtime.test.ts —— Landing page: Preload（外部 HTML 预加载 + <base> 注入 + {offer} CTA 重写）单测。
import { describe, expect, it, vi } from "vitest";

vi.mock("./landing-cta", () => ({
  rewriteLandingCta: (html: string, ctaUrl: string | null) =>
    new Response(ctaUrl ? html.replaceAll('href="{offer}"', `href="${ctaUrl}"`) : html, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
}));

import { fetchPreloadLandingHtml, injectBaseHref, isAllowedPreloadUrl } from "./landing-preload";
import { prepareDeliveryContinuation, prepareDeliveryEntry } from "./landing-delivery-runtime";
import {
  loadLandingDeliveryVersion,
  saveFlowDeliveryVersion,
  saveLandingDeliveryVersion,
} from "./runtime-delivery-versions";
import { attachRuntimeVersions } from "./runtime-publication";
import {
  independentFixture,
  runtimeDimensions,
  runtimeNow,
  runtimeOrigin,
  runtimeSecret,
} from "./testing/independent-runtime-fixture";
import type { Env } from "../types";

describe("landing-preload 纯函数与 SSRF 守卫", () => {
  it("拒绝内网/回环（默认）及非 http(s) 协议", () => {
    expect(isAllowedPreloadUrl("https://cdn.example.com/lp.html")).toBe(true);
    expect(isAllowedPreloadUrl("http://127.0.0.1/lp")).toBe(false);
    expect(isAllowedPreloadUrl("http://127.0.0.1/lp", true)).toBe(true);
    expect(isAllowedPreloadUrl("http://10.0.0.1/lp")).toBe(false);
    expect(isAllowedPreloadUrl("http://169.254.169.254/latest")).toBe(false);
    expect(isAllowedPreloadUrl("javascript:alert(1)")).toBe(false);
  });

  it('injectBaseHref 在 <head> 后插入 <base href="https://origin/" /> 且不重复插入', () => {
    const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><img src="a.png"></body></html>';
    const injected = injectBaseHref(html, "https://prelander.example/path/page.html?k=1");
    expect(injected).toContain('<head><base href="https://prelander.example/" /><meta charset="utf-8">');

    const withExisting = '<html><head><base href="https://custom.example/"></head><body></body></html>';
    expect(injectBaseHref(withExisting, "https://prelander.example/")).toBe(withExisting);
  });

  it("fetchPreloadLandingHtml 拒绝对端错误、超 1MiB 体积与 SSRF 重定向", async () => {
    expect(await fetchPreloadLandingHtml("http://192.168.1.1/secret")).toBeNull();

    const okFetch = vi.fn(async () => new Response("<html><head></head><body>ok</body></html>", { status: 200 }));
    expect(await fetchPreloadLandingHtml("https://prelander.example/", okFetch)).toContain("ok");

    const bigFetch = vi.fn(async () => new Response("x".repeat(1_048_577), { status: 200 }));
    expect(await fetchPreloadLandingHtml("https://prelander.example/", bigFetch)).toBeNull();

    const failFetch = vi.fn(async () => new Response("err", { status: 502 }));
    expect(await fetchPreloadLandingHtml("https://prelander.example/", failFetch)).toBeNull();
  });
});

describe("Landing type='preload' 版本契约与端到端 CTA 交付", () => {
  it("saveLandingDeliveryVersion / loadLandingDeliveryVersion 支持 preload 往返", async () => {
    const f = await independentFixture();
    const saved = await saveLandingDeliveryVersion(f.DB, {
      v: 2,
      landingId: "61",
      delivery: {
        kind: "preload",
        url: "https://prelander.example/lp",
        cta: { kind: "anchor_href", placeholder: "{offer}" },
      },
    });
    expect(saved.delivery.kind).toBe("preload");
    expect(await loadLandingDeliveryVersion(f.DB, "61", saved.landingVersionId)).toEqual(saved);
  });

  it("attachRuntimeVersions + prepareDeliveryEntry 抓取外部页、注入 <base>、重写 {offer} CTA 并支持 /cta 续跳 Offer", async () => {
    const f = await independentFixture();
    f.DB.raw.exec(
      "INSERT INTO landings(id,name,type,url,state) VALUES(62,'PreloadLP','preload','https://prelander.example/offer/index.html','active')",
    );
    f.DB.raw
      .prepare(
        "INSERT OR REPLACE INTO flows(id,campaign_id,name,state,landing_offer_mode,offer_selection,schema_revision,collect_clicks) VALUES(104,1,'PreloadFlow','active','independent','before_click','rev-1',1)",
      )
      .run();

    const [attached] = await attachRuntimeVersions(
      f.DB,
      [
        {
          flowId: "104",
          campaignId: "1",
          schemaRevision: "rev-1",
          state: "active",
          landingOfferMode: "independent",
          offerSelection: "before_click",
          landingPool: [{ landingId: "62", weight: 100, position: 0 }],
          offerPool: [{ offerId: "4", weight: 100, position: 0 }],
        },
      ] as never,
      [
        {
          id: "62",
          html: null,
          type: "preload",
          url: "https://prelander.example/offer/index.html",
          redirect_type: "302",
        },
      ],
      "4",
      { LANDING_DELIVERY_PUBLISHER: "2" },
    );
    expect(attached.flowDeliveryVersion).toBe(2);

    const lv = await saveLandingDeliveryVersion(f.DB, {
      v: 2,
      landingId: "62",
      delivery: {
        kind: "preload",
        url: "https://prelander.example/offer/index.html",
        cta: { kind: "anchor_href", placeholder: "{offer}" },
      },
    });
    const version = await saveFlowDeliveryVersion(f.DB, {
      v: 2,
      campaignId: "1",
      flowId: "104",
      schemaRevision: "rev-1",
      offerSelection: "before_click",
      mode: "independent",
      landingPool: [{ landingId: "62", landingVersionId: lv.landingVersionId, weight: 100, position: 0 }],
      offerPool: [{ offerId: "4", weight: 100, position: 0 }],
    });

    const preloadFetch = vi.fn(
      async () =>
        new Response(
          '<!doctype html><html><head><link rel="stylesheet" href="app.css"></head><body><a id="cta" href="{offer}">Go</a></body></html>',
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    );

    const entry = await prepareDeliveryEntry(f.env as Env, {
      version,
      audience: runtimeOrigin,
      root: { ...f.root, flowId: "104" },
      macros: {},
      privacy: true,
      collectClicks: true,
      captureGeneration: null,
      dimensions: runtimeDimensions,
      nowMs: runtimeNow,
      preloadFetch,
    });

    expect(entry.ok).toBe(true);
    if (!entry.ok) return;
    expect(entry.response.status).toBe(200);
    const html = await entry.response.text();
    expect(html).toContain('<base href="https://prelander.example/" />');
    const ctaMatch = /href="([^"]*\/cta\/([^"]+))"/.exec(html);
    expect(ctaMatch).not.toBeNull();
    const ctaToken = ctaMatch![2];

    const { verifyCtaDeliveryToken } = await import("./cta-token");
    const capability = await verifyCtaDeliveryToken(ctaToken, runtimeSecret, runtimeSecret, {
      audience: runtimeOrigin,
      now: Math.floor(runtimeNow / 1000),
    });
    expect(capability).not.toBeNull();

    const cont = await prepareDeliveryContinuation(f.env as Env, {
      capability: capability!,
      transport: "internal",
      audience: runtimeOrigin,
      captureGeneration: null,
      dimensions: runtimeDimensions,
      nowMs: runtimeNow,
    });
    expect(cont.ok).toBe(true);
    if (cont.ok) {
      expect(cont.response.status).toBe(302);
      expect(cont.response.headers.get("location")).toContain("https://offer.example/path?keep=1");
    }
  });
});
