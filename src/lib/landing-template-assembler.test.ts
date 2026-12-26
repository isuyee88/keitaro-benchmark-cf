import { afterEach, describe, expect, it, vi } from "vitest";
import { sanitizeRichHtml } from "../../shared/landing-modular";
import {
  assembleBuiltInModularLandingHtml,
  assembleModularLandingHtml,
  fetchTemplateSkeleton,
  isAllowedTemplateUrl,
} from "./landing-template-assembler";

describe("PR-2: Pages 静态骨架拉取与 HTMLRewriter 模块化组装", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sanitizeRichHtml 剥离 script/iframe/on* 事件与 javascript: 协议，保留安全排版标签", () => {
    const dirty =
      '<h2 onclick="alert(1)">Top Picks</h2><script>evil()</script><p>Read <a href="javascript:alert(1)">bad</a> and <a href="https://offer.example/go">good</a></p><img src="/lp/media/a.png" onerror="x()" alt="Pic" />';
    const clean = sanitizeRichHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain("<h2>Top Picks</h2>");
    expect(clean).toContain('href="https://offer.example/go"');
    expect(clean).toContain('src="/lp/media/a.png"');
  });

  it("isAllowedTemplateUrl 拒绝非 https 与内网/localhost SSRF 地址", () => {
    expect(isAllowedTemplateUrl("https://templates.pages.dev/top5.html")).toBe(true);
    expect(isAllowedTemplateUrl("http://templates.pages.dev/top5.html")).toBe(false);
    expect(isAllowedTemplateUrl("https://127.0.0.1/top5.html")).toBe(false);
    expect(isAllowedTemplateUrl("https://192.168.1.10/top5.html")).toBe(false);
    expect(isAllowedTemplateUrl("https://localhost/top5.html")).toBe(false);
  });

  it("fetchTemplateSkeleton 仅接收 200 text/html 响应", async () => {
    const okFetcher = (async () =>
      new Response("<html><body><div data-slot='hero.title'></div></body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })) as unknown as typeof fetch;
    const html = await fetchTemplateSkeleton("https://templates.pages.dev/top5.html", okFetcher);
    expect(html).toContain("data-slot='hero.title'");

    const jsonFetcher = (async () =>
      new Response('{"a":1}', {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    expect(await fetchTemplateSkeleton("https://templates.pages.dev/top5.html", jsonFetcher)).toBeNull();
  });

  it("fetchTemplateSkeleton 命中 Workers caches.default 边缘缓存后跳过重复回源", async () => {
    const store = new Map<string, Response>();
    vi.stubGlobal("caches", {
      default: {
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone());
        },
      },
    });

    const fetcher = vi.fn(
      async () =>
        new Response("<html><body><main data-slot='blocks'></main></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );

    const first = await fetchTemplateSkeleton(
      "https://templates.pages.dev/edge-cached.html",
      fetcher as unknown as typeof fetch,
      1500,
      { useEdgeCache: true },
    );
    const second = await fetchTemplateSkeleton(
      "https://templates.pages.dev/edge-cached.html",
      fetcher as unknown as typeof fetch,
      1500,
      { useEdgeCache: true },
    );

    expect(first).toContain("data-slot='blocks'");
    expect(second).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("assembleModularLandingHtml 正确填充 Top N 榜单、富文本正文、英雄图与安全 {target}", async () => {
    const skeleton = `<!doctype html><html><body>
      <h1 data-slot="hero.title">Placeholder</h1>
      <p data-slot="hero.subtitle"></p>
      <img data-slot="hero.image" alt="hero" />
      <a data-slot="hero.cta">Old</a>
      <section data-slot="rich.body"></section>
      <section data-slot="items.list"></section>
      <footer data-slot="disclaimer"></footer>
      <script>var keep="{target}";</script>
    </body></html>`;

    const assembled = await assembleModularLandingHtml(
      skeleton,
      JSON.stringify({
        title: "Top 5 VPNs 2026",
        subtitle: "Tested & verified",
        heroImage: "/lp/media/landings/hero.webp",
        ctaText: "Claim Deal",
        ctaUrl: "{target}",
        richBodyHtml: "<p>Editorial <strong>summary</strong></p><script>xss()</script>",
        disclaimer: "Affiliate disclosure",
        items: [
          {
            rank: 1,
            title: "AlphaVPN",
            badge: "Editor Choice",
            rating: "9.8",
            summary: "Fastest WireGuard speeds",
            pros: ["No logs", "4K streaming"],
            ctaText: "Visit Alpha",
            ctaUrl: "{target}",
          },
        ],
      }),
      "https://offer.example.com/go?sub=1&k=2",
    );

    expect(assembled).toContain('<h1 data-slot="hero.title">Top 5 VPNs 2026</h1>');
    expect(assembled).toContain('src="/lp/media/landings/hero.webp"');
    expect(assembled).toContain('href="https://offer.example.com/go?sub=1&amp;k=2"');
    expect(assembled).toContain("<p>Editorial <strong>summary</strong></p>");
    expect(assembled).not.toContain("<script>xss()");
    expect(assembled).toContain("#1</span><h3>AlphaVPN</h3>");
    expect(assembled).toContain("Affiliate disclosure");
    expect(assembled).toContain('var keep="{target}";');
  });

  it("preserves literal dollar amounts like $350+ and $10 without regex capture-group corruption", async () => {
    const skeleton = `<!doctype html><html><body><section data-slot="rich.body"></section></body></html>`;
    const assembled = await assembleModularLandingHtml(
      skeleton,
      JSON.stringify({
        title: "Pricing Test",
        richBodyHtml: "<p>Paying $350+ upfront vs $10/mo and $299 one-time.</p>",
      }),
      "{offer}",
    );
    expect(assembled).toContain("Paying $350+ upfront vs $10/mo and $299 one-time.");
  });

  it("renders CRO/LCP upgrades: hero fetchpriority=high, offer_box image + trustMicroCopy, versus winner CTA, mobile CSS", async () => {
    const html = await assembleBuiltInModularLandingHtml(
      JSON.stringify({
        theme: "rehub-green",
        title: "RingConn Review",
        blocks: [
          {
            id: "h1",
            type: "hero",
            props: {
              title: "RingConn Gen 3 Review",
              image: "/lp/media/landings/ringconn.webp",
              hideCta: true,
            },
          },
          {
            id: "o1",
            type: "offer_box",
            props: {
              title: "RingConn Gen 3",
              image: "/lp/media/landings/ringconn-box.webp",
              price: "$299",
              ctaText: "Check Availability & Save 15% →",
              trustMicroCopy: "✓ $0/Mo Subscription · ✓ 30-Day Trial",
            },
          },
          {
            id: "v1",
            type: "versus_box",
            props: {
              leftName: "RingConn",
              rightName: "Oura Ring",
              leftScore: "9.8",
              rightScore: "8.9",
              winnerSide: "left",
              leftCtaText: "Check RingConn Deal →",
              rightCtaText: "Visit Oura",
            },
          },
        ],
        floating: {
          stickyBarEnabled: true,
          showAfterScroll: true,
          stickyBarText: "RingConn Gen 3",
          stickyBarCtaText: "Check Deal →",
        },
      }),
      "{offer}",
    );

    expect(html).toContain('fetchpriority="high"');
    expect(html).not.toContain('src="/lp/media/landings/ringconn.webp" alt="RingConn Gen 3 Review" loading="lazy"');
    expect(html).not.toContain('data-lp-cta="hero"');
    expect(html).toContain('class="mod-offer-img" src="/lp/media/landings/ringconn-box.webp"');
    expect(html).toContain('<p class="mod-trust-micro">✓ $0/Mo Subscription · ✓ 30-Day Trial</p>');
    expect(html).toContain('class="mod-cta" data-lp-cta="vs_left"');
    expect(html).toContain('class="mod-cta mod-cta-secondary" data-lp-cta="vs_right"');
    expect(html).toContain("window.scrollY>520");
    expect(html).toContain("env(safe-area-inset-bottom)");
  });
});
