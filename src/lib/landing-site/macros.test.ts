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
});
