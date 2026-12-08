import { describe, expect, it } from "vitest";
import { classifyCampaignClickTier } from "./click-state-tier";

describe("classifyCampaignClickTier (#1033)", () => {
  it("classifies privacy-off traffic as edge with 0 DO budget", () => {
    const res = classifyCampaignClickTier({ bindVisitors: "s" }, [], { allowCollectingData: false });
    expect(res).toMatchObject({ tier: "edge", syncDoRequired: false, estimatedDoPer1kClicks: 0 });
  });

  it("classifies plain active campaign without bindVisitors or stateful filters as tracked (async DO)", () => {
    const res = classifyCampaignClickTier({ bindVisitors: null }, [{ state: "active", filters: null }]);
    expect(res).toMatchObject({ tier: "tracked", syncDoRequired: false });
  });

  it("classifies campaign with bindVisitors or limit_clicks/uniqueness flow filter as exact", () => {
    expect(classifyCampaignClickTier({ bindVisitors: "s" }, []).tier).toBe("exact");
    const limitFlow = {
      state: "active",
      filters: JSON.stringify({
        version: 2,
        mode: "AND",
        rows: [{ type: "limit_clicks", mode: "IS", values: ["100"], window: "rolling_24h" }],
      }),
    };
    const res = classifyCampaignClickTier({ bindVisitors: null }, [limitFlow]);
    expect(res).toMatchObject({ tier: "exact", syncDoRequired: true, estimatedDoPer1kClicks: 2000 });
  });

  it("respects explicit statePolicy=edge when stateless, but refuses downgrade when stateful or envOverride=exact", () => {
    const edgeOk = classifyCampaignClickTier({ bindVisitors: null, statePolicy: "edge" }, [
      { state: "active", filters: null },
    ]);
    expect(edgeOk).toMatchObject({ tier: "edge", syncDoRequired: false, estimatedDoPer1kClicks: 0 });

    const refused = classifyCampaignClickTier({ bindVisitors: "s", statePolicy: "edge" }, []);
    expect(refused).toMatchObject({ tier: "exact", syncDoRequired: true });

    const envForced = classifyCampaignClickTier({ bindVisitors: null, statePolicy: "edge" }, [], {
      envOverride: "exact",
    });
    expect(envForced).toMatchObject({ tier: "exact", reasons: ["env_override:exact"] });
  });
});
