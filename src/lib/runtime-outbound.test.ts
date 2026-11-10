import { describe, expect, it } from "vitest";
import { campaignSignedOutboundParams, decimalClickCost } from "./runtime-outbound";
import type { CampaignConfig } from "./campaign-config";

describe("signed continuation outbound parameters", () => {
  it.each([0, -0, 1.25, 1e-8, 1.23456789e-20, 1e21, Number.MIN_VALUE, Number.MAX_VALUE])(
    "formats %s with round-trip decimal digits and no exponent",
    (cost) => {
      const value = decimalClickCost(cost);
      expect(value).toMatch(/^\d+(?:\.\d+)?$/);
      expect(value.length).toBeLessThanOrEqual(512);
      expect(Number(value)).toBe(cost === 0 ? 0 : cost);
    },
  );
  it.each([-1, Infinity, NaN])("rejects invalid cost %s", (cost) => {
    expect(() => decimalClickCost(cost)).toThrow("Invalid click cost");
  });
  const campaign = {
    parameters: [
      { name: "affiliate", value: "{source}:{sub_id_1}:{sub_id_30}" },
      { name: "kw", value: "{title}" },
      { name: "price", value: "{cost}" },
      { name: "unsafe", value: "{referrer}:{ip}:{unknown}" },
      { name: "SUBID", value: "forged" },
      { name: "token", value: "forged" },
      { name: "root", value: "{click_id}" },
    ],
    useTitleAsKeyword: true,
    sendSeReferrer: true,
    sendQueryParams: true,
  } as CampaignConfig;

  it("expands campaign templates from signed normalized macros and the final token", () => {
    expect(
      campaignSignedOutboundParams(campaign, "final-token", {
        source: "src",
        sub_id_1: "",
        sub_id_30: "last",
        keyword: "kw&中",
        cost: "0.125",
      }),
    ).toEqual({
      affiliate: "src::last",
      kw: "kw&中",
      price: "0.125",
      unsafe: "{referrer}:{ip}:{unknown}",
      root: "final-token",
      keyword: "kw&中",
    });
  });

  it("cannot derive private or raw request parameters from a continuation", () => {
    const result = campaignSignedOutboundParams(campaign, "t", { source: "s" });
    expect(result).not.toHaveProperty("se_referrer");
    expect(result.affiliate).toBe("s:{sub_id_1}:{sub_id_30}");
    expect(result).not.toHaveProperty("keyword");
    expect(campaignSignedOutboundParams(null, "t", {})).toEqual({});
  });
});
