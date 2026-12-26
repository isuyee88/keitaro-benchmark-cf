import { describe, expect, it } from "vitest";
import { buildQuickLaunchPayloads } from "./campaign-quick-launch";

describe("web/src/lib/campaign-quick-launch", () => {
  it("builds a 50/50 independent A/B Flow with 7-day slo visitor binding when two landings are selected", () => {
    const plan = buildQuickLaunchPayloads({
      offerId: "153",
      offerName: "RingConn-US",
      offerCountry: '["US"]',
      sourceId: "9",
      sourceName: "Taboola",
      landingAId: "37",
      landingBId: "38",
      bindAbVisitors: true,
    });

    expect(plan.mode).toBe("ab_split");
    expect(plan.campaignName).toContain("US");
    expect(plan.campaignName).toContain("RingConn-US");
    expect(plan.campaignBody).toMatchObject({
      state: "active",
      default_offer_id: "153",
      default_source_id: "9",
      bind_visitors: "slo",
      cookies_ttl: 604800,
    });

    expect(plan.buildFlowBody).not.toBeNull();
    expect(plan.buildFlowBody!("88")).toEqual({
      name: `${plan.campaignName} · 50/50 A/B Flow`,
      campaign_id: "88",
      is_default: 0,
      state: "active",
      weight: 100,
      landing_offer_mode: "independent",
      offer_selection: "after_click",
      landing_pool: [
        { landing_id: "37", weight: 50 },
        { landing_id: "38", weight: 50 },
      ],
      offer_pool: [{ offer_id: "153", weight: 100 }],
    });
  });

  it("deduplicates identical landing IDs into a single 100% landing flow", () => {
    const plan = buildQuickLaunchPayloads({
      offerId: "163",
      offerName: "Roborock",
      landingAId: "37",
      landingBId: "37",
      bindAbVisitors: false,
    });

    expect(plan.mode).toBe("single_landing");
    expect(plan.campaignBody.bind_visitors).toBeUndefined();
    expect(plan.buildFlowBody!("90").landing_pool).toEqual([{ landing_id: "37", weight: 100 }]);
  });

  it("returns direct-link campaign with null flow builder when no landing is selected", () => {
    const plan = buildQuickLaunchPayloads({
      offerId: "163",
      customName: "Direct Roborock Test",
      bindAbVisitors: true,
    });

    expect(plan.mode).toBe("direct");
    expect(plan.campaignName).toBe("Direct Roborock Test");
    expect(plan.campaignBody.bind_visitors).toBeUndefined();
    expect(plan.buildFlowBody).toBeNull();
  });
});
