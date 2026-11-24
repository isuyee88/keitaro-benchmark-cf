import { describe, expect, it, vi } from "vitest";
import {
  buildCampaignConfig,
  buildCampaignTombstone,
  campaignConfigKey,
  syncCampaignConfig,
  tombstoneCampaignConfig,
} from "./campaign-config";

describe("Campaign tracking outbound settings snapshot", () => {
  it("projects the persisted binding generation independently of metadata timestamps", async () => {
    const put = vi.fn();
    await syncCampaignConfig({ put } as unknown as KVNamespace, {
      id: "campaign",
      updated_at: "2026-11-10T01:02:03.456Z",
      binding_generation: "binding-rules-v1",
      cookies_ttl: 3600,
      bind_visitors: "s",
    });
    expect(JSON.parse(put.mock.calls[0][1])).toMatchObject({
      bindingGeneration: "binding-rules-v1",
      cookiesTtl: 3600,
      bindVisitors: "s",
    });
  });

  it("does not invent a binding generation for old snapshots or tombstones", async () => {
    const put = vi.fn();
    await syncCampaignConfig({ put } as unknown as KVNamespace, { id: "campaign" });
    expect(JSON.parse(put.mock.calls[0][1]).bindingGeneration).toBeNull();
    await tombstoneCampaignConfig({ put } as unknown as KVNamespace, "campaign");
    expect(JSON.parse(put.mock.calls[1][1])).toMatchObject({
      state: "archived",
      bindingGeneration: null,
      bindVisitors: null,
    });
  });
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
    expect(put).toHaveBeenCalledWith(campaignConfigKey("campaign-1"), expect.any(String));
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

  it("projects campaign bot policy, minimum verdict and redirect target", async () => {
    const put = vi.fn();
    await syncCampaignConfig({ put } as unknown as KVNamespace, {
      id: "campaign-bot",
      bot_policy: "block",
      bot_min_verdict: "suspected",
      bot_redirect: "https://x.example",
    });
    expect(JSON.parse(put.mock.calls[0][1])).toMatchObject({
      botPolicy: "block",
      botMinVerdict: "suspected",
      botRedirect: "https://x.example",
    });
    expect(
      buildCampaignConfig({
        id: "1",
        bot_policy: "block",
        bot_min_verdict: "suspected",
        bot_redirect: "https://x.example",
      }),
    ).toMatchObject({
      botPolicy: "block",
      botMinVerdict: "suspected",
      botRedirect: "https://x.example",
    });
  });

  it("defaults missing bot policy fields to off/confirmed/empty (fail-open)", () => {
    expect(buildCampaignConfig({ id: "1" })).toMatchObject({
      botPolicy: "off",
      botMinVerdict: "confirmed",
      botRedirect: "",
    });
    expect(buildCampaignTombstone("1")).toMatchObject({
      botPolicy: "off",
      botMinVerdict: "confirmed",
      botRedirect: "",
    });
  });
});
