import { describe, expect, it } from "vitest";
import { buildAutoCampaignName } from "./campaign-auto-name";

describe("buildAutoCampaignName", () => {
  it("combines source and offer names cleanly", () => {
    expect(buildAutoCampaignName({ sourceName: "Trillion", offerName: "US Finance Offer" })).toBe(
      "Trillion - US Finance Offer",
    );
  });

  it("falls back to flow name or group when offer is absent", () => {
    expect(buildAutoCampaignName({ sourceName: "PropellerAds", flowNames: ["Main Push Flow"] })).toBe(
      "PropellerAds - Main Push Flow",
    );
    expect(buildAutoCampaignName({ groupName: "Q4 Push" })).toBe("Q4 Push");
  });

  it("returns empty string when nothing is selected", () => {
    expect(buildAutoCampaignName({})).toBe("");
  });
});
