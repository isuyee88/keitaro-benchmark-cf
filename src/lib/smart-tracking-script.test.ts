import { describe, expect, it } from "vitest";
import { renderSmartTrackingScriptHtml } from "./smart-tracking-script";

describe("src/lib/smart-tracking-script", () => {
  it("renders a configurable self-contained smart tracking script by default", () => {
    const html = renderSmartTrackingScriptHtml({
      autoSubIdEnabled: true,
      affiliateNetwork: "auto",
      subIdPlacement: "after_offer_id",
      beaconEndpoint: "/cta/beacon",
    });
    expect(html).toContain('data-tc-smart-tracker="1"');
    expect(html).toContain('"placement":"after_offer_id"');
    expect(html).toContain('"network":"auto"');
    expect(html).toContain('"beaconUrl":"/cta/beacon"');
    expect(html).toContain("subId1");
    expect(html).toContain("clickref");
    expect(html).toContain("aff_sub");
    expect(html).toContain("window.__tcSmartTrack");
  });

  it("omits script when trackCtaClicks or autoSubIdEnabled is disabled", () => {
    expect(renderSmartTrackingScriptHtml({ trackCtaClicks: false, autoSubIdEnabled: true })).toBe("");
    expect(renderSmartTrackingScriptHtml({ trackCtaClicks: true, autoSubIdEnabled: false })).toBe("");
  });

  it("sanitizes untrusted beacon URLs, customSubIdParam, and escapes script breakouts", () => {
    const html = renderSmartTrackingScriptHtml({
      autoSubIdEnabled: true,
      customSubIdParam: "bad<script>",
      beaconEndpoint: "javascript:alert(1)",
      offerLinkSelector: 'a[data-lp-cta]</script><script>alert(1)</script>',
    });
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain('"customParam":""');
    expect(html).toContain('"beaconUrl":""');
  });

  it("executes generated rewriteOfferUrl logic accurately for multiple affiliate networks", () => {
    const html = renderSmartTrackingScriptHtml(
      { autoSubIdEnabled: true, affiliateNetwork: "auto", subIdPlacement: "after_offer_id" },
      { defaultClickId: "live_sub_7788" },
    );
    const match = html.match(/<script data-tc-smart-tracker="1">([\s\S]*)<\/script>/);
    expect(match?.[1]).toBeTruthy();

    const listeners: Record<string, unknown> = {};
    const mockWindow: Record<string, unknown> = {
      location: { search: "" },
    };
    const mockDocument = {
      readyState: "complete",
      addEventListener: (ev: string, fn: unknown) => {
        listeners[ev] = fn;
      },
      querySelectorAll: () => [],
    };
    const runner = new Function("window", "document", "sessionStorage", "navigator", match![1]);
    runner(mockWindow, mockDocument, { getItem: () => null, setItem: () => undefined }, {});

    const api = mockWindow.__tcSmartTrack as {
      rewriteOfferUrl: (u: string) => { url: string; match: { id: string; param: string }; after: string | null };
    };
    const hasOffers = api.rewriteOfferUrl("https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=42");
    expect(hasOffers.url).toBe("https://track.hasoffers.com/aff_c?offer_id=88421&aff_sub=live_sub_7788&aff_id=42");
    expect(hasOffers.match.id).toBe("hasoffers-tune");
    expect(hasOffers.after).toBe("offer_id");

    const impact = api.rewriteOfferUrl("https://brand.sjv.io/c/123/456/789?offer_id=55210&utm_source=lp");
    expect(impact.url).toBe(
      "https://brand.sjv.io/c/123/456/789?offer_id=55210&subId1=live_sub_7788&utm_source=lp",
    );
    expect(impact.match.id).toBe("impact");
  });
});
