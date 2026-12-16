import { describe, expect, it } from "vitest";
import { normalizeCampaignOfferInputs } from "./campaign-offer-pool";

describe("normalizeCampaignOfferInputs", () => {
  it("deduplicates offerIds and auto-promotes first item when no primary is set", () => {
    const out = normalizeCampaignOfferInputs([
      { offerId: "10" },
      { offerId: "20" },
      { offerId: "10", isPrimary: true },
    ]);
    expect(out).toEqual([
      { offerId: "10", isPrimary: true, sortOrder: 0 },
      { offerId: "20", isPrimary: false, sortOrder: 1 },
    ]);
  });

  it("keeps only the first explicit primary offer and normalizes sortOrder", () => {
    const out = normalizeCampaignOfferInputs([
      { offerId: "1", isPrimary: false, sortOrder: 5 },
      { offerId: "2", isPrimary: true, sortOrder: 10 },
      { offerId: "3", isPrimary: true, sortOrder: 15 },
    ]);
    expect(out).toEqual([
      { offerId: "1", isPrimary: false, sortOrder: 0 },
      { offerId: "2", isPrimary: true, sortOrder: 1 },
      { offerId: "3", isPrimary: false, sortOrder: 2 },
    ]);
  });

  it("returns empty array when input is empty or whitespace only", () => {
    expect(normalizeCampaignOfferInputs([{ offerId: "  " }])).toEqual([]);
  });
});
