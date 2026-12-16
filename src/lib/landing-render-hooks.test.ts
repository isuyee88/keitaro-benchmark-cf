import { describe, expect, it } from "vitest";
import {
  buildDirectOutboundUrl,
  buildPreconnectLinksHtml,
  injectLandingRenderHooks,
} from "./landing-render-hooks";

describe("src/lib/landing-render-hooks", () => {
  it("builds preconnect for first/last hop and dns-prefetch for intermediate hops without prefetching", () => {
    const html = buildPreconnectLinksHtml({
      firstHopDomain: "go.partnerboost.com",
      lastHopDomain: "shop.brand.com",
      intermediateDomains: ["clk.impact.com", "go.partnerboost.com"],
    });
    expect(html).toContain('<link rel="preconnect" href="https://go.partnerboost.com" crossorigin>');
    expect(html).toContain('<link rel="preconnect" href="https://shop.brand.com" crossorigin>');
    expect(html).toContain('<link rel="dns-prefetch" href="//clk.impact.com">');
    expect(html).not.toContain('rel="prefetch"');
  });

  it("ignores unsafe or malformed domain hints", () => {
    const html = buildPreconnectLinksHtml({
      firstHopDomain: 'evil.com"><script>alert(1)</script>',
      lastHopDomain: "shop.brand.com",
    });
    expect(html).not.toContain("script");
    expect(html).toContain("https://shop.brand.com");
  });

  it("substitutes click_id macro or appends configured network parameter", () => {
    expect(buildDirectOutboundUrl("https://go.pb.com/c?sub={click_id}", "uuid-123")).toBe(
      "https://go.pb.com/c?sub=uuid-123",
    );
    expect(
      buildDirectOutboundUrl("https://go.impact.com/c/99", "uuid-123", [{ name: "subId1", value: "{click_id}" }]),
    ).toBe("https://go.impact.com/c/99?subId1=uuid-123");
    expect(buildDirectOutboundUrl("https://go.impact.com/c/99", "uuid-123")).toBe(
      "https://go.impact.com/c/99?click_id=uuid-123",
    );
  });

  it("injects preconnect, no-referrer meta, and sendBeacon script into landing HTML", () => {
    const doc = "<html><head><title>Test</title></head><body><a data-tc-direct=\"1\" href=\"https://go.pb.com/?sub={click_id}\">Buy</a></body></html>";
    const out = injectLandingRenderHooks(doc, {
      probe: { firstHopDomain: "go.pb.com", lastHopDomain: "brand.com" },
      hideReferer: true,
      beacon: { beaconUrl: "/cta/beacon", offerId: "12", campaignId: "5" },
    });
    expect(out).toContain('<meta name="referrer" content="no-referrer">');
    expect(out).toContain('<link rel="preconnect" href="https://go.pb.com" crossorigin>');
    expect(out).toContain("navigator.sendBeacon");
    expect(out).toContain('"/cta/beacon"');
  });
});
