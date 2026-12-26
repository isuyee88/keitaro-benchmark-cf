import { describe, expect, it } from "vitest";
import type { EntityRow } from "./entities";
import { buildOfferOutboundPreview, detectNetworkFromOfferUrl } from "./offer-url-preview";

const makeNetwork = (id: string, name: string, template?: string): EntityRow => ({
  id,
  name,
  template,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

describe("buildOfferOutboundPreview", () => {
  it("merges network offer_parameters onto a PartnerBoost tracking URL", () => {
    const preview = buildOfferOutboundPreview(
      "https://app.partnerboost.com/track/abc123?url=https%3A%2F%2Fringconn.com%2F",
      JSON.stringify([{ name: "uid", value: "{click_id}" }]),
    );

    expect(preview).toEqual({
      previewUrl: "https://app.partnerboost.com/track/abc123?url=https%3A%2F%2Fringconn.com%2F&uid={click_id}",
      addedParams: [{ name: "uid", value: "{click_id}" }],
      duplicateParams: [],
    });
  });

  it("flags duplicate parameters already present in the Offer URL instead of appending them twice", () => {
    const preview = buildOfferOutboundPreview(
      "https://app.partnerboost.com/track/abc123?url=https%3A%2F%2Fringconn.com%2F&uid={click_id}",
      JSON.stringify([{ name: "uid", value: "{click_id}" }]),
    );

    expect(preview).toEqual({
      previewUrl: "https://app.partnerboost.com/track/abc123?url=https%3A%2F%2Fringconn.com%2F&uid={click_id}",
      addedParams: [],
      duplicateParams: ["uid"],
    });
  });

  it("preserves URL fragments when appending query parameters", () => {
    const preview = buildOfferOutboundPreview(
      "https://pboost.me/ringconn#top",
      JSON.stringify([{ name: "uid", value: "{click_id}" }]),
    );
    expect(preview?.previewUrl).toBe("https://pboost.me/ringconn?uid={click_id}#top");
  });

  it("returns null for invalid URLs or empty parameters", () => {
    expect(buildOfferOutboundPreview("not-a-url", JSON.stringify([{ name: "uid", value: "{click_id}" }]))).toBeNull();
    expect(buildOfferOutboundPreview("https://example.com", "[]")).toBeNull();
  });
});

describe("detectNetworkFromOfferUrl", () => {
  const networks = [
    makeNetwork("57", "PartnerBoost", "partnerboost"),
    makeNetwork("12", "Impact Radius", "impact"),
    makeNetwork("8", "CJ Main"),
  ];

  it("detects PartnerBoost from both app.partnerboost.com and pboost.me shortlinks", () => {
    expect(detectNetworkFromOfferUrl("https://app.partnerboost.com/track/xyz", networks)).toEqual({
      networkId: "57",
      networkName: "PartnerBoost",
      matchedTemplate: "partnerboost",
    });
    expect(detectNetworkFromOfferUrl("https://pboost.me/abc", networks)).toEqual({
      networkId: "57",
      networkName: "PartnerBoost",
      matchedTemplate: "partnerboost",
    });
  });

  it("detects Impact from sjv.io tracking domains", () => {
    expect(detectNetworkFromOfferUrl("https://brand.sjv.io/c/123/456/789", networks)).toEqual({
      networkId: "12",
      networkName: "Impact Radius",
      matchedTemplate: "impact",
    });
  });

  it("matches by network name fallback when template is unset", () => {
    expect(detectNetworkFromOfferUrl("https://www.anrdoezrs.net/click-123-456", networks)).toEqual({
      networkId: "8",
      networkName: "CJ Main",
      matchedTemplate: "cj-affiliate",
    });
  });

  it("returns null for unknown domains", () => {
    expect(detectNetworkFromOfferUrl("https://ringconn.com/products/gen-3", networks)).toBeNull();
  });
});
