import { describe, expect, it } from "vitest";
import { flowCampaignIds, flowCountByCampaign } from "./flow-membership";

describe("flowCountByCampaign", () => {
  it("counts a shared Flow under every Campaign, not just its mirror", () => {
    const flows = [
      { id: "10", campaign_id: "1", campaign_ids: ["1", "2"] },
      { id: "11", campaign_id: "1", campaign_ids: ["1"] },
      { id: "12", campaign_id: null, campaign_ids: [] },
    ];
    const map = flowCountByCampaign(flows);
    expect(map.get("1")).toBe(2);
    expect(map.get("2")).toBe(1);
    expect(map.size).toBe(2);
  });

  it("ignores rows without a server-derived campaign_ids (older payloads degrade to 0, never to the mirror)", () => {
    expect(flowCountByCampaign([{ id: "10", campaign_id: "1" }]).size).toBe(0);
    expect(flowCountByCampaign([{ id: "10", campaign_ids: ["", "3", "3", "4"] }]).get("3")).toBe(2);
  });
});

describe("flowCampaignIds", () => {
  it("normalises ids and tolerates missing values", () => {
    expect(flowCampaignIds({ campaign_ids: [1, "2"] })).toEqual(["1", "2"]);
    expect(flowCampaignIds({ campaign_id: "9" })).toEqual([]);
    expect(flowCampaignIds(null)).toEqual([]);
  });
});
