import { describe, expect, it } from "vitest";
import {
  parseOfferMetadata,
  parseOfferProbeStatus,
  parseSpecsFromText,
  serializeOfferMetadata,
} from "./offer-metadata";

describe("shared/offer-metadata", () => {
  it("parses and serializes structured product metadata", () => {
    const raw = JSON.stringify({
      productTitle: "Pro Ergonomic Chair",
      price: "$199",
      oldPrice: "$299",
      couponCode: "SAVE30",
      rating: 4.8,
      imageUrl: "https://cdn.example.com/chair.webp",
      specs: [
        { key: "Weight", value: "14.5 kg" },
        { key: "Material", value: "Breathable Mesh" },
      ],
    });
    const parsed = parseOfferMetadata(raw);
    expect(parsed.productTitle).toBe("Pro Ergonomic Chair");
    expect(parsed.specs).toHaveLength(2);
    const serialized = serializeOfferMetadata(parsed);
    expect(serialized).toBeTruthy();
    expect(parseOfferMetadata(serialized)).toEqual(parsed);
  });

  it("returns empty metadata on invalid JSON or empty input", () => {
    expect(parseOfferMetadata(null)).toEqual({ specs: [] });
    expect(parseOfferMetadata("{broken")).toEqual({ specs: [] });
    expect(serializeOfferMetadata({ specs: [] })).toBeNull();
  });

  it("parses bulk pasted specs across colon, Chinese colon, equals, and tab formats", () => {
    const text = [
      "尺寸: 120 x 60 cm",
      "材质：铝合金 + 钢化玻璃",
      "Weight\t3.2 kg",
      "Warranty = 2 Years",
      "尺寸: duplicate ignored",
      "invalid-line-without-separator",
    ].join("\n");

    expect(parseSpecsFromText(text)).toEqual([
      { key: "尺寸", value: "120 x 60 cm" },
      { key: "材质", value: "铝合金 + 钢化玻璃" },
      { key: "Weight", value: "3.2 kg" },
      { key: "Warranty", value: "2 Years" },
    ]);
  });

  it("parses valid probe status and rejects malformed payloads", () => {
    const status = parseOfferProbeStatus({
      ok: true,
      statusCode: 200,
      hopCount: 2,
      domains: ["go.partnerboost.com", "shop.brand.com"],
      firstHopDomain: "go.partnerboost.com",
      lastHopDomain: "shop.brand.com",
      finalUrl: "https://shop.brand.com/item",
      checkedAt: "2026-12-16T12:00:00Z",
    });
    expect(status?.hopCount).toBe(2);
    expect(parseOfferProbeStatus({ ok: "bad" })).toBeNull();
  });
});
