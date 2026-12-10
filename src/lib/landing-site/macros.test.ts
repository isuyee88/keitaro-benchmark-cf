import { describe, it, expect } from "vitest";

import { applyLandingMacros } from "./macros";

describe("applyLandingMacros", () => {
  it("substitutes offer_name and offer_value with HTML escaping", () => {
    const html = "<h1>Hello {offer_name}</h1><p>Pay: {offer_value:payout}</p>";
    const result = applyLandingMacros(html, {
      offerName: 'Acme <"Shoes">',
      offerValues: { payout: "100 & up" },
    });
    expect(result.count).toBe(2);
    expect(result.html).toBe("<h1>Hello Acme &lt;&quot;Shoes&quot;&gt;</h1><p>Pay: 100 &amp; up</p>");
  });

  it("replaces the {offer} CTA placeholder when a URL is provided", () => {
    const result = applyLandingMacros('<a href="{offer}">Go</a>', { ctaUrl: "https://x.com/cta" });
    expect(result.html).toBe('<a href="https://x.com/cta">Go</a>');
    expect(result.count).toBe(1);
  });

  it("leaves unresolved macros literal and reports zero matches", () => {
    const html = "<p>{offer_name}|{offer_value:none}</p>";
    const result = applyLandingMacros(html, {});
    expect(result.count).toBe(0);
    expect(result.html).toBe(html);
  });

  it("keeps {offer} literal when no ctaUrl is provided", () => {
    const result = applyLandingMacros('<a href="{offer}">x</a>', {});
    expect(result.html).toBe('<a href="{offer}">x</a>');
  });

  it("expands context macros + 8-char {random} outside blocked elements and HTML-escapes values", () => {
    const html = [
      "<p>{click_id}|{campaign_id}|{flow_id}|{landing_id}|{offer_id}|{source}|{keyword}|{country}|{device}|{sub_id_1}|{sub_id_10}|{random}</p>",
      '<script>const s = "{click_id}|{random}";</script>',
      "<style>.a{content:'{keyword}'}</style>",
      "<textarea>{sub_id_1}</textarea>",
    ].join("");
    const result = applyLandingMacros(html, {
      clickId: "c1",
      campaignId: "2",
      flowId: "3",
      landingId: "4",
      offerId: "5",
      source: 'fb<"1">',
      keyword: "k&w",
      country: "SG",
      device: "desktop",
      sub_id_1: "s1",
      subIds: { sub_id_10: "s10" },
    });
    expect(result.html).toContain("<p>c1|2|3|4|5|fb&lt;&quot;1&quot;&gt;|k&amp;w|SG|desktop|s1|s10|");
    expect(result.html).toMatch(/\|s10\|[A-Za-z0-9]{8}<\/p>/);
    expect(result.html).toContain('<script>const s = "{click_id}|{random}";</script>');
    expect(result.html).toContain("<style>.a{content:'{keyword}'}</style>");
    expect(result.html).toContain("<textarea>{sub_id_1}</textarea>");
  });
});
