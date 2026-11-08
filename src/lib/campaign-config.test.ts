import { describe, expect, it, vi } from "vitest";
import { campaignConfigKey, syncCampaignConfig } from "./campaign-config";

describe("Campaign tracking outbound settings snapshot", () => {
  it("converts Campaign flags and bounded parameter rows into the click snapshot", async () => {
    const put = vi.fn();
    await syncCampaignConfig({ put } as unknown as KVNamespace, {
      id: "campaign-1",
      send_se_referrer: 1,
      use_title_as_keyword: 0,
      send_query_params: true,
      parameters: JSON.stringify([
        { name: " aff_sub ", value: "{sub_id_1}" },
        { name: "campaign_ref", value: "{referrer}" },
        { name: 12, value: "invalid" },
      ]),
    });

    const snapshot = JSON.parse(put.mock.calls[0][1]);
    expect(put).toHaveBeenCalledWith(campaignConfigKey("campaign-1"), expect.any(String), expect.any(Object));
    expect(snapshot).toMatchObject({
      sendSeReferrer: true,
      useTitleAsKeyword: false,
      sendQueryParams: true,
      parameters: [
        { name: "aff_sub", value: "{sub_id_1}" },
        { name: "campaign_ref", value: "{referrer}" },
      ],
    });
  });

  it("fails closed to empty outbound configuration for malformed stored parameters", async () => {
    const put = vi.fn();
    await syncCampaignConfig({ put } as unknown as KVNamespace, {
      id: "campaign-2",
      send_se_referrer: 1,
      send_query_params: 1,
      parameters: "{bad-json",
    });

    expect(JSON.parse(put.mock.calls[0][1])).toMatchObject({
      sendSeReferrer: true,
      useTitleAsKeyword: false,
      sendQueryParams: true,
      parameters: [],
    });
  });
});
