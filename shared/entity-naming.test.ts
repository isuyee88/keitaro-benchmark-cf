import { describe, expect, it } from "vitest";
import {
  buildCampaignAutoName,
  buildFlowAutoName,
  buildOfferAutoName,
  extractCleanDomain,
  formatGeoPrefix,
  normalizeCountryCodes,
} from "./entity-naming";

describe("shared/entity-naming", () => {
  it("extracts clean hostnames without www", () => {
    expect(extractCleanDomain("https://www.ringconn.com/products/gen3?uid=1")).toBe("ringconn.com");
    expect(extractCleanDomain("app.partnerboost.com")).toBe("app.partnerboost.com");
    expect(extractCleanDomain("")).toBe("");
  });

  it("normalizes country codes from JSON, CSV, and arrays", () => {
    expect(normalizeCountryCodes('["us","gb","US"]')).toEqual(["US", "GB"]);
    expect(normalizeCountryCodes("us, gb, au, ca")).toEqual(["US", "GB", "AU", "CA"]);
    expect(formatGeoPrefix(["US"])).toBe("US");
    expect(formatGeoPrefix(["US", "GB"])).toBe("US/GB");
    expect(formatGeoPrefix(["US", "GB", "AU", "CA"])).toBe("US+3");
  });

  it("builds structured Offer auto-names with network, merchant, domain, and external ID", () => {
    expect(
      buildOfferAutoName({
        networkName: "PartnerBoost",
        merchantName: "RingConn",
        offerTitle: "Gen 3 Smart Ring",
        domain: "https://www.ringconn.com",
        externalId: "107127",
        countries: ["US"],
      }),
    ).toBe("[PB] [US] RingConn · Gen 3 Smart Ring (ringconn.com) #107127");

    // Avoids duplicating merchant when already in title
    expect(
      buildOfferAutoName({
        networkName: "PartnerBoost",
        merchantName: "RingConn",
        offerTitle: "RingConn-US Gen 3",
        externalId: "107127",
      }),
    ).toBe("[PB] RingConn-US Gen 3 #107127");

    // Manual URL fallback when title/merchant omitted
    expect(buildOfferAutoName({ url: "https://www.waterdropfilter.com/ro" })).toBe("waterdropfilter.com");
  });

  it("builds Flow auto-names prioritizing Flow GEO over Offer GEO", () => {
    expect(
      buildFlowAutoName({
        flowCountries: ["GB"],
        offerCountries: ["US", "CA"],
        offerName: "RingConn Gen 3",
        landingName: "Editorial Presell",
      }),
    ).toBe("[GB] RingConn Gen 3 · Editorial Presell");

    expect(
      buildFlowAutoName({
        offerCountries: '["US","GB","AU"]',
        offerName: "RingConn Gen 3",
      }),
    ).toBe("[US+2] RingConn Gen 3");
  });

  it("builds Campaign auto-names combining GEO, Source, and Offer", () => {
    expect(
      buildCampaignAutoName({
        countries: ["US"],
        sourceName: "Taboola",
        offerName: "RingConn Gen 3",
      }),
    ).toBe("[US] Taboola · RingConn Gen 3");

    expect(
      buildCampaignAutoName({
        countries: ["US"],
        offerName: "[US] RingConn Gen 3",
      }),
    ).toBe("[US] RingConn Gen 3");
  });
});
