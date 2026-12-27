import { describe, expect, it } from "vitest";
import {
  filterAndSortExternalOffers,
  OFFER_SYNC_FILTER_PRESETS,
  type FilterableOfferCandidate,
} from "./offer-sync-filters";

const SAMPLE_OFFERS: FilterableOfferCandidate[] = [
  {
    externalOfferId: "107127",
    name: "RingConn-US",
    payout: 52,
    status: "active",
    country: "US,GB",
    epc: 3.35,
    conversionRate: 7.6,
    approvalRate: 99.9,
    commissionRate: 15,
    relationship: "approved",
  },
  {
    externalOfferId: "136976",
    name: "Roborock Amazon US",
    payout: 48,
    status: "active",
    country: "US",
    epc: 3.09,
    conversionRate: 3.23,
    approvalRate: 99.8,
    commissionRate: 15,
    relationship: "approved",
  },
  {
    externalOfferId: "999001",
    name: "CGK Linens Low EPC",
    payout: 5,
    status: "active",
    country: "US",
    epc: 0.2,
    conversionRate: 4.64,
    approvalRate: 98,
    commissionRate: 10,
    relationship: "approved",
  },
  {
    externalOfferId: "999002",
    name: "Unapproved High EPC Brand",
    payout: 80,
    status: "active",
    country: "US",
    epc: 5.5,
    conversionRate: 6.0,
    approvalRate: 100,
    commissionRate: 20,
    relationship: "not_joined",
  },
];

describe("shared/offer-sync-filters", () => {
  it("filters out low-EPC and unapproved offers using the Native High EPC preset", () => {
    const preset = OFFER_SYNC_FILTER_PRESETS.find((p) => p.id === "native_high_epc")!;
    const out = filterAndSortExternalOffers(SAMPLE_OFFERS, preset.filters);
    expect(out.map((o) => o.externalOfferId)).toEqual(["107127", "136976"]);
  });

  it("supports filtering by minCr, minPayout, keyword query, and sorting by CR", () => {
    const out = filterAndSortExternalOffers(SAMPLE_OFFERS, {
      minCr: 4.0,
      minPayout: 40,
      sortBy: "cr",
    });
    expect(out.map((o) => o.externalOfferId)).toEqual(["107127"]);

    const byKeyword = filterAndSortExternalOffers(SAMPLE_OFFERS, {
      query: "roborock",
      onlyApproved: true,
    });
    expect(byKeyword.map((o) => o.externalOfferId)).toEqual(["136976"]);
  });
});
