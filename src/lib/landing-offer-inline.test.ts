import { describe, expect, it } from "vitest";
import {
  extractLandingReferencedOfferIds,
  extractOfferIdsFromHtml,
  inlineOfferPlaceholders,
} from "./landing-offer-inline";
import type { OfferConfig } from "./offer-config";

describe("landing-offer-inline", () => {
  it("extracts deduplicated offer ids from html and routing rules", () => {
    const html = "<h1>{{offer:12:title}}</h1><p>{{offer:12:price}} - {{offer:99:couponCode}}</p>";
    expect(extractOfferIdsFromHtml(html)).toEqual(["12", "99"]);

    const rules = JSON.stringify([
      {
        id: "r1",
        name: "US",
        enabled: true,
        filters: "",
        variants: [{ id: "v1", name: "A", weight: 100, type: "local", html: "{{offer:77:title}}", offer_id: "88" }],
      },
    ]);
    expect(extractLandingReferencedOfferIds(html, rules)).toEqual(["12", "99", "77", "88"]);
  });

  it("escapes HTML in metadata fields and renders specsHtml table safely", () => {
    const map = new Map<string, OfferConfig>([
      [
        "12",
        {
          offerId: "12",
          url: "https://aff.example.com/?cid={click_id}",
          offerName: "Chair",
          offerMetadata: {
            productTitle: 'Ergo <Chair> & "Pro"',
            price: "$199",
            oldPrice: "$299",
            couponCode: "SAVE30",
            rating: 4.8,
            imageUrl: "https://cdn.example.com/chair.png",
            specs: [{ key: "Weight", value: "12kg <max>" }],
          },
        },
      ],
    ]);

    const out = inlineOfferPlaceholders(
      `<h1>{{offer:12:title}}</h1><span>{{offer:12:price}}</span><img src="{{offer:12:imageUrl}}">{{offer:12:specsHtml}}<span data-w="{{offer:12:spec:weight}}"></span>`,
      map,
    );

    expect(out).toContain("Ergo &lt;Chair&gt; &amp; &quot;Pro&quot;");
    expect(out).toContain('src="https://cdn.example.com/chair.png"');
    expect(out).toContain("<tr><th>Weight</th><td>12kg &lt;max&gt;</td></tr>");
    expect(out).toContain('data-w="12kg &lt;max&gt;"');
  });

  it("blocks javascript: imageUrl and clears unknown offer placeholders", () => {
    const map = new Map<string, OfferConfig>([
      [
        "5",
        {
          offerId: "5",
          url: "javascript:alert(1)",
          offerMetadata: { imageUrl: "javascript:alert(1)", specs: [] },
        },
      ],
    ]);
    const out = inlineOfferPlaceholders(
      `<a href="{{offer:5:url}}">{{offer:999:title}}</a><img src="{{offer:5:imageUrl}}">`,
      map,
    );
    expect(out).toBe('<a href=""></a><img src="">');
  });
});
