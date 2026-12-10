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

  it("expands only inert attributes (title/alt/aria-label) and safe body text, never href/src/style/on*/data-*", () => {
    const html = [
      `<div onclick="alert('{keyword}')" data-x="{keyword}" style="color:{keyword}" title="{keyword}">{keyword}</div>`,
      `<img src="{source}" alt="{source}" aria-label="{offer_name}">`,
      `<a href="{keyword}" title="{offer_name}">Link</a>`,
      `<a href="{offer}" onclick="track('{keyword}')">CTA</a>`,
    ].join("");
    const result = applyLandingMacros(html, {
      keyword: 'k&"w"<1>',
      source: "src&1",
      offerName: 'Offer "A"',
      ctaUrl: "https://x.com/cta?a=1&b=2",
    });
    expect(result.html).toContain(`onclick="alert('{keyword}')"`);
    expect(result.html).toContain(`data-x="{keyword}"`);
    expect(result.html).toContain(`style="color:{keyword}"`);
    expect(result.html).toContain(`title="k&amp;&quot;w&quot;&lt;1&gt;"`);
    expect(result.html).toContain(`>k&amp;&quot;w&quot;&lt;1&gt;</div>`);
    expect(result.html).toContain(`<img src="{source}" alt="src&amp;1" aria-label="Offer &quot;A&quot;">`);
    expect(result.html).toContain(`<a href="{keyword}" title="Offer &quot;A&quot;">Link</a>`);
    expect(result.html).toContain(`<a href="https://x.com/cta?a=1&amp;b=2" onclick="track('{keyword}')">CTA</a>`);
    // title + body + alt + aria-label + Link title + CTA href = 6
    expect(result.count).toBe(6);
  });

  it("does not expand {offer} outside a[href] even when ctaUrl is provided", () => {
    const html = `<p>{offer}</p><!-- <a href="{offer}">fake</a> --><script>const u = "{offer}";</script><div data-url="{offer}">x</div>`;
    const result = applyLandingMacros(html, { ctaUrl: "https://x.com/cta" });
    expect(result.html).toBe(html);
    expect(result.count).toBe(0);
  });
});
